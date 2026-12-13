import { createElement, isValidElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { StateCreator } from 'zustand'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentProfile, createRpcClient, Task, type ChatCatalog, type ModelProvider, type RpcConnection } from '@antumi/protocol'
import { useCore } from '../core-store'
import { setLocale } from '../i18n'
import { DEFAULT_PREFERENCES, usePreferences } from '../preferences'
import { AgentModelPicker } from './AgentModelPicker'
import { DelegationDialog } from './AgentDelegation'
import { launchOptions, type TaskLaunch } from './TaskLaunch'
import { TaskLaunchDialog } from './TaskLaunchDialog'

const state = vi.hoisted(() => ({
  elements: [] as unknown[],
  catalogs: {} as Record<string, ChatCatalog | null | undefined>,
  targets: [] as Array<{ profileId: string | null; name: string; description: string; agent: 'claude' | 'codex'; capability: 'readOnly' | 'develop' | null; readOnly: boolean; quota: { state: 'ok'; window: null; stale: false }; modelProvider?: string | null }>
}))

const hookState = vi.hoisted(() => ({
  active: false,
  cursor: 0,
  values: new Map<number, unknown>(),
  effects: [] as Array<() => void | (() => void)>
}))

vi.mock('react', async (load) => {
  const react = await load<typeof import('react')>()
  return {
    ...react,
    useState: (initial: unknown) => {
      if (!hookState.active) return react.useState(initial)
      const index = hookState.cursor++
      if (!hookState.values.has(index)) hookState.values.set(index, typeof initial === 'function' ? initial() : initial)
      return [hookState.values.get(index), (next: unknown) => {
        hookState.values.set(index, typeof next === 'function' ? next(hookState.values.get(index)) : next)
      }]
    },
    useEffect: (effect: () => void | (() => void), deps?: readonly unknown[]) => {
      if (hookState.active) hookState.effects.push(effect)
      else react.useEffect(effect, deps)
    }
  }
})

vi.mock('../agent-models', async (load) => {
  const actual = await load<typeof import('../agent-models')>()
  return {
    ...actual,
    useAgentCatalog: (agent: string | null, _enabled: boolean, _provider?: unknown, selected?: string | null) =>
      agent ? state.catalogs[`${agent}|${selected ?? ''}`] ?? null : null,
    useProviderCatalog: (agent: string | null, selected?: string | null) =>
      agent ? state.catalogs[`${agent}|${selected ?? ''}`] ?? null : null
  }
})

vi.hoisted(() => {
  vi.stubGlobal('window', { antumi: undefined, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) })
  vi.stubGlobal('navigator', { userAgent: 'Mac', platform: 'MacIntel' })
})

vi.mock('zustand', async (load) => {
  const zustand = await load<typeof import('zustand')>()
  return { ...zustand, create: <T>() => (initializer: StateCreator<T>) => {
    const store = zustand.create(initializer)
    return Object.assign((selector: (s: T) => unknown) => selector(store.getState()), store)
  } }
})

vi.mock('react/jsx-runtime', async (original) => {
  const runtime = await original<typeof import('react/jsx-runtime')>()
  const record = (...args: Parameters<typeof runtime.jsx>) => {
    const result = runtime.jsx(...args)
    state.elements.push(result)
    return result
  }
  return { ...runtime, jsx: record, jsxs: record }
})
vi.mock('react/jsx-dev-runtime', async (original) => {
  const runtime = await original<typeof import('react/jsx-dev-runtime')>()
  return { ...runtime, jsxDEV: (...args: Parameters<typeof runtime.jsxDEV>) => {
    const result = runtime.jsxDEV(...args)
    state.elements.push(result)
    return result
  } }
})

