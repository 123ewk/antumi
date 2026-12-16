import { describe, expect, it } from 'vitest'
import type { RpcConnection } from '@antumi/protocol'
import { antumiReadTools } from '../agent-command'
import { wikiToolsOverCore } from './mcp-wiki-tools'

function mockCore(overrides: { wikiEnabled?: boolean } = {}) {
  let readCalls = 0
  const call = async (method: string, params: unknown) => {
    if (method === 'system.chatSettings') return { wikiEnabled: overrides.wikiEnabled ?? true }
    if (method === 'wiki.index') {
      return {
        repoKey: '/repo',
        projectPath: '/repo',
        storageDir: '/home/wikis/abc',
        headCommit: 'aaa1111',
        entries: [{
          repoKey: '/repo',
          pageId: 'modules/core-auth',
          category: 'modules',
          title: '认证',
          summary: '登录鉴权',
          sources: ['src/auth.ts'],
          lastVerifiedCommit: 'aaa1111',
          density: 'compact',
          status: 'fresh',
          charCount: 120,
          readCount: 1,
          updatedAt: 1,
          changedSources: []
        }]
      }
    }
    if (method === 'wiki.readPage') {
      readCalls++
      const pageId = typeof params === 'object' && params !== null && 'pageId' in params && typeof params.pageId === 'string'
        ? params.pageId
        : 'modules/core-auth'
      return {
        page: {
          repoKey: '/repo',
          pageId,
          category: 'modules',
          title: '认证',
          summary: '登录鉴权',
          sources: ['src/auth.ts'],
          lastVerifiedCommit: 'aaa1111',
          density: 'compact',
          status: 'fresh',
          charCount: 120,
          readCount: readCalls,
          updatedAt: 1,
          changedSources: []
        },
        markdown: '## 1. 职责与边界\n\n核心正文',
        agentMarkdown: '## 1. 职责与边界\n\n核心正文',
        staleWarning: null
      }
    }
    throw new Error(`unexpected rpc ${method}`)
  }
  const withCore = async <T>(action: (rpc: RpcConnection) => Promise<T>): Promise<T> => {
    return action({ call } as unknown as RpcConnection)
  }
  return { withCore, getReadCalls: () => readCalls }
}

