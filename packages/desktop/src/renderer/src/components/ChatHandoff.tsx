import { t } from '../i18n'
import { accountsSupported, agentDescriptor, checkTaskHandoff, offersServiceTier, quotaVerdict, type ChatImage, type ChatPermissionMode, type ChatReference, type AgentKind, type ChatModel, type Conversation, type ModelProvider, type TaskLaunchOptions } from '@antumi/protocol'
import { agentDefaultModelChoice, resolveEffectiveModelChoice, resolveModel, useAgentCatalogState } from '../agent-models'
import { providerFor, servingProviders } from '../model-provider-choice'
import { cancelHandoff, chooseHandoffAccount, chooseHandoffModel, chooseHandoffProvider, useHandoffs, type PendingHandoff } from '../chat-handoff'
import { perform, setSettingsOpen, useCore, useTaskHandoffSupported } from '../core-store'
import { useInstalledAgents } from '../installed-agents'
import { agentLabel, reasonText } from '../labels'
import { useNow } from '../usage-format'
import { accountPickerOptions } from './AccountPicker'
import { confirmQuota, modelText, quotaLevel } from './AgentQuota'
import { modelMeta, type PickerOption } from './ChatPicker'
import { AgentIcon } from './icons'
import { providerOptions } from './ProviderPicker'
import { defaultStartMode, effortOption, serviceTierOptions, startModes, useAgentBackend } from './ChatOptionsBar'
import { startOptions } from './ConversationActions'
import type { RouteModel } from './ModelRoutePicker'
import { askConfirm } from '../confirm-dialog'

// The route of the agent taking over, as the composer's route menu takes it: its providers and own
// accounts, its models, effort and speed, each pick going into the pending handoff.
export type HandoffRoute = {
  providers: readonly PickerOption[]
  provider: string
  onProvider: (provider: string) => void
  accounts: readonly PickerOption[]
  account: string
  onAccount: (account: string) => void
  onManage?: () => void
  placeholder: string
  models: readonly RouteModel[]
  model: string | null
  resolvedModel: string | null
  effort: string | null
  tier: string | null
  onModel: (model: string) => void
  onEffort: (effort: string) => void
  onTier: (tier: string) => void
  onRefresh?: () => void
  refreshing: boolean
  refreshFailed: boolean
}

export type ComposerHandoff = {
  // The agent at work now: a task's, for a task's chat.
  from: AgentKind
  // Others installed here, to hand to; none, and the composer offers no switch.
  targets: readonly AgentKind[]
  // The route menu's row of agents: the one at work first, then each to hand to.
  agents: readonly PickerOption[]
  // The agent the next send hands the chat to, with the mode, model and effort it starts in. modes
  // is empty where the mode is not the user's to pick: an older core, or a task still planned.
  target: {
    agent: AgentKind
    model: ChatModel | undefined
    modes: readonly ChatPermissionMode[]
    mode: ChatPermissionMode | null
    options: Pick<TaskLaunchOptions, 'permissionMode' | 'model' | 'effort'> & { modelProvider?: string | null; serviceTier?: string | null; account?: string | null }
    route: HandoffRoute
  } | null
  // Why it cannot go now (a task's chat waits for its turn to end), or null.
  blocker: string | null
  // A free conversation's agent mid-turn is stopped for it, once the user agrees.
  stopsRunning: boolean
  // Hands the chat over with the note and attached images. Resolves to whether it went.
  send: (note: string, references?: ChatReference[]) => Promise<boolean>
}

// The mode an agent takes over in: the one picked for it, else the one the chat is in where it has
// that, else its own default. Shown before the handoff, so a mode it lacks never drops unseen.
export function handoffMode(agent: AgentKind, offered: readonly ChatPermissionMode[], picked: ChatPermissionMode | undefined, current: string | null | undefined): ChatPermissionMode {
  return offered.find((mode) => mode === picked) ?? offered.find((mode) => mode === current) ?? defaultStartMode(agent, offered)
}

