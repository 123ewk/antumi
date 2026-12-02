import type {
  AgentKind,
  DanmakuCorpusEntry,
  DanmakuGenerateParams,
  DanmakuGenerateResult,
  DanmakuTone,
  DanmakuVariant,
  UiLocale
} from '@antumi/protocol'
import { toDanmakuSnapshot, type DanmakuActivity, type DanmakuEvent, type DanmakuJumpTarget } from './danmaku-events'
import { pickDanmakuSkin } from './danmaku-lanes'
import { LocalDanmakuBank } from './danmaku-local'
import type { DanmakuDensity, DanmakuItemSkin, DanmakuPreferences } from './danmaku-preferences'

export type DanmakuRenderItem = {
  id: string
  text: string
  variant: DanmakuVariant
  tone: DanmakuTone
  skin: DanmakuItemSkin
  // Visual pop accent (0..3) so everyday scrolling lines stay colorful rather than flat.
  popAccent: 0 | 1 | 2 | 3
  spark: boolean
  badge?: string
  agent?: AgentKind
  sourceLabel?: string
  jumpTarget?: DanmakuJumpTarget
  pinned: 'top' | 'bottom' | null
  createdAt: number
}

const BUDGET_STORAGE_KEY = 'antumi.danmaku.aiBudget'
const HOUR_MS = 3_600_000
const MAX_QUEUE_SIZE = 32
const NUDGE_INTERVAL_MS: Record<DanmakuDensity, number> = {
  quiet: 11_000,
  medium: 5_000,
  lively: 2_200,
  flood: 1_050
}
const DRAIN_INTERVAL_MS: Record<DanmakuDensity, number> = {
  quiet: 3_000,
  medium: 1_500,
  lively: 800,
  flood: 420
}
const AI_COOLDOWN_MS = { hybrid: 55_000, ai: 35_000 } as const

type BudgetRecord = { hourStart: number; count: number }

function readBudget(now: number): BudgetRecord {
  const hourStart = Math.floor(now / HOUR_MS) * HOUR_MS
  try {
    const raw = localStorage.getItem(BUDGET_STORAGE_KEY)
    if (!raw) return { hourStart, count: 0 }
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed === 'object' && parsed !== null && 'hourStart' in parsed && 'count' in parsed) {
      const savedStart = Number(parsed.hourStart)
      const savedCount = Number(parsed.count)
      if (savedStart === hourStart && Number.isFinite(savedCount) && savedCount >= 0) {
        return { hourStart, count: Math.floor(savedCount) }
      }
    }
  } catch {
    // Storage unavailable in tests or restricted contexts.
  }
  return { hourStart, count: 0 }
}

function writeBudget(record: BudgetRecord): void {
  try {
    localStorage.setItem(BUDGET_STORAGE_KEY, JSON.stringify(record))
  } catch {
    // Ignore storage quota issues.
  }
}

export function hourlyAiUsage(now = Date.now()): number {
  return readBudget(now).count
}

export type DanmakuSchedulerDeps = {
  requestAi?(params: DanmakuGenerateParams): Promise<DanmakuGenerateResult | null>
  aiSupported?(): boolean
  onCorpusUpdated?(stats: { totalBytes: number; totalLines: number; stoppedByCap: boolean }): void
  now?: () => number
  random?: () => number
}

// Token-saving scheduler: batches AI commentary on state changes, persists AI lines into the
// reusable local corpus, enforces hourly and folder-size caps, and respects maxVisible.
export class DanmakuScheduler {
  private readonly local = new LocalDanmakuBank()
  private readonly queue: DanmakuRenderItem[] = []
  private lastSkin: DanmakuItemSkin | null = null
  private lastAiRequestAt = 0
  private lastEmitAt = 0
  private lastNudgeAt = 0
  private aiBusy = false
  private aiBufferCount = 0
  private stoppedByCorpusCap = false
  private lastCorpusLimitSig = ''
  private popCounter = 0
  private seq = 0