describe('mcp-wiki-tools', () => {
  it('exposes only read tools for read-only access and includes propose for propose access', () => {
    const { withCore } = mockCore()
    const readTools = wikiToolsOverCore(withCore, 'conv-1', 'read')
    expect(readTools.map((t) => t.spec.name)).toEqual(['wiki_index', 'wiki_read'])

    const proposeTools = wikiToolsOverCore(withCore, 'conv-1', 'propose')
    expect(proposeTools.map((t) => t.spec.name)).toEqual(['wiki_index', 'wiki_read', 'wiki_note', 'wiki_propose'])
    const [, read, note, propose] = proposeTools.map(tool => tool.spec)
    expect(read?.description).toContain('调用链')
    expect(note?.description).toContain('验证依据')
    expect(note?.inputSchema).toMatchObject({ properties: { fact: { maxLength: 2000 } } })
    expect(propose?.inputSchema).toMatchObject({ properties: { summaryOfChanges: { maxLength: 2000 }, notes: { maxLength: 4000 } } })
  })

  it('refuses immediately when global wikiEnabled is turned off mid-session', async () => {
    const { withCore, getReadCalls } = mockCore({ wikiEnabled: false })
    const tools = wikiToolsOverCore(withCore, 'conv-1', 'read')
    const read = tools.find((t) => t.spec.name === 'wiki_read')!
    const res = await read.run({ pageId: 'modules/core-auth' })
    expect(res.isError).toBe(false)
    expect(res.content[0]!.text).toContain('关闭了项目 Wiki')
    expect(getReadCalls()).toBe(0)
  })

  it('limits repeated reads of the same page without blocking other pages', async () => {
    const { withCore, getReadCalls } = mockCore({ wikiEnabled: true })
    const tools = wikiToolsOverCore(withCore, 'conv-1', 'read')
    const read = tools.find((t) => t.spec.name === 'wiki_read')!
    for (let i = 0; i < 3; i++) {
      const r = await read.run({ pageId: 'modules/core-auth' })
      expect(r.content[0]!.text).toContain('核心正文')
    }
    const fourth = await read.run({ pageId: 'modules/core-auth' })
    expect(fourth.content[0]!.text).toContain('上限')
    expect(getReadCalls()).toBe(3)
    expect(fourth.content[0]!.text).not.toContain('请直接阅读真实源码')
    expect((await read.run({ pageId: 'modules/other' })).content[0]!.text).toContain('核心正文')
  })

  it('includes wiki_index and wiki_read in antumiReadTools and omits empty skeletons from wiki_index', async () => {
    for (const todos of [true, false]) {
      expect(antumiReadTools(todos)).toEqual(expect.arrayContaining(['wiki_index', 'wiki_read']))
      expect(antumiReadTools(todos)).not.toContain('wiki_propose')
    }

    let failNextRead = true
    let withCoreCalls = 0
    const call = async (method: string) => {
      if (method === 'system.chatSettings') return { wikiEnabled: true }
      if (method === 'wiki.index') {
        return {
          repoKey: '/repo',
          projectPath: '/repo',
          storageDir: '/home/wikis/abc',
          headCommit: 'aaa1111',
          entries: [
            { repoKey: '/repo', pageId: 'modules/populated', category: 'modules', title: '核心', summary: '已整理', sources: ['src/a.ts'], lastVerifiedCommit: 'aaa1111', density: 'compact', status: 'fresh', freshness: 'minor-drift', charCount: 100, readCount: 0, updatedAt: 1, changedSources: ['src/a.ts'], unverifiedSources: [], deletedSources: [] },
            { repoKey: '/repo', pageId: 'modules/empty-one', category: 'modules', title: '空模块', summary: '尚未整理', sources: ['src/b.ts'], lastVerifiedCommit: 'aaa1111', density: 'compact', status: 'empty', charCount: 10, readCount: 0, updatedAt: 1, changedSources: [], unverifiedSources: [], deletedSources: [] }
          ]
        }
      }
      if (method === 'wiki.readPage') {
        if (failNextRead) {
          failNextRead = false
          throw new Error('找不到 Wiki 页面')
        }
        return {
          page: { repoKey: '/repo', pageId: 'modules/populated', category: 'modules', title: '核心', summary: '已整理', sources: ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts', 'src/e.ts', 'src/old.ts'], lastVerifiedCommit: 'aaa1111', density: 'compact', status: 'stale', charCount: 100, readCount: 1, updatedAt: 1, changedSources: [], unverifiedSources: [], deletedSources: ['src/old.ts'] },
          markdown: '## 1. 职责与边界\n\nOK',
          agentMarkdown: '## 1. 职责与边界\n\nOK `src/a.ts`',
          staleWarning: '已删除 src/old.ts'
        }
      }
      throw new Error(`unexpected ${method}`)
    }
    const withCore = async <T>(action: (rpc: RpcConnection) => Promise<T>): Promise<T> => {
      withCoreCalls++
      return action({ call } as unknown as RpcConnection)
    }
    const tools = wikiToolsOverCore(withCore, 'conv-1', 'read')
    const indexTool = tools.find((t) => t.spec.name === 'wiki_index')!
    const indexRes = await indexTool.run({})
    expect(indexRes.content[0]!.text).toContain('modules/populated [微调: 1 改]')
    expect(indexRes.content[0]!.text).not.toContain('modules/empty-one')
    expect(indexRes.content[0]!.text).toContain('另有 1 个未整理模块骨架')
    expect(withCoreCalls).toBe(1) // turnedOff + wiki.index share one withCore connection

    // Failed read must not consume the 3-read quota.
    const readTool = tools.find((t) => t.spec.name === 'wiki_read')!
    const failed = await readTool.run({ pageId: 'modules/missing' })
    expect(failed.isError).toBe(true)
    for (let i = 0; i < 3; i++) {
      const ok = await readTool.run({ pageId: 'modules/populated', includeSources: i === 2 })
      expect(ok.isError).toBe(false)
      expect(ok.content[0]!.text).toContain('OK')
      if (i === 2) expect(ok.content[0]!.text).toContain('src/b.ts')
      else {
        expect(ok.content[0]!.text).toContain('另有 4 个')
        expect(ok.content[0]!.text).not.toContain('src/b.ts')
      }
      expect(ok.content[0]!.text.match(/src\/a\.ts/g)).toHaveLength(1)
      expect(ok.content[0]!.text.match(/src\/old\.ts/g)).toHaveLength(1)
    }
  })
})