// The provider the agent taking over runs on: the one picked for it, else the conversation's where
// that serves it. null: its own account.
export function handoffProvider(providers: readonly ModelProvider[], conversationProvider: string | null | undefined, pending: PendingHandoff | null | undefined): ModelProvider | null {
  if (!pending) return null
  return providerFor(providers, pending.modelProvider !== undefined ? pending.modelProvider : conversationProvider, pending.agent)
}

// The speed a handoff starts at, as the new conversation page keeps it: one the model offers, else
// none; off on the agent's own account is its own speed again, not Standard picked on purpose.
export function handoffTier(model: Pick<ChatModel, 'serviceTiers'> | undefined, picked: string | undefined): string | null {
  return picked && offersServiceTier(model, picked) ? picked : null
}

export function pickedTier(value: string, onProvider: boolean): string | undefined {
  return value === 'inherit' || (!onProvider && value === 'default') ? undefined : value
}

// Another model drops an effort or a speed it does not take, as on the new conversation page.
export function handoffModelChoice(next: Pick<ChatModel, 'id' | 'efforts' | 'serviceTiers'>, pending: Pick<PendingHandoff, 'effort'>, tier: string | null): { model: string; effort?: string; serviceTier?: string } {
  return {
    model: next.id,
    ...(pending.effort && next.efforts.includes(pending.effort) ? { effort: pending.effort } : {}),
    ...(tier && offersServiceTier(next, tier) ? { serviceTier: tier } : {})
  }
}

