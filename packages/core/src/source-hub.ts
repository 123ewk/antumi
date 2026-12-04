import { agentDescriptor, checkHubProfile, sourceHubRun, type AgentKind, type AgentProfile, type AutoInvestigationConfig, type ChatPermissionMode, type SourceHubBlocker } from '@antumi/protocol'
import { Rejection } from './rejection'

export type HubProfiles = { saved(id: string): AgentProfile | null; heldMode(profile: AgentProfile): Promise<ChatPermissionMode | null> }

export const HUB_UNFIT: Record<SourceHubBlocker, string> = {
  'profile-not-found': '中枢智能体已经不存在，请在来源设置里重新选择',
  'profile-archived': '中枢智能体已归档，请在来源设置里重新选择',
  'profile-for-channels': '中枢智能体只在聊天平台上回答，不能做事项自动化',
  'agent-unattended-unsupported': '中枢智能体所用的外部智能体不支持无人值守运行',
  'agent-read-only-unsupported': '中枢智能体是只读的，它所用的外部智能体不支持只读模式'
}

// The saved agent the hub runs as, as it is now; null for a bare hub. One named and gone, or no
// longer fit, stops the run saying why, rather than leaving it to the bare agent.
export function hubProfile(config: Pick<AutoInvestigationConfig, 'profileId'>, profiles: Pick<HubProfiles, 'saved'> | null): AgentProfile | null {
  if (!config.profileId) return null
  const profile = profiles?.saved(config.profileId) ?? null
  const blocker = checkHubProfile(profile)
  if (!profile || blocker) throw new Rejection(blocker ?? 'profile-not-found', HUB_UNFIT[blocker ?? 'profile-not-found'])
  return profile
}

// The agent a hub runs on now, for whether it is ready and has room; null where it cannot be told.
export function hubAgent(config: Pick<AutoInvestigationConfig, 'agent' | 'profileId'>, profiles: Pick<HubProfiles, 'saved'> | null): AgentKind | null {
  return config.profileId ? profiles?.saved(config.profileId)?.agent ?? null : config.agent
}

export type HubLaunch = {
  agent: AgentKind; permissionMode: ChatPermissionMode; allowBypass: boolean; readOnly: boolean
  model?: string; effort?: string; modelProvider?: string; profile?: AgentProfile
}

// How the hub starts: as the saved agent is now, on its agent, model and provider, in the mode
// sourceHubRun gives; a bare hub as its settings say.
export async function sourceHubLaunch(config: AutoInvestigationConfig, profiles: HubProfiles | null): Promise<HubLaunch> {
  const profile = hubProfile(config, profiles)
  if (!profile) {
    if (!config.agent) throw new Rejection('invalid-configuration', '请选择中枢 Agent')
    const permissionMode = config.permissionMode ?? agentDescriptor(config.agent).discussionMode
    return { agent: config.agent, permissionMode, allowBypass: permissionMode === 'bypass', readOnly: false, model: config.model, effort: config.effort, modelProvider: config.modelProvider }
  }
  const { agent } = profile
  const run = sourceHubRun(profile, config.permissionMode)
  const permissionMode = run.kind === 'reads' ? agentDescriptor(agent).readOnlyMode
    : run.kind === 'picked' ? run.mode
    : run.kind === 'held' ? await profiles?.heldMode(profile) ?? run.mode
    : agentDescriptor(agent).discussionMode
  // Allowing everything is the user's word on the agent, whichever mode its agent has for it.
  const allowBypass = permissionMode === 'bypass' || (run.kind === 'held' && run.mode === 'bypass')
  return {
    agent, permissionMode, allowBypass, readOnly: run.kind === 'reads',
    model: profile.model ?? undefined, effort: profile.effort ?? undefined, modelProvider: profile.modelProvider ?? undefined, profile
  }
}
