import { PluginEvent, PLUGIN_EVENT_SCOPES, type Conversation, type PluginEventData, type PluginEventName, type PluginManifest } from '@antumi/protocol'
import { EventBreaker, PluginEventQueue, type QueueItem } from './plugin-event-queue'
import { pluginEventVisible } from './plugin-conversations'
import { PluginSchedules } from './plugin-schedules'

export const MAX_EVENT_PROCESSES = 4
// A plugin's uninstall waits this long for its plugin.uninstalling and no longer.
export const UNINSTALLING_WAIT_MS = 5000

export type PluginEventTarget = { id: string; manifest: PluginManifest; features: readonly string[] | undefined }

// Who an event reaches: enabled plugins whose manifest lists it, whose access list holds the scope
// it needs, and whose SDK did not say it takes no events (features unknown, for one not started
// yet, counts as might: its first call finds out).
export function subscriptions(targets: readonly PluginEventTarget[]): Map<PluginEventName, readonly string[]> {
  const table = new Map<PluginEventName, string[]>()
  for (const { id, manifest, features } of targets) {
    if (features && !features.includes('event')) continue
    for (const name of manifest.contributes.events ?? []) {
      const scope = PLUGIN_EVENT_SCOPES[name]
      if (scope && !manifest.access?.antumi.some((grant) => grant.scope === scope)) continue
      table.set(name, [...(table.get(name) ?? []), id])
    }
  }
  return table
}

// What a tap says of the event, once it is known someone hears it. key: which object it is about,
// as events of one name and key collapse while they wait. conversation: what it is about, held to
// what a plugin could read. skip: the plugin whose own action caused it, which is not told.
// same: what the object looks like now; the event is left out when it is what the last one said
// (a refresh that changed nothing worth telling).
export type PluginEventSpec<N extends PluginEventName> = { key: string; data: PluginEventData<N>; conversation?: Pick<Conversation, 'channel' | 'helperOf'> | null; skip?: string | null; same?: string }
const MAX_SIGNATURES = 1000

// What events need of the plugin service: who runs, and a call into a plugin's backend (with its
// context and the host attached). changed: its listing changed, which carries eventsPaused.
export type PluginEventHost = {
  targets(): PluginEventTarget[]
  deliverEvents(id: string, events: PluginEvent[], signal?: AbortSignal): Promise<void>
  deliverSchedule(id: string, schedule: string): Promise<void>
  changed(): void
}
type PluginState = { queue: PluginEventQueue; running: boolean; breaker: EventBreaker }

// Events and schedules on their way to plugins (docs/PLUGIN-SYSTEM-PLAN.md, 事件). Core calls emit
// where it already knows a thing happened; with no plugin listening that is one map lookup. Each
// plugin has a queue and one process at a time, the plugins together a few. What waits is kept in
// memory only: a restart drops it, and a plugin that must not miss anything reconciles in a schedule.
export class PluginEvents {
  private table = new Map<PluginEventName, readonly string[]>()
  private readonly states = new Map<string, PluginState>()
  private readonly ready = new Set<string>()
  private running = 0
  private readonly signatures = new Map<string, string>()
  private readonly schedules: PluginSchedules

  constructor(
    private readonly host: PluginEventHost,
    private readonly now: () => number = () => Date.now(),
    private readonly log: (line: string) => void = (line) => console.error(`[antumi-core] ${line}`),
    private readonly uninstallWaitMs = UNINSTALLING_WAIT_MS
  ) {
    this.schedules = new PluginSchedules((plugin, schedule) => this.schedule(plugin, schedule), now)
  }

  // For when the plugins change: who hears what, and which schedules run. Not on each emit.
  rebuild(): void {
    const targets = this.host.targets()
    this.table = subscriptions(targets)
    this.schedules.rebuild(targets)
    const present = new Set(targets.map((target) => target.id))
    for (const [id, state] of this.states) {
      if (present.has(id)) continue
      if (!state.running) this.states.delete(id)
      state.queue.clear()
      this.ready.delete(id)
    }
  }

  close(): void {
    this.schedules.stop()
    this.table = new Map()
    for (const state of this.states.values()) state.queue.clear()
    this.ready.clear()
  }

  // Whether a plugin hears of this event, for a tap that would otherwise look things up for no one.
  listening(name: PluginEventName): boolean { return this.table.has(name) }