const claudeCatalog: ChatCatalog = {
  models: [
    { id: 'opus', label: 'Claude Opus', description: null, efforts: ['low', 'high'], isDefault: true },
    { id: 'sonnet', label: 'Claude Sonnet', description: null, efforts: ['low', 'high'], isDefault: false },
    { id: 'haiku', label: 'Claude Haiku', description: null, efforts: [], isDefault: false }
  ]
}
const providerCatalog: ChatCatalog = {
  models: [
    { id: 'proxy-default', label: 'Proxy Default', description: null, efforts: ['medium'], isDefault: true },
    { id: 'proxy-fast', label: 'Proxy Fast', description: null, efforts: [], isDefault: false }
  ]
}
const provider: ModelProvider = {
  id: 'gw',
  name: 'Gateway',
  preset: 'custom',
  anthropic: { baseUrl: 'https://gw.example/anthropic', auth: 'auth_token', env: {} },
  openai: null,
  gemini: null,
  models: [{ id: 'proxy-default', label: 'Proxy Default', contextWindow: null, maxOutput: null, efforts: ['medium'] }],
  defaultModel: 'proxy-default',
  smallModel: 'proxy-default',
  agents: ['claude'],
  headers: {},
  smallJobs: 'provider',
  hasKey: true,
  revision: 1,
  createdAt: 1,
  updatedAt: 1
}

function renderStateful(renderFn: () => ReturnType<typeof createElement>): string {
  state.elements.length = 0
  hookState.cursor = 0
  hookState.effects.length = 0
  hookState.active = true
  try {
    return renderToStaticMarkup(createElement(() => renderFn()))
  } finally {
    hookState.active = false
  }
}

beforeEach(() => {
  setLocale('zh-CN')
  hookState.values.clear()
  state.elements.length = 0
  state.catalogs = {
    'claude|': claudeCatalog,
    'claude|gw': providerCatalog
  }
  usePreferences.setState(DEFAULT_PREFERENCES, true)
})