// The route of the agent picked to take over, read from its catalog on the provider or account it
// would run on. supported: what the core takes with a handoff.
function useHandoffRoute(conversation: Conversation, picked: PendingHandoff | null, supported: { models: boolean; provider: boolean; route: boolean }) {
  const { id } = conversation
  const providers = useCore((s) => s.modelProviders)
  const agentDefaultModels = useCore((s) => s.chatSettings?.agentDefaultModels)
  const tiersSupported = useCore((s) => s.rpc?.features.includes('chat-service-tier') ?? false)
  const accountsOn = useCore((s) => s.rpc?.features.includes('conversation-accounts') ?? false)
  const accounts = useCore((s) => s.accounts)
  // An agent the conversation's provider serves goes on on it, unless the user picks another;
  // another, on its own account.
  const targetProvider = handoffProvider(providers, conversation.modelProvider, picked)
  const providerId = picked?.modelProvider !== undefined ? picked.modelProvider : targetProvider?.id ?? null
  const agent = picked?.agent ?? null
  const accountChoice = agent && supported.route && accountsOn && accounts && accountsSupported(agent) && !providerId
    ? accountPickerOptions(accounts, agent, picked?.account ?? null) : null
  const { catalog, refreshing, refreshFailed, refresh } = useAgentCatalogState(agent, supported.models, targetProvider, providerId, picked?.account)
  const agentDefault = agentDefaultModelChoice(agent, providerId, agentDefaultModels, catalog)
  const resolved = resolveModel(catalog, resolveEffectiveModelChoice(picked ?? {}, agentDefault))
  const { modelId } = resolveModel(catalog, picked ?? {})
  const onProvider = Boolean(targetProvider)
  const tier = handoffTier(resolved.model, picked?.serviceTier)
  const takesTiers = Boolean(agent && supported.route && tiersSupported && agentDescriptor(agent).capabilities.serviceTiers)
  if (!picked) return null
  const listed = catalog?.models ?? []
  const shown = resolved.model?.id ?? agentDefault?.model ?? null
  const unlisted = catalog !== undefined && shown && !listed.some((each) => each.id === shown) ? shown : null
  const served = supported.provider ? servingProviders(providers, picked.agent) : []
  const takesProviders = supported.provider && agentDescriptor(picked.agent).capabilities.modelProviders.length > 0 && (served.length > 0 || providerId !== null)
  const keep = { ...(picked.model ? { model: picked.model } : {}), ...(picked.effort ? { effort: picked.effort } : {}) }
  const route: HandoffRoute = {
    providers: takesProviders || accountChoice ? providerOptions(picked.agent, served, providerId) : [],
    provider: providerId ?? '',
    onProvider: (value) => chooseHandoffProvider(id, value || null),
    accounts: accountChoice?.options ?? [],
    account: accountChoice?.picked ?? '',
    onAccount: (value) => chooseHandoffAccount(id, value || null),
    onManage: takesProviders ? () => setSettingsOpen(true, 'model-providers') : undefined,
    placeholder: supported.models && catalog === undefined ? t('AgentModelPicker.loadingModels') : t('AgentModelPicker.agentDefaultModel'),
    models: [
      ...(unlisted ? [{ value: unlisted, label: unlisted, description: t('AgentModelPicker.unlisted'), efforts: resolved.effort ? [effortOption(resolved.effort)] : [] }] : []),
      ...listed.map((each) => {
        const tiers = serviceTierOptions(takesTiers, picked.agent, onProvider, each)
        return { value: each.id, label: each.label, description: each.description, suffix: modelMeta(each), efforts: each.efforts.map(effortOption), ...(tiers ? { tiers } : {}) }
      })
    ],
    model: modelId ?? null,
    resolvedModel: shown,
    effort: resolved.effort ?? null,
    tier: tier ?? (onProvider ? 'inherit' : null),
    onModel: (value) => {
      const next = listed.find((each) => each.id === value)
      if (next) chooseHandoffModel(id, handoffModelChoice(next, picked, tier))
    },
    onEffort: (value) => chooseHandoffModel(id, { ...keep, effort: value, ...(tier ? { serviceTier: tier } : {}) }),
    onTier: (value) => {
      const serviceTier = pickedTier(value, onProvider)
      chooseHandoffModel(id, { ...keep, ...(serviceTier ? { serviceTier } : {}) })
    },
    onRefresh: refresh,
    refreshing,
    refreshFailed
  }
  // What the menu shows is what the agent starts in: nothing picked goes back to the default.
  const options = {
    ...(supported.models ? { model: modelId ?? null, effort: picked.effort ? resolved.effort ?? null : null } : {}),
    // One the conversation's provider does not serve is left to core, which keeps that provider
    // for the agents it does serve.
    ...(supported.provider && (picked.modelProvider !== undefined || targetProvider) ? { modelProvider: providerId } : {}),
    ...(takesTiers ? { serviceTier: tier } : {}),
    ...(accountChoice ? { account: accountChoice.picked } : {})
  }
  return { model: resolved.model, onProvider, route, options }
}