  constructor(private readonly deps: DanmakuSchedulerDeps) {}

  clear(): void {
    this.queue.length = 0
    this.aiBufferCount = 0
  }

  hydrateCorpus(entries: readonly DanmakuCorpusEntry[], replace = false): void {
    if (replace) this.local.replaceSavedCorpus(entries)
    else this.local.mergeSavedCorpus(entries)
  }

  resetCorpusCapFlag(): void {
    this.stoppedByCorpusCap = false
  }

  pendingCount(): number {
    return this.queue.length
  }

  handleEvents(
    events: readonly DanmakuEvent[],
    running: readonly DanmakuActivity[],
    prefs: DanmakuPreferences,
    locale: UiLocale
  ): void {
    if (!prefs.enabled || prefs.paused) return
    const now = (this.deps.now ?? Date.now)()

    // Reset stop-ai freeze automatically if user raised cap or switched to auto-clean.
    const capSig = `${prefs.corpusPolicy}:${prefs.corpusMaxKb}`
    if (capSig !== this.lastCorpusLimitSig) {
      this.lastCorpusLimitSig = capSig
      this.stoppedByCorpusCap = false
    }

    for (const event of events) {
      if (event.kind === 'completed' || event.kind === 'awaiting' || event.kind === 'failed') {
        const draft = this.local.pick(prefs.tone, event.kind, event.activity, event.recentDone, locale)
        const item = this.buildItem({
          text: draft.text,
          variant: event.kind === 'completed' ? 'milestone' : 'alert',
          tone: prefs.tone,
          skinMode: prefs.skin,
          badge: event.fromBackground && event.kind === 'completed'
            ? (locale === 'en' ? '🏆 BG DONE' : '🏆 后台完工')
            : draft.badge,
          spark: true,
          agent: event.activity.agent,
          sourceLabel: event.fromBackground ? event.activity.title : undefined,
          jumpTarget: event.activity.target,
          pinned: event.kind === 'completed' ? 'top' : 'bottom',
          now
        })
        this.enqueue(item, true)
      } else if (prefs.source === 'local' || this.stoppedByCorpusCap || (prefs.source === 'hybrid' && this.aiBufferCount === 0)) {
        const draft = this.local.pick(prefs.tone, event.kind, event.activity, event.recentDone, locale)
        this.enqueue(this.buildItem({
          text: draft.text,
          variant: draft.variant,
          tone: prefs.tone,
          skinMode: prefs.skin,
          badge: draft.badge,
          spark: Boolean(draft.spark),
          agent: event.activity.agent,
          sourceLabel: event.fromBackground ? event.activity.title : undefined,
          jumpTarget: undefined,
          pinned: null,
          now
        }), false)
      }
    }

    if (events.length > 0) {
      void this.maybeRefillAi(events, running, prefs, locale, now)
    }
  }