describe('TaskLaunchDialog and DelegationDialog default model alignment', () => {
  it('shows agentDefaultModels in TaskLaunchDialog without baking it into tasks.start, respects overrides and reset, and isolates providers', async () => {
    const sent: Array<{ method: string; params: Record<string, unknown> }> = []
    const client = createRpcClient((frame) => {
      const request = JSON.parse(frame)
      sent.push(request)
      client.receive(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: {} }))
    })
    const rpc: RpcConnection = {
      ...client,
      features: ['task-launch-options', 'model-providers', 'chat-options'],
      close() {},
      closed: new Promise(() => {})
    }
    const task = Task.parse({
      id: 'task-1', title: 'Ship default model', details: '', repos: [{ path: '/repo', branch: null, worktreePath: null, reference: false }], dependsOn: [],
      status: 'pending', agent: 'claude', createdAt: 1, updatedAt: 1
    })
    useCore.setState({
      ...useCore.getInitialState(),
      rpc,
      tasks: { [task.id]: task },
      modelProviders: [provider],
      environment: { checkedAt: 1, searchPath: [], checks: [{ tool: 'claude', status: 'ok', signedIn: true, version: '1.0.0', path: '/bin/claude' }], detectedAgents: [] },
      chatSettings: { promptSuggestions: true, agentDefaultModels: { claude: { model: 'sonnet', effort: 'high' } } }
    }, true)

    const html = renderStateful(() => createElement(TaskLaunchDialog, { taskId: task.id }))
    expect(html).toContain('Claude Sonnet')
    expect(html).toContain('高')

    const picker = state.elements.find((el) => isValidElement(el) && el.type === AgentModelPicker)
    if (!isValidElement<{ defaultSelection?: { model?: string; effort?: string }; onChange: (next: { model?: string; effort?: string }) => void }>(picker)) {
      throw new Error('missing AgentModelPicker')
    }
    expect(picker.props.defaultSelection).toEqual({ model: 'sonnet', effort: 'high' })

    // Submitting without explicit pick sends model: null, effort: null so core applies agentDefaultModels.
    const form = state.elements.find((el) => isValidElement(el) && el.type === 'form')
    if (!isValidElement<{ onSubmit: (event: { preventDefault(): void }) => void }>(form)) throw new Error('missing form')
    form.props.onSubmit({ preventDefault() {} })
    await vi.waitFor(() => expect(sent.some((each) => each.method === 'tasks.start')).toBe(true))
    expect(sent.at(-1)?.params).toMatchObject({ id: task.id, model: null, effort: null })

    // Explicit override displays Haiku and sends model: 'haiku', effort: null.
    sent.length = 0
    hookState.values.clear()
    renderStateful(() => createElement(TaskLaunchDialog, { taskId: task.id }))
    const freshPicker = state.elements.find((el) => isValidElement(el) && el.type === AgentModelPicker)
    if (!isValidElement<{ onChange: (next: { model?: string; effort?: string }) => void }>(freshPicker)) throw new Error('missing AgentModelPicker')
    freshPicker.props.onChange({ model: 'haiku' })
    const overriddenHtml = renderStateful(() => createElement(TaskLaunchDialog, { taskId: task.id }))
    expect(overriddenHtml).toContain('Claude Haiku')
    expect(overriddenHtml).not.toContain('高')
    const overriddenForm = state.elements.find((el) => isValidElement(el) && el.type === 'form')
    if (!isValidElement<{ onSubmit: (event: { preventDefault(): void }) => void }>(overriddenForm)) throw new Error('missing form')
    overriddenForm.props.onSubmit({ preventDefault() {} })
    await vi.waitFor(() => expect(sent.some((each) => each.method === 'tasks.start')).toBe(true))
    expect(sent.at(-1)?.params).toMatchObject({ id: task.id, model: 'haiku', effort: null })

    // Resetting back to Default restores agentDefaultModels display and sends model: null, effort: null.
    sent.length = 0
    hookState.values.clear()
    renderStateful(() => createElement(TaskLaunchDialog, { taskId: task.id }))
    const pickerBeforeReset = state.elements.find((el) => isValidElement(el) && el.type === AgentModelPicker)
    if (!isValidElement<{ onChange: (next: { model?: string; effort?: string }) => void }>(pickerBeforeReset)) throw new Error('missing AgentModelPicker')
    pickerBeforeReset.props.onChange({ model: 'haiku' })
    renderStateful(() => createElement(TaskLaunchDialog, { taskId: task.id }))
    const pickerAfter = state.elements.find((el) => isValidElement(el) && el.type === AgentModelPicker)
    if (!isValidElement<{ onChange: (next: { model?: string; effort?: string }) => void }>(pickerAfter)) throw new Error('missing AgentModelPicker')
    pickerAfter.props.onChange({})
    const resetHtml = renderStateful(() => createElement(TaskLaunchDialog, { taskId: task.id }))
    expect(resetHtml).toContain('Claude Sonnet')
    expect(resetHtml).toContain('高')
    const resetForm = state.elements.find((el) => isValidElement(el) && el.type === 'form')
    if (!isValidElement<{ onSubmit: (event: { preventDefault(): void }) => void }>(resetForm)) throw new Error('missing form')
    resetForm.props.onSubmit({ preventDefault() {} })
    await vi.waitFor(() => expect(sent.some((each) => each.method === 'tasks.start')).toBe(true))
    expect(sent.at(-1)?.params).toMatchObject({ id: task.id, model: null, effort: null })

    // Saved profile without explicit model inherits agentDefaultModels; profile with model overrides it.
    hookState.values.clear()
    const defaultProfile = AgentProfile.parse({ id: '11111111-1111-4111-8111-111111111111', name: 'Dev', agent: 'claude', archivedAt: null, createdAt: 1, updatedAt: 1 })
    const taskWithProfile = { ...task, profileId: defaultProfile.id }
    useCore.setState({ tasks: { [task.id]: taskWithProfile }, agentProfiles: { [defaultProfile.id]: defaultProfile } })
    expect(renderStateful(() => createElement(TaskLaunchDialog, { taskId: task.id }))).toContain('Claude Sonnet')

    hookState.values.clear()
    const pinnedProfile = { ...defaultProfile, model: 'haiku', effort: null }
    useCore.setState({ agentProfiles: { [defaultProfile.id]: pinnedProfile } })
    const pinnedHtml = renderStateful(() => createElement(TaskLaunchDialog, { taskId: task.id }))
    expect(pinnedHtml).toContain('Claude Haiku')
    expect(pinnedHtml).not.toContain('高')

    // Provider route ignores native agentDefaultModels.
    hookState.values.clear()
    const providerTask = { ...task, profileId: null, launch: { modelProvider: 'gw' } }
    useCore.setState({ tasks: { [task.id]: providerTask }, agentProfiles: {} })
    const providerHtml = renderStateful(() => createElement(TaskLaunchDialog, { taskId: task.id }))
    expect(providerHtml).toContain('Proxy Default')
    expect(providerHtml).not.toContain('Claude Sonnet')
  })

  it('keeps launchOptions from baking inherited defaults into task launch payloads', () => {
    const inherited: TaskLaunch = {
      catalog: claudeCatalog,
      defaultModel: claudeCatalog.models[0],
      model: claudeCatalog.models[1],
      modelId: 'sonnet',
      efforts: ['low', 'high'],
      effort: 'high',
      offered: ['plan', 'ask'],
      mode: 'plan',
      planOnly: false,
      given: false,
      explicitModelId: undefined,
      explicitEffort: undefined,
      defaultSelection: { model: 'sonnet', effort: 'high' }
    }
    expect(launchOptions(inherited)).toEqual({ permissionMode: 'plan', model: null, effort: null })
    expect(launchOptions({ ...inherited, explicitModelId: 'haiku', explicitEffort: undefined })).toEqual({ permissionMode: 'plan', model: 'haiku', effort: null })
  })

  it('shows agentDefaultModels in DelegationDialog, omits unpicked model on dispatch, and respects explicit overrides and provider isolation', async () => {
    const sent: Array<{ method: string; params: Record<string, unknown> }> = []
    const client = createRpcClient((frame) => {
      const request = JSON.parse(frame)
      sent.push(request)
      if (request.method === 'agentCalls.targets') {
        client.receive(JSON.stringify({
          jsonrpc: '2.0',
          id: request.id,
          result: [{ profileId: null, name: 'Claude Code', description: '', agent: 'claude', capability: null, readOnly: true, quota: { state: 'ok', window: null, stale: false }, modelProvider: null }]
        }))
        return
      }
      client.receive(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: {} }))
    })
    const rpc: RpcConnection = {
      ...client,
      features: ['direct-agent-calls', 'provider-selection-v2'],
      close() {},
      closed: new Promise(() => {})
    }
    const conversation = {
      id: '22222222-2222-4222-8222-222222222222', title: 'Main', titleLocked: false, agent: 'claude' as const,
      workspacePath: '/w', projectPaths: [], managedWorkspace: true, sessionId: null, createdAt: 0, updatedAt: 0
    }
    useCore.setState({
      ...useCore.getInitialState(),
      rpc,
      modelProviders: [provider],
      conversations: { [conversation.id]: conversation },
      chatSettings: { promptSuggestions: true, agentDefaultModels: { claude: { model: 'sonnet', effort: 'high' } } }
    }, true)

    renderStateful(() => createElement(DelegationDialog, { conversation, onClose() {}, onHistory() {}, initial: { target: 'agent:claude', goal: 'Audit changes' } }))
    for (const effect of hookState.effects) effect()
    await new Promise<void>((resolve) => setImmediate(resolve))

    const html = renderStateful(() => createElement(DelegationDialog, { conversation, onClose() {}, onHistory() {}, initial: { target: 'agent:claude', goal: 'Audit changes' } }))
    expect(html).toContain('Claude Sonnet')
    expect(html).toContain('高')

    // Dispatching without explicit pick omits model/effort so core applies agentDefaultModels.
    const form = state.elements.find((el) => isValidElement(el) && el.type === 'form')
    if (!isValidElement<{ onSubmit: (event: { preventDefault(): void }) => void }>(form)) throw new Error('missing form')
    form.props.onSubmit({ preventDefault() {} })
    await vi.waitFor(() => expect(sent.some((each) => each.method === 'agentCalls.dispatch')).toBe(true))
    const directCall = sent.find((each) => each.method === 'agentCalls.dispatch')!
    expect(directCall.params.agent).toBe('claude')
    expect(directCall.params.model).toBeUndefined()
    expect(directCall.params.effort).toBeUndefined()

    // Explicit override displays Haiku and passes model: 'haiku' on dispatch.
    sent.length = 0
    hookState.values.clear()
    renderStateful(() => createElement(DelegationDialog, { conversation, onClose() {}, onHistory() {}, initial: { target: 'agent:claude', goal: 'Audit changes' } }))
    for (const effect of hookState.effects) effect()
    await new Promise<void>((resolve) => setImmediate(resolve))
    renderStateful(() => createElement(DelegationDialog, { conversation, onClose() {}, onHistory() {}, initial: { target: 'agent:claude', goal: 'Audit changes' } }))
    const picker = state.elements.find((el) => isValidElement(el) && el.type === AgentModelPicker)
    if (!isValidElement<{ onChange: (next: { model?: string; effort?: string }) => void }>(picker)) throw new Error('missing AgentModelPicker')
    picker.props.onChange({ model: 'haiku' })
    const overriddenHtml = renderStateful(() => createElement(DelegationDialog, { conversation, onClose() {}, onHistory() {}, initial: { target: 'agent:claude', goal: 'Audit changes' } }))
    expect(overriddenHtml).toContain('Claude Haiku')
    expect(overriddenHtml).not.toContain('高')
    const overriddenForm = state.elements.find((el) => isValidElement(el) && el.type === 'form')
    if (!isValidElement<{ onSubmit: (event: { preventDefault(): void }) => void }>(overriddenForm)) throw new Error('missing form')
    overriddenForm.props.onSubmit({ preventDefault() {} })
    await vi.waitFor(() => expect(sent.some((each) => each.method === 'agentCalls.dispatch')).toBe(true))
    expect(sent.find((each) => each.method === 'agentCalls.dispatch')?.params).toMatchObject({ agent: 'claude', model: 'haiku' })

    // Resetting back to Default restores agentDefaultModels display and omits model/effort.
    sent.length = 0
    hookState.values.clear()
    renderStateful(() => createElement(DelegationDialog, { conversation, onClose() {}, onHistory() {}, initial: { target: 'agent:claude', goal: 'Audit changes' } }))
    for (const effect of hookState.effects) effect()
    await new Promise<void>((resolve) => setImmediate(resolve))
    renderStateful(() => createElement(DelegationDialog, { conversation, onClose() {}, onHistory() {}, initial: { target: 'agent:claude', goal: 'Audit changes' } }))
    const pickerSet = state.elements.find((el) => isValidElement(el) && el.type === AgentModelPicker)
    if (!isValidElement<{ onChange: (next: { model?: string; effort?: string }) => void }>(pickerSet)) throw new Error('missing AgentModelPicker')
    pickerSet.props.onChange({ model: 'haiku' })
    renderStateful(() => createElement(DelegationDialog, { conversation, onClose() {}, onHistory() {}, initial: { target: 'agent:claude', goal: 'Audit changes' } }))
    const pickerReset = state.elements.find((el) => isValidElement(el) && el.type === AgentModelPicker)
    if (!isValidElement<{ onChange: (next: { model?: string; effort?: string }) => void }>(pickerReset)) throw new Error('missing AgentModelPicker')
    pickerReset.props.onChange({})
    const resetHtml = renderStateful(() => createElement(DelegationDialog, { conversation, onClose() {}, onHistory() {}, initial: { target: 'agent:claude', goal: 'Audit changes' } }))
    expect(resetHtml).toContain('Claude Sonnet')
    expect(resetHtml).toContain('高')
    const resetForm = state.elements.find((el) => isValidElement(el) && el.type === 'form')
    if (!isValidElement<{ onSubmit: (event: { preventDefault(): void }) => void }>(resetForm)) throw new Error('missing form')
    resetForm.props.onSubmit({ preventDefault() {} })
    await vi.waitFor(() => expect(sent.some((each) => each.method === 'agentCalls.dispatch')).toBe(true))
    const resetCall = sent.find((each) => each.method === 'agentCalls.dispatch')!
    expect(resetCall.params.model).toBeUndefined()
    expect(resetCall.params.effort).toBeUndefined()

    // Switching to a provider route ignores native agentDefaultModels.
    const providerPicker = state.elements.find((el) => isValidElement<{ agent?: string; value?: string | null; onChange?: (value: string | null) => void }>(el) && el.props.agent === 'claude' && 'value' in el.props && typeof el.props.onChange === 'function')
    if (!isValidElement<{ onChange: (value: string | null) => void }>(providerPicker)) throw new Error('missing ProviderPicker')
    providerPicker.props.onChange('gw')
    const providerHtml = renderStateful(() => createElement(DelegationDialog, { conversation, onClose() {}, onHistory() {}, initial: { target: 'agent:claude', goal: 'Audit changes' } }))
    expect(providerHtml).toContain('Proxy Default')
    expect(providerHtml).not.toContain('Claude Sonnet')
  })
})