// The composer's switch of agent: picking another agent readies a handoff, which the next send
// carries out; picking the agent at work again calls it off.
export function useComposerHandoff(conversation: Conversation, images: readonly ChatImage[] = []): ComposerHandoff {
  const { id } = conversation
  const task = useCore((s) => (conversation.taskId ? s.tasks[conversation.taskId] : undefined))
  const tasks = useCore((s) => s.tasks)
  const taskSupported = useTaskHandoffSupported()
  const modelsSupported = useCore((s) => s.rpc?.features.includes('handoff-model') ?? false)
  const modesSupported = useCore((s) => s.rpc?.features.includes('handoff-mode') ?? false)
  const imagesSupported = useCore((s) => s.rpc?.features.includes('handoff-images') ?? false)
  const providerSupported = useCore((s) => s.rpc?.features.includes('handoff-provider') ?? false)
  const routeSupported = useCore((s) => s.rpc?.features.includes('handoff-route') ?? false)
  const installed = useInstalledAgents()
  const pending = useHandoffs((s) => s[id])
  const providers = useCore((s) => s.modelProviders)
  const usage = useCore((s) => s.usage)
  const now = useNow(60_000)
  const from = task?.agent ?? conversation.agent
  // Saved agents, group chat and team members keep the agent they were configured with.
  const locked = Boolean(conversation.profile || conversation.discussionId || conversation.helperOf || conversation.squadRunId || conversation.parentConversationId)
  const targets = (!task || taskSupported) && !locked ? installed.filter((agent) => agent !== from) : []
  const picked = pending && targets.includes(pending.agent) ? pending : null
  const handing = useHandoffRoute(conversation, picked, { models: modelsSupported, provider: providerSupported, route: routeSupported })
  const turn = conversation.sessionId ? (conversation.chat?.turn ?? null) : null
  const dependencies = task ? task.dependsOn.map((other) => tasks[other]).filter((dependency) => dependency !== undefined) : []
  const found = task ? checkTaskHandoff(task, dependencies, turn) : null
  const blocker = found ? reasonText(found, found) : images.length > 0 && !imagesSupported ? t('ChatHandoff.thisCoreCannotHandOffImagesYet') : null
  const stopsRunning = !task && conversation.sessionId !== null && turn !== 'idle'
  const targetBackend = useAgentBackend(picked?.agent ?? null, Boolean(handing?.onProvider))
  // A task still planned goes on planning, whoever takes it.
  const modes = picked && modesSupported && task?.status !== 'pending' ? startModes(picked.agent, handing?.model, targetBackend, Boolean(handing?.onProvider)) : []
  const mode = picked && modes.length > 0 ? handoffMode(picked.agent, modes, picked.permissionMode, conversation.chatOptions?.permissionMode) : null
  const target = picked && handing && {
    agent: picked.agent,
    model: handing.model,
    modes,
    mode,
    options: { ...(mode ? { permissionMode: mode } : {}), ...handing.options },
    route: handing.route
  }
  // On a provider, where each agent would run once it takes over; on its own account, how much of
  // its quota is left.
  const chosen = conversation.modelProvider ?? null
  const name = providers.find((provider) => provider.id === chosen)?.name ?? null
  const runsOn = (agent: AgentKind) => (chosen && name ? (providerFor(providers, chosen, agent) ? t('ChatHandoff.keepsProvider', { value1: name }) : t('ChatHandoff.ownAccountInstead', { value1: name })) : null)
  const agents = targets.length === 0 ? [] : [from, ...targets].map((agent) => ({
    value: agent,
    label: agentLabel(agent),
    icon: <AgentIcon agent={agent} />,
    description: agent === from ? null : runsOn(agent),
    level: providerFor(providers, chosen, agent) ? undefined : quotaLevel(quotaVerdict(usage?.[agent], now))
  }))
  const send = async (note: string, references?: ChatReference[]) => {
    if (!target || blocker) return false
    if (stopsRunning && !await askConfirm({ message: t('ChatHandoff.stopTheCurrentAndHandOffTo', { value1: agentLabel(from), value2: agentLabel(target.agent) }), confirm: t('ConfirmDialog.stopAndHandOff') })) return false
    if (!target.options.modelProvider && !handing?.onProvider && !await confirmQuota(target.agent, modelText(target.model), target.options.account)) return false
    const attachments = images.length ? { images: images.map((image) => image.id) } : {}
    const result = task
      ? await perform((rpc) => rpc.call('tasks.handoff', { id: task.id, agent: target.agent, note, ...attachments, ...(rpc.features.includes('chat-references') ? { references } : {}), ...startOptions(), ...target.options }))
      : await perform((rpc) => rpc.call('conversations.handoff', { id, agent: target.agent, note, ...attachments, ...(rpc.features.includes('chat-references') ? { references } : {}), stopRunning: stopsRunning, ...startOptions(), ...target.options }))
    if (result) cancelHandoff(id)
    return result !== null
  }
  return { from, targets, agents, target, blocker, stopsRunning, send }
}
