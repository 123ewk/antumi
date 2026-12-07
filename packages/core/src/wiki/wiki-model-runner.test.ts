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
})