  emit<N extends PluginEventName>(name: N, make: () => PluginEventSpec<N> | null): void {
    const listeners = this.table.get(name)
    if (!listeners) return
    try {
      const spec = make()
      if (!spec || (spec.conversation && !pluginEventVisible(spec.conversation))) return
      const event = PluginEvent.parse({ name, at: this.now(), data: spec.data })
      const key = `${name}|${spec.key}`
      if (spec.same !== undefined) {
        if (this.signatures.get(key) === spec.same) return
        if (this.signatures.size >= MAX_SIGNATURES) this.signatures.clear()
        this.signatures.set(key, spec.same)
      }
      for (const id of listeners) if (id !== spec.skip) this.enqueue(id, { kind: 'event', key, event })
    } catch (error) { this.log(`plugin event ${name} could not be queued: ${error instanceof Error ? error.message : String(error)}`) }
  }

  // To one plugin, the one it is about: plugin.installed and plugin.updated.
  lifecycle<N extends 'plugin.installed' | 'plugin.updated'>(id: string, name: N, data: PluginEventData<N>): void {
    if (!this.table.get(name)?.includes(id)) return
    try { this.enqueue(id, { kind: 'event', key: `${name}|${id}`, event: PluginEvent.parse({ name, at: this.now(), data }) }) }
    catch (error) { this.log(`plugin event ${name} could not be queued: ${error instanceof Error ? error.message : String(error)}`) }
  }

  // Before the plugin goes: delivered at once, outside the queue (it is being removed, so what
  // waits is moot), and waited for no longer than UNINSTALLING_WAIT_MS.
  async uninstalling(id: string): Promise<void> {
    const state = this.states.get(id)
    if (!this.table.get('plugin.uninstalling')?.includes(id) || state?.breaker.paused) return
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.uninstallWaitMs)
    const event = PluginEvent.parse({ name: 'plugin.uninstalling', at: this.now(), data: {} })
    await Promise.race([
      this.host.deliverEvents(id, [event], controller.signal),
      new Promise<void>((resolve) => controller.signal.addEventListener('abort', () => resolve(), { once: true }))
    ]).catch((error: unknown) => this.log(`plugin ${id} did not take plugin.uninstalling: ${error instanceof Error ? error.message : String(error)}`))
    clearTimeout(timer)
    state?.queue.clear()
    this.ready.delete(id)
  }

  paused(id: string): { error: string; at: number } | null { return this.states.get(id)?.breaker.paused ?? null }

  // A plugin that changed (turned on again, updated) or that the user resumed starts afresh.
  reset(id: string): void { this.states.get(id)?.breaker.reset() }

  private schedule(plugin: string, schedule: string): void {
    this.enqueue(plugin, { kind: 'schedule', key: `schedule|${schedule}`, id: schedule })
  }

  private enqueue(id: string, item: QueueItem): void {
    let state = this.states.get(id)
    if (!state) {
      state = { queue: new PluginEventQueue(), running: false, breaker: new EventBreaker() }
      this.states.set(id, state)
    }
    if (state.breaker.paused) return
    const dropped = state.queue.push(item)
    if (dropped > 0) this.log(`plugin ${id}: its event queue is full, ${dropped} oldest dropped`)
    if (!state.running) this.ready.add(id)
    this.pump()
  }

  private pump(): void {
    while (this.running < MAX_EVENT_PROCESSES) {
      const id = this.ready.values().next().value
      if (id === undefined) return
      this.ready.delete(id)
      const state = this.states.get(id)
      if (!state || state.running) continue
      const batch = state.queue.take()
      if (batch.length === 0) continue
      state.running = true
      this.running += 1
      void this.run(id, state, batch).finally(() => {
        state.running = false
        this.running -= 1
        if (state.queue.size > 0 && !state.breaker.paused) this.ready.add(id)
        this.pump()
      })
    }
  }

  private async run(id: string, state: PluginState, batch: QueueItem[]): Promise<void> {
    const first = batch[0]
    try {
      if (first?.kind === 'schedule') await this.host.deliverSchedule(id, first.id)
      else await this.host.deliverEvents(id, batch.flatMap((item) => item.kind === 'event' ? [item.event] : []))
      state.breaker.success()
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const method = first?.kind === 'schedule' ? 'schedule' : 'event'
      // Its SDK turns out not to take the call: not a failure to count, only a plugin to leave out.
      const target = this.host.targets().find((entry) => entry.id === id)
      if (target?.features && !target.features.includes(method)) {
        state.queue.clear()
        this.rebuild()
        return
      }
      this.log(`plugin ${id} failed ${method}: ${message}`)
      if (state.breaker.failure(message, this.now())) {
        state.queue.clear()
        this.log(`plugin ${id}: delivery paused after repeated failures`)
        this.host.changed()
      }
    }
  }
}