  // Called periodically while the window is focused and at least one task is running.
  tick(
    running: readonly DanmakuActivity[],
    recentDoneFor: (key: string) => string[],
    prefs: DanmakuPreferences,
    locale: UiLocale,
    visibleCount: number
  ): DanmakuRenderItem | null {
    if (!prefs.enabled || prefs.paused) return null
    const now = (this.deps.now ?? Date.now)()

    const capSig = `${prefs.corpusPolicy}:${prefs.corpusMaxKb}`
    if (capSig !== this.lastCorpusLimitSig) {
      this.lastCorpusLimitSig = capSig
      this.stoppedByCorpusCap = false
    }

    // Pinned milestone/alert items may display immediately as long as pinned slots allow.
    const pinnedIdx = this.queue.findIndex((item) => item.pinned !== null)
    if (pinnedIdx >= 0) {
      const [pinned] = this.queue.splice(pinnedIdx, 1)
      return pinned ?? null
    }

    if (visibleCount >= prefs.maxVisible) return null

    // Keep lively companion flow during active work; accelerate refill when the screen is empty.
    const baseNudgeMs = NUDGE_INTERVAL_MS[prefs.density]
    const effectiveNudgeMs = visibleCount === 0 ? Math.min(baseNudgeMs, 1_800) : baseNudgeMs
    if (this.queue.length === 0 && running.length > 0 && now - this.lastNudgeAt >= effectiveNudgeMs) {
      this.lastNudgeAt = now
      const picked = running[this.seq % running.length]
      if (picked) {
        const draft = this.local.pick(prefs.tone, 'nudge', picked, recentDoneFor(picked.key), locale)
        this.enqueue(this.buildItem({
          text: draft.text,
          variant: draft.variant,
          tone: prefs.tone,
          skinMode: prefs.skin,
          badge: draft.badge,
          spark: Boolean(draft.spark),
          agent: picked.agent,
          sourceLabel: !picked.isCurrent ? picked.title : undefined,
          pinned: null,
          now
        }), false)

        if (prefs.source !== 'local' && !this.stoppedByCorpusCap) {
          const nudgeEvent: DanmakuEvent = {
            id: `nudge-${now}`,
            kind: 'nudge',
            activity: picked,
            recentDone: recentDoneFor(picked.key),
            fromBackground: !picked.isCurrent,
            at: now
          }
          void this.maybeRefillAi([nudgeEvent], running, prefs, locale, now)
        }
      }
    }

    if (this.queue.length === 0) return null
    if (now - this.lastEmitAt < DRAIN_INTERVAL_MS[prefs.density]) return null

    const next = this.queue.shift() ?? null
    if (next) {
      this.lastEmitAt = now
      if (this.aiBufferCount > 0) this.aiBufferCount -= 1
    }
    return next
  }

  private async maybeRefillAi(
    events: readonly DanmakuEvent[],
    running: readonly DanmakuActivity[],
    prefs: DanmakuPreferences,
    locale: UiLocale,
    now: number
  ): Promise<void> {
    if (prefs.source === 'local' || this.stoppedByCorpusCap) return
    if (!this.deps.requestAi || (this.deps.aiSupported && !this.deps.aiSupported())) return
    if (this.aiBusy) return
    if (this.aiBufferCount >= 3) return

    const cooldown = AI_COOLDOWN_MS[prefs.source]
    if (this.lastAiRequestAt > 0 && now - this.lastAiRequestAt < cooldown) return

    const budget = readBudget(now)
    if (budget.count >= prefs.hourlyAiLimit) return

    const selected: { activity: DanmakuActivity; kind: DanmakuEvent['kind']; recentDone: string[] }[] = []
    const seen = new Set<string>()
    for (const ev of events) {
      if (seen.has(ev.activity.key)) continue
      seen.add(ev.activity.key)
      selected.push({ activity: ev.activity, kind: ev.kind, recentDone: ev.recentDone })
      if (selected.length >= 3) break
    }
    for (const act of running) {
      if (selected.length >= 3) break
      if (seen.has(act.key)) continue
      seen.add(act.key)
      selected.push({ activity: act, kind: 'progress', recentDone: [] })
    }
    if (selected.length === 0) return

    const snapshots = selected.map((entry) => toDanmakuSnapshot(entry.activity, entry.kind, entry.recentDone))
    const primaryConv = selected.find((entry) => entry.activity.conversationId)?.activity.conversationId

    this.aiBusy = true
    this.lastAiRequestAt = now

    try {
      const result = await this.deps.requestAi({
        tone: prefs.tone,
        ...(prefs.tone === 'custom' && prefs.customPrompt.trim() ? { customPrompt: prefs.customPrompt.trim() } : {}),
        locale,
        count: 6,
        snapshots,
        corpusMaxBytes: prefs.corpusMaxKb * 1024,
        corpusPolicy: prefs.corpusPolicy,
        ...(prefs.agent ? { agent: prefs.agent } : {}),
        ...(prefs.providerId ? { providerId: prefs.providerId } : {}),
        ...(prefs.model.trim() ? { model: prefs.model.trim() } : {}),
        ...(primaryConv && !prefs.providerId && !prefs.agent ? { conversationId: primaryConv } : {})
      })
      if (!result) return

      if (result.stoppedByCorpusCap) {
        this.stoppedByCorpusCap = true
        if (result.corpusBytes !== undefined && result.corpusLines !== undefined) {
          this.deps.onCorpusUpdated?.({ totalBytes: result.corpusBytes, totalLines: result.corpusLines, stoppedByCap: true })
        }
        return
      }

      // Only count against hourly AI quota when an actual model call produced lines.
      if (result.lines.length === 0) return
      writeBudget({ hourStart: budget.hourStart, count: budget.count + 1 })

      const emittedAt = (this.deps.now ?? Date.now)()
      // Feed freshly generated AI lines directly into the local bank so they are immediately reusable.
      this.local.mergeSavedCorpus(result.lines.map((line) => ({
        text: line.text,
        variant: line.variant,
        ...(line.badge ? { badge: line.badge } : {}),
        tone: prefs.tone,
        locale,
        createdAt: emittedAt
      })))
      if (result.corpusBytes !== undefined && result.corpusLines !== undefined) {
        this.deps.onCorpusUpdated?.({ totalBytes: result.corpusBytes, totalLines: result.corpusLines, stoppedByCap: false })
      }

      for (const line of result.lines) {
        const linked = line.sourceIndex !== undefined ? selected[line.sourceIndex]?.activity : selected[0]?.activity
        const item = this.buildItem({
          text: line.text,
          variant: line.variant,
          tone: prefs.tone,
          skinMode: prefs.skin,
          badge: line.badge,
          spark: line.variant === 'spotlight',
          agent: line.variant === 'progress' ? linked?.agent : undefined,
          sourceLabel: linked && !linked.isCurrent ? linked.title : undefined,
          pinned: null,
          now: emittedAt
        })
        this.enqueue(item, false)
        this.aiBufferCount += 1
      }
    } catch {
      // Silent fallback: local commentary keeps flowing without disturbing the user.
    } finally {
      this.aiBusy = false
    }
  }

