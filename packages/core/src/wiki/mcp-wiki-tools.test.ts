import { describe, expect, it } from 'vitest'
import type { RpcConnection } from '@antumi/protocol'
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
    expect(proposeTools.map((t) => t.spec.name)).toEqual(['wiki_index', 'wiki_read', 'wiki_propose'])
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

  it('enforces the 3-read per-turn cap to prevent endless wiki loops', async () => {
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
  })
})
