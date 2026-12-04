import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { AgentProfile, AutoInvestigationConfig, agentDescriptor } from '@antumi/protocol'
import { hubAgent, sourceHubLaunch, type HubProfiles } from './source-hub'

const bare = AutoInvestigationConfig.parse({ enabled: true, agent: 'codex', model: 'gpt', effort: 'high', modelProvider: 'kimi', note: 'look' })
const saved = (fields: Partial<AgentProfile> = {}): AgentProfile => AgentProfile.parse({
  id: randomUUID(), name: 'Triage', agent: 'claude', model: 'opus', effort: 'max', modelProvider: null, capability: 'develop', archivedAt: null, createdAt: 1, updatedAt: 1, ...fields
})
// The mode an agent holds to, as Claude has it, and the next down where an agent lacks it.
const profilesOf = (...agents: AgentProfile[]): HubProfiles => ({
  saved: (id) => agents.find((each) => each.id === id) ?? null,
  heldMode: async (profile) => profile.permissions?.mode === 'bypass' && profile.agent === 'hermes' ? 'auto' : profile.permissions?.mode ?? null
})

describe('sourceHubLaunch', () => {
  it('starts a bare hub as its settings say, as before', async () => {
    expect(await sourceHubLaunch(bare, profilesOf())).toEqual({ agent: 'codex', permissionMode: 'readOnly', allowBypass: false, readOnly: false, model: 'gpt', effort: 'high', modelProvider: 'kimi' })
    expect(await sourceHubLaunch({ ...bare, permissionMode: 'bypass' }, null)).toMatchObject({ permissionMode: 'bypass', allowBypass: true })
  })

  it.each([
    ['only reads for an agent held to no mode', {}, undefined, { permissionMode: agentDescriptor('claude').discussionMode, allowBypass: false, readOnly: false }],
    ['works in the mode the agent is held to', { permissions: { mode: 'acceptEdits' } }, undefined, { permissionMode: 'acceptEdits', allowBypass: false, readOnly: false }],
    ['brings allowing everything for an agent allowed it', { permissions: { mode: 'bypass' } }, undefined, { permissionMode: 'bypass', allowBypass: true, readOnly: false }],
    ['brings it on an agent with no such mode too', { agent: 'hermes', permissions: { mode: 'bypass' } }, undefined, { agent: 'hermes', permissionMode: 'auto', allowBypass: true }],
    ['goes by the mode picked for the source', { permissions: { mode: 'bypass' } }, 'ask', { permissionMode: 'ask', allowBypass: false }],
    ['only reads for an agent that only reads', { capability: 'readOnly', permissions: { mode: 'bypass' } }, 'bypass', { permissionMode: agentDescriptor('claude').readOnlyMode, allowBypass: false, readOnly: true }]
  ] as const)('%s', async (_, fields, permissionMode, expected) => {
    const hub = saved(fields)
    const launch = await sourceHubLaunch({ ...bare, profileId: hub.id, ...(permissionMode ? { permissionMode } : {}) }, profilesOf(hub))
    expect(launch).toMatchObject({ agent: hub.agent, model: 'opus', effort: 'max', profile: hub, ...expected })
    expect(launch.modelProvider).toBeUndefined()
  })

  it('refuses an agent gone or unfit, saying why, rather than starting the bare agent', async () => {
    const archived = saved({ archivedAt: 1 })
    await expect(sourceHubLaunch({ ...bare, profileId: archived.id }, profilesOf(archived))).rejects.toMatchObject({ reason: 'profile-archived', message: expect.stringContaining('已归档') })
    await expect(sourceHubLaunch({ ...bare, profileId: randomUUID() }, profilesOf())).rejects.toMatchObject({ reason: 'profile-not-found' })
    await expect(sourceHubLaunch({ ...bare, profileId: randomUUID() }, null)).rejects.toMatchObject({ reason: 'profile-not-found' })
    const channels = saved({ audience: 'channels' })
    await expect(sourceHubLaunch({ ...bare, profileId: channels.id }, profilesOf(channels))).rejects.toMatchObject({ reason: 'profile-for-channels' })
  })
})

describe('hubAgent', () => {
  it('is the saved agent\'s agent as it is now, or the bare one', () => {
    const hub = saved({ agent: 'gemini' })
    expect(hubAgent({ agent: 'claude', profileId: hub.id }, profilesOf(hub))).toBe('gemini')
    expect(hubAgent({ agent: 'claude', profileId: randomUUID() }, profilesOf(hub))).toBeNull()
    expect(hubAgent({ agent: 'claude' }, null)).toBe('claude')
  })
})
