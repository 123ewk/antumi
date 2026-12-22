import { USUAL_WINDOW_MINUTES, UsageWindowKind, type PluginQuota, type PluginQuotaReading, type ProviderPlanUsage } from '@antumi/protocol'
import { PluginCallSlots } from './plugin-call-slots'
import { PluginNeverRan } from './plugin-process-slots'

const POLL_MS = 15 * 60_000
// Manual refreshes come in bursts, and what a plugin asks is usually rate-limited.
const MIN_REFRESH_MS = 30_000
const READ_MS = 30_000
// Across all plugins, so that they leave background slots to sources and events.
const MAX_READS = 2

// A quota to read, of an enabled plugin with what it needs to run. process: its process object, a
// new one each time it is turned on, updated or reloaded. settings: what a call would be given.
export type PluginQuotaTarget = { plugin: string; id: string; process: object; settings: string }

export type PluginQuotaDeps = {
  targets(): PluginQuotaTarget[]
  read(plugin: string, id: string, signal: AbortSignal): Promise<PluginQuotaReading>
  changed(quotas: PluginQuota[]): void
  now?(): number
}

// A quota as one version and one set of settings read it. Replaced whole when either changes, so a
// read still running for an older one writes nothing.
type Slot = { target: PluginQuotaTarget; ended: AbortController; usage?: ProviderPlanUsage; reading?: Promise<void>; readAt: number }

// The quotas plugins read (contributes.quotas), in memory only. Costs nothing, not even a timer,
// while no enabled plugin declares one.
export class PluginQuotas {
  private readonly slots = new Map<string, Slot>()
  private readonly reads = new Set<Promise<void>>()
  private readonly turns = new PluginCallSlots(MAX_READS, Number.POSITIVE_INFINITY)
  private timer: ReturnType<typeof setInterval> | undefined
  private running = false

  constructor(private readonly deps: PluginQuotaDeps) {}

  start(): void {
    this.running = true
    this.sync()
  }

  async stop(): Promise<void> {
    this.running = false
    clearInterval(this.timer)
    for (const slot of this.slots.values()) slot.ended.abort()
    await Promise.all(this.reads)
  }

  list(): PluginQuota[] {
    return [...this.slots.values()].flatMap(({ target, usage }) => usage ? [{ plugin: target.plugin, id: target.id, usage }] : [])
  }

  // The plugins or their settings may have changed: what is new is read at once, what is gone dropped.
  sync(): void {
    if (!this.running) return
    const targets = new Map(this.deps.targets().map((target) => [`${target.plugin}/${target.id}`, target]))
    let dropped = false
    for (const [key, slot] of [...this.slots]) {
      const target = targets.get(key)
      if (target && target.process === slot.target.process && target.settings === slot.target.settings) continue
      this.slots.delete(key)
      slot.ended.abort()
      dropped ||= slot.usage !== undefined
    }
    for (const [key, target] of targets) {
      if (this.slots.has(key)) continue
      const slot: Slot = { target, ended: new AbortController(), readAt: Number.NEGATIVE_INFINITY }
      this.slots.set(key, slot)
      void this.read(key, slot)
    }
    if (dropped) this.deps.changed(this.list())
    if (this.slots.size === 0) {
      clearInterval(this.timer)
      this.timer = undefined
    } else if (!this.timer) {
      this.timer = setInterval(() => void this.refresh(), POLL_MS)
      this.timer.unref()
    }
  }

  // Joins a read already running; one just read is left.
  async refresh(): Promise<void> {
    if (!this.running) return
    await Promise.all([...this.slots].map(([key, slot]) => slot.reading ?? (this.now() - slot.readAt < MIN_REFRESH_MS ? undefined : this.read(key, slot))))
  }

  private read(key: string, slot: Slot): Promise<void> {
    const reading = this.ask(key, slot).finally(() => {
      delete slot.reading
      this.reads.delete(reading)
    })
    slot.reading = reading
    this.reads.add(reading)
    return reading
  }

  private async ask(key: string, slot: Slot): Promise<void> {
    const { target: { plugin, id }, ended } = slot
    let release: (() => void) | undefined
    let next: ProviderPlanUsage
    try {
      release = await this.turns.acquire(null, ended.signal)
      slot.readAt = this.now()
      const reading = await this.deps.read(plugin, id, AbortSignal.any([ended.signal, AbortSignal.timeout(READ_MS)]))
      next = planUsage(reading, this.now())
    } catch (error) {
      if (error instanceof PluginNeverRan) { slot.readAt = Number.NEGATIVE_INFINITY; return }
      // Why is in the plugin's run record. The numbers last read stay, with when they were read.
      next = { ...(slot.usage ?? { windows: [], plan: null, updatedAt: this.now() }), status: 'error', error: 'request-failed' }
    } finally { release?.() }
    if (!this.running || this.slots.get(key) !== slot) return
    const before = JSON.stringify(slot.usage)
    slot.usage = next
    if (JSON.stringify(next) !== before) this.deps.changed(this.list())
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }
}

function planUsage({ plan, windows = [], wallet }: PluginQuotaReading, updatedAt: number): ProviderPlanUsage {
  return {
    status: 'ok', plan: plan || null, error: null, updatedAt,
    windows: windows.map(({ windowMinutes, usedPercent, resetsAt, model }) => ({
      kind: nearestKind(windowMinutes), kindFromLength: true, windowMinutes, usedPercent, resetsAt: resetsAt ?? null, model: model ?? null
    })),
    ...(wallet ? { wallet: { balance: wallet.balance, hasCredits: true, unlimited: false } } : {})
  }
}

function nearestKind(minutes: number): UsageWindowKind {
  const away = (kind: UsageWindowKind) => Math.abs(USUAL_WINDOW_MINUTES[kind] - minutes)
  return UsageWindowKind.options.reduce((nearest, kind) => away(kind) < away(nearest) ? kind : nearest)
}
