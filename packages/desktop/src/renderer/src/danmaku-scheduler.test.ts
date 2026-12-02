import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DanmakuActivity, DanmakuEvent } from './danmaku-events'
import { DEFAULT_DANMAKU_PREFERENCES, type DanmakuPreferences } from './danmaku-preferences'
import { DanmakuScheduler } from './danmaku-scheduler'

const ACTIVITY: DanmakuActivity = {
  key: 'task:bg-1',
  mode: 'task',
  title: '登录重构',
  agent: 'claude',
  actor: 'Claude',
  action: '运行 vitest',
  state: 'running',
  elapsedSec: 120,
  target: { kind: 'task', id: 'bg-1' },
  isCurrent: false
}

function makeEvent(kind: DanmakuEvent['kind'], at: number): DanmakuEvent {
  return {
    id: `ev-${kind}-${at}`,
    kind,
    activity: ACTIVITY,
    recentDone: ['修改 auth.ts'],
    fromBackground: true,
    at
  }
}

function prefs(overrides: Partial<DanmakuPreferences> = {}): DanmakuPreferences {
  return { ...DEFAULT_DANMAKU_PREFERENCES, enabled: true, ...overrides }
}

describe('DanmakuScheduler', () => {
  beforeEach(() => {
    try {
      localStorage.clear()
    } catch {
      // Ignore in Node-only environments.
    }
  })

  it('never calls AI in local-only mode and still emits progress and pinned completion banners', () => {
    let now = 10_000
    const requestAi = vi.fn()
    const scheduler = new DanmakuScheduler({ requestAi, aiSupported: () => true, now: () => now })

    scheduler.handleEvents([makeEvent('completed', now)], [], prefs({ source: 'local' }), 'zh-CN')
    expect(requestAi).not.toHaveBeenCalled()

    const banner = scheduler.tick([], () => [], prefs({ source: 'local' }), 'zh-CN', 0)
    expect(banner?.variant).toBe('milestone')
    expect(banner?.pinned).toBe('top')
    expect(banner?.jumpTarget).toEqual({ kind: 'task', id: 'bg-1' })
    expect(banner?.sourceLabel).toBe('登录重构')
  })

  it('enforces maxVisible ceiling for scrolling items while letting pinned alerts through', () => {
    let now = 20_000
    const scheduler = new DanmakuScheduler({ now: () => now })
    const p = prefs({ source: 'local', maxVisible: 3 })

    scheduler.handleEvents([makeEvent('progress', now)], [ACTIVITY], p, 'zh-CN')
    now += 5_000
    // Blocked when on-screen count already reached maxVisible.
    expect(scheduler.tick([ACTIVITY], () => [], p, 'zh-CN', 3)).toBeNull()
    // Released once screen has room.
    expect(scheduler.tick([ACTIVITY], () => [], p, 'zh-CN', 2)).not.toBeNull()

    // Pinned awaiting alert still surfaces even when scrolling lanes are full.
    scheduler.handleEvents([makeEvent('awaiting', now)], [ACTIVITY], p, 'zh-CN')
    const alert = scheduler.tick([ACTIVITY], () => [], p, 'zh-CN', 3)
    expect(alert?.variant).toBe('alert')
    expect(alert?.pinned).toBe('bottom')
    expect(alert?.jumpTarget).toEqual({ kind: 'task', id: 'bg-1' })
  })

  it('batches AI lines on state change and respects cooldown', async () => {
    let now = 100_000
    const requestAi = vi.fn().mockResolvedValue({
      lines: [
        { text: '刚把 auth.ts 摁进土里', variant: 'progress', badge: '进度', sourceIndex: 0 },
        { text: '显卡正在替你渡劫', variant: 'spotlight', badge: '暴击', sourceIndex: 0 },
        { text: '再改一遍就要成仙了', variant: 'chatter', sourceIndex: 0 }
      ],
      model: 'claude-haiku'
    })
    const scheduler = new DanmakuScheduler({ requestAi, aiSupported: () => true, now: () => now })
    const p = prefs({ source: 'ai' })

    scheduler.handleEvents([makeEvent('progress', now)], [ACTIVITY], p, 'zh-CN')
    await Promise.resolve()
    expect(requestAi).toHaveBeenCalledTimes(1)

    // Another event within 35s cooldown does not trigger a second AI call.
    now += 10_000
    scheduler.handleEvents([makeEvent('progress', now)], [ACTIVITY], p, 'zh-CN')
    await Promise.resolve()
    expect(requestAi).toHaveBeenCalledTimes(1)
  })

  it('freezes AI calls after stoppedByCorpusCap and replays hydrated saved AI corpus at zero tokens', async () => {
    let now = 200_000
    const requestAi = vi.fn().mockResolvedValue({
      lines: [],
      model: null,
      corpusBytes: 600_000,
      corpusLines: 500,
      stoppedByCorpusCap: true
    })
    const scheduler = new DanmakuScheduler({ requestAi, aiSupported: () => true, now: () => now })
    scheduler.hydrateCorpus([
      { text: '已沉淀的赛博玄学语录', variant: 'spotlight', badge: '语录库', tone: 'roast', locale: 'zh-CN', createdAt: 1000 }
    ])
    const p = prefs({ source: 'hybrid', corpusPolicy: 'stop-ai', corpusMaxKb: 512 })

    scheduler.handleEvents([makeEvent('progress', now)], [ACTIVITY], p, 'zh-CN')
    await Promise.resolve()
    expect(requestAi).toHaveBeenCalledTimes(1)

    // Even well past cooldown, AI is not called again while cap remains frozen.
    now += 120_000
    scheduler.handleEvents([makeEvent('progress', now)], [ACTIVITY], p, 'zh-CN')
    await Promise.resolve()
    expect(requestAi).toHaveBeenCalledTimes(1)
  })
})
