import { describe, expect, it } from 'vitest'
import { ModelProvider, type AgentKind } from '@antumi/protocol'
import type { DanmakuRoutes } from '../danmaku-route'
import type { QuickProvider, QuickRequests } from '../quick-request'
import { Rejection } from '../rejection'
import { availableWikiSummaryAgents, createWikiModelRunner } from './wiki-model-runner'

const sampleProvider = ModelProvider.parse({
  id: 'p-deepseek',
  name: 'DS-gs',
  hasKey: true,
  agents: ['claude'],
  openai: null,
  anthropic: { baseUrl: 'https://api.example.com/anthropic', auth: 'api_key', env: {} },
  models: [{ id: 'deepseek-flash-gs', label: 'DeepSeek Flash', contextWindow: 128_000, maxOutput: 8_192, efforts: [] }],
  defaultModel: 'deepseek-flash-gs',
  smallModel: 'deepseek-flash-gs',
  headers: {},
  revision: 1,
  createdAt: 1,
  updatedAt: 1
})

describe('wiki-model-runner', () => {
  it('lists only agents supporting quick or driverQuick and excludes workbuddy', () => {
    const agents = availableWikiSummaryAgents([])
    expect(agents).toContain('claude')
    expect(agents).toContain('antigravity')
    expect(agents).not.toContain('workbuddy')
    expect(availableWikiSummaryAgents(['claude'])).not.toContain('claude')
  })

  it('rejects unsupported explicit agent with an actionable Chinese hint', async () => {
    const quick = { ask: async () => ({ text: 'ok', model: 'm' }) } as unknown as QuickRequests
    const routes = { resolve: () => { throw new Rejection('quick-unsupported', 'none') } } as unknown as DanmakuRoutes
    const run = createWikiModelRunner({
      quick,
      routes,
      environment: () => null,
      disabledAgents: () => [],
      providers: () => [],
      resolveProvider: () => null,
      smallJobModel: () => undefined
    })

    await expect(run({ mode: 'agent', agent: 'workbuddy' }, 'hi')).rejects.toThrow(/暂不支持后台单次汇总请求/)
  })

  it('routes explicit provider and auto fallback directly over keyed ModelProvider', async () => {
    const calls: Array<{ agent: AgentKind; model?: string; provider?: QuickProvider }> = []
    const quick = {
      ask: async (agent: AgentKind, _prompt: string, model?: string, _tracking?: unknown, provider?: QuickProvider) => {
        calls.push({ agent, model, provider })
        return { text: '{"ok":true}', model: provider?.model ?? model ?? null }
      }
    } as unknown as QuickRequests
    const routes = { resolve: () => { throw new Rejection('quick-unsupported', 'no quick agent') } } as unknown as DanmakuRoutes
    const run = createWikiModelRunner({
      quick,
      routes,
      environment: () => null,
      disabledAgents: () => [],
      providers: () => [sampleProvider],
      resolveProvider: (id) => (id === sampleProvider.id ? { provider: sampleProvider, apiKey: 'sk-test' } : null),
      smallJobModel: () => undefined
    })

    const explicit = await run({ mode: 'provider', providerId: 'p-deepseek', model: 'deepseek-flash-gs' }, 'summarize')
    expect(explicit.model).toBe('deepseek-flash-gs')
    expect(calls[0]?.provider?.apiKey).toBe('sk-test')

    const autoRes = await run({ mode: 'auto' }, 'summarize')
    expect(autoRes.model).toBe('deepseek-flash-gs')
    expect(calls).toHaveLength(2)
  })

  it('preserves real route errors in auto mode, avoids calling the same provider twice, and falls back across providers', async () => {
    const provider2 = ModelProvider.parse({
      ...sampleProvider,
      id: 'p-backup',
      name: 'Backup Provider',
      models: [{ id: 'backup-model', label: 'Backup', contextWindow: 128_000, maxOutput: 8_192, efforts: [] }],
      defaultModel: 'backup-model',
      smallModel: 'backup-model'
    })

    // Case 1: Single failing provider via DanmakuRoutes must not be retried twice and must surface the real error.
    const seen1: string[] = []
    const runSingleFail = createWikiModelRunner({
      quick: {
        ask: async (_a: AgentKind, _p: string, _m?: string, _t?: unknown, provider?: QuickProvider) => {
          seen1.push(provider?.model ?? 'agent')
          throw new Error('HTTP 429 rate limited')
        }
      } as unknown as QuickRequests,
      routes: {
        resolve: () => ({
          agent: 'claude',
          source: 'auto',
          model: 'deepseek-flash-gs',
          provider: { id: sampleProvider.id, name: sampleProvider.name, label: null, request: { endpoint: { api: 'anthropic', baseUrl: 'https://api.example.com/anthropic', auth: 'api_key' }, apiKey: 'sk-1', model: 'deepseek-flash-gs', routeKey: 'r1' } }
        })
      } as unknown as DanmakuRoutes,
      environment: () => null,
      disabledAgents: () => [],
      providers: () => [sampleProvider],
      resolveProvider: (id) => (id === sampleProvider.id ? { provider: sampleProvider, apiKey: 'sk-1' } : null),
      smallJobModel: () => undefined
    })
    await expect(runSingleFail({ mode: 'auto' }, 'summarize')).rejects.toThrow(/429 rate limited/)
    expect(seen1).toEqual(['deepseek-flash-gs'])

    // Case 2: First provider fails -> falls back to second provider cleanly.
    const seen2: string[] = []
    const runMultiFallback = createWikiModelRunner({
      quick: {
        ask: async (_a: AgentKind, _p: string, _m?: string, _t?: unknown, provider?: QuickProvider) => {
          seen2.push(provider?.model ?? 'agent')
          if (provider?.model === 'deepseek-flash-gs') throw new Error('quota exceeded')
          return { text: '{"ok":true}', model: provider?.model ?? null }
        }
      } as unknown as QuickRequests,
      routes: { resolve: () => { throw new Rejection('quick-unsupported', 'no quick agent') } } as unknown as DanmakuRoutes,
      environment: () => null,
      disabledAgents: () => [],
      providers: () => [sampleProvider, provider2],
      resolveProvider: (id) => {
        if (id === sampleProvider.id) return { provider: sampleProvider, apiKey: 'sk-1' }
        if (id === provider2.id) return { provider: provider2, apiKey: 'sk-2' }
        return null
      },
      smallJobModel: () => undefined
    })
    const res = await runMultiFallback({ mode: 'auto' }, 'summarize')
    expect(res.model).toBe('backup-model')
    expect(seen2).toEqual(['deepseek-flash-gs', 'backup-model'])
  })
})
