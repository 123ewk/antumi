import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DanmakuGenerateParams } from '@antumi/protocol'
import { DanmakuCorpusStore } from './danmaku-corpus'
import { DanmakuService } from './danmaku-service'

const tempDirs: string[] = []

async function makeStore(): Promise<DanmakuCorpusStore> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'antumi-danmaku-corpus-'))
  tempDirs.push(dir)
  return new DanmakuCorpusStore(dir)
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) await rm(dir, { recursive: true, force: true })
  }
})

describe('DanmakuCorpusStore', () => {
  it('appends deduplicated lines, reports folder size and clears cleanly', async () => {
    const store = await makeStore()
    const first = await store.append('roast', 'zh-CN', [
      { text: '电子木鱼敲得飞起', variant: 'chatter' },
      { text: '电子木鱼敲得飞起', variant: 'chatter' },
      { text: '刚把 auth.ts 摁进土里', variant: 'progress', badge: '进度' }
    ])
    expect(first.added).toBe(2)
    expect(first.totalLines).toBe(2)
    expect(first.totalBytes).toBeGreaterThan(0)

    const inspected = await store.inspect()
    expect(inspected.byTone.roast).toBe(2)
    expect(inspected.totalBytes).toBe(first.totalBytes)
    expect(inspected.entries).toHaveLength(2)

    const cleared = await store.clear()
    expect(cleared.totalLines).toBe(0)
    expect(cleared.totalBytes).toBe(0)
  })

  it('auto-prunes oldest entries when auto-clean exceeds maxBytes', async () => {
    const store = await makeStore()
    const bigBatch = Array.from({ length: 40 }, (_, i) => ({
      text: `第 ${i} 条非常丰富的抽象毒舌开发进度弹幕内容用于测试自动清理上限控制`,
      variant: 'chatter' as const
    }))
    const saved = await store.append('roast', 'zh-CN', bigBatch, {
      maxBytes: 1800,
      policy: 'auto-clean'
    })
    expect(saved.totalBytes).toBeLessThanOrEqual(1800)
    expect(saved.totalLines).toBeGreaterThan(0)
    expect(saved.totalLines).toBeLessThan(40)
  })

  it('stops calling AI when stop-ai cap is reached in DanmakuService', async () => {
    const store = await makeStore()
    const lines = Array.from({ length: 300 }, (_, i) => ({
      text: `保存好的本地抽象毒舌语录第 ${i} 号——让你的终端充满赛博玄学与欢乐进度播报`,
      variant: 'chatter' as const
    }))
    const seeded = await store.append('roast', 'zh-CN', lines, { maxBytes: 1024 * 1024, policy: 'stop-ai' })
    expect(seeded.totalBytes).toBeGreaterThan(32 * 1024)

    const ask = vi.fn()
    const service = new DanmakuService({ quick: { ask }, corpus: store })
    const params: DanmakuGenerateParams = {
      tone: 'roast',
      locale: 'zh-CN',
      count: 6,
      corpusMaxBytes: 32 * 1024,
      corpusPolicy: 'stop-ai',
      snapshots: [{ mode: 'task', title: '登录重构', recentDone: [], elapsedSec: 60, eventKind: 'progress' }]
    }

    const res = await service.generate(params)
    expect(ask).not.toHaveBeenCalled()
    expect(res.stoppedByCorpusCap).toBe(true)
    expect(res.lines).toEqual([])
    expect(res.corpusBytes).toBeGreaterThanOrEqual(32 * 1024)
  })
})