  private enqueue(item: DanmakuRenderItem, priority: boolean): void {
    if (priority) {
      this.queue.unshift(item)
    } else {
      this.queue.push(item)
    }
    while (this.queue.length > MAX_QUEUE_SIZE) {
      const dropIndex = this.queue.findIndex((entry) => entry.pinned === null)
      if (dropIndex >= 0) this.queue.splice(dropIndex, 1)
      else this.queue.pop()
    }
  }

  private buildItem(input: {
    text: string
    variant: DanmakuVariant
    tone: DanmakuTone
    skinMode: DanmakuPreferences['skin']
    badge?: string
    spark: boolean
    agent?: AgentKind
    sourceLabel?: string
    jumpTarget?: DanmakuJumpTarget
    pinned: 'top' | 'bottom' | null
    now: number
  }): DanmakuRenderItem {
    const skin = pickDanmakuSkin(input.skinMode, this.lastSkin, this.deps.random)
    this.lastSkin = skin
    this.popCounter = (this.popCounter + 1) % 4
    const popAccent: 0 | 1 | 2 | 3 = input.variant === 'chatter'
      ? (this.popCounter === 1 ? 1 : this.popCounter === 2 ? 2 : this.popCounter === 3 ? 3 : 0)
      : 0

    return {
      id: `dm-${++this.seq}-${input.now}`,
      text: input.text,
      variant: input.variant,
      tone: input.tone,
      skin,
      popAccent,
      spark: input.spark || (input.variant === 'chatter' && popAccent === 2),
      badge: input.badge,
      agent: input.agent,
      sourceLabel: input.sourceLabel,
      jumpTarget: input.jumpTarget,
      pinned: input.pinned,
      createdAt: input.now
    }
  }
}
