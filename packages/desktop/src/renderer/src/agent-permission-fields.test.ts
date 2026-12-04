import { describe, expect, it } from 'vitest'
import type { AgentProfileFields } from '@antumi/protocol'
import { allowingEverything, channelBlocker, everythingAllowed, newlyAllowed, openChannelRun, withChannels, withMemory, withMode, withNothingAllowed, withUnattendedDelegation } from './agent-permission-fields'

const developer: Pick<AgentProfileFields, 'capability' | 'delegationMode' | 'permissions'> = { capability: 'develop' }
// What a core offers that reads the mode and the memory alone.
const basic = { unattendedDelegation: false, channels: false }

describe('agent permission fields', () => {
  it('names the mode in both fields, and none in either', () => {
    expect(withMode(developer, 'acceptEdits')).toEqual({ capability: 'develop', delegationMode: 'acceptEdits', permissions: { mode: 'acceptEdits' } })
    expect(withMode({ ...developer, delegationMode: 'bypass', permissions: { mode: 'bypass', memory: 'direct' } }, null))
      .toEqual({ capability: 'develop', delegationMode: null, permissions: { memory: 'direct' } })
    // An agent with nothing opened carries null, so core knows the writer knows permissions.
    expect(withMode({ ...developer, delegationMode: 'ask' }, null)).toEqual({ capability: 'develop', delegationMode: null, permissions: null })
  })

  it('keeps only what is open', () => {
    expect(withMemory(developer, true).permissions).toEqual({ memory: 'direct' })
    expect(withMemory({ ...developer, permissions: { memory: 'direct', channels: 'locked', unattendedDelegation: false } }, false).permissions).toBeNull()
    expect(withMemory({ ...developer, permissions: { mode: 'auto', channels: 'open' } }, false).permissions).toEqual({ mode: 'auto', channels: 'open' })
  })

  it('opens everything it offers, less the mode for an agent that only reads, and takes it all back', () => {
    const open = allowingEverything(developer, basic)
    expect(open).toEqual({ capability: 'develop', delegationMode: 'bypass', permissions: { mode: 'bypass', memory: 'direct' } })
    expect(everythingAllowed(open, basic)).toBe(true)
    expect(everythingAllowed(withMemory(open, false), basic)).toBe(false)
    expect(allowingEverything({ capability: 'readOnly' }, basic)).toEqual({ capability: 'readOnly', permissions: { memory: 'direct' } })
    expect(withNothingAllowed(open)).toEqual({ capability: 'develop', delegationMode: null, permissions: null })
  })

  it('offers delegating with nobody watching once core reads it, and then counts it toward everything', () => {
    const wider = { unattendedDelegation: true, channels: false }
    const open = allowingEverything(developer, wider)
    expect(open.permissions).toEqual({ mode: 'bypass', memory: 'direct', unattendedDelegation: true })
    expect(everythingAllowed(open, wider)).toBe(true)
    // Opened before core read it, an agent is no longer allowed everything: the user opens the rest.
    expect(everythingAllowed(allowingEverything(developer, basic), wider)).toBe(false)
    expect(withUnattendedDelegation(open, false).permissions).toEqual({ mode: 'bypass', memory: 'direct' })
    expect(withUnattendedDelegation(developer, true).permissions).toEqual({ unattendedDelegation: true })
  })

  it('says what a save opens that was closed as last saved', () => {
    const open = allowingEverything(developer, basic)
    expect(newlyAllowed(null, open)).toEqual({ everything: true, memory: true, channels: false })
    expect(newlyAllowed(developer, open)).toEqual({ everything: true, memory: true, channels: false })
    expect(newlyAllowed(open, open)).toEqual({ everything: false, memory: false, channels: false })
    expect(newlyAllowed(withMemory(developer, true), open)).toEqual({ everything: true, memory: false, channels: false })
    expect(newlyAllowed(open, withMode(open, 'auto'))).toEqual({ everything: false, memory: false, channels: false })
    // Set for delegation before there were permissions, it was allowed everything already.
    expect(newlyAllowed({ ...developer, delegationMode: 'bypass' }, withMode(developer, 'bypass'))).toEqual({ everything: false, memory: false, channels: false })
    expect(newlyAllowed(open, withChannels(open, true)).channels).toBe(true)
    expect(newlyAllowed(withChannels(developer, true), withChannels(open, true)).channels).toBe(false)
  })

  it('offers opening chat platforms once core reads it, counts it toward everything, and never opens it by itself', () => {
    const all = { unattendedDelegation: true, channels: true }
    const open = allowingEverything(developer, all)
    expect(open.permissions).toEqual({ mode: 'bypass', memory: 'direct', unattendedDelegation: true, channels: 'open' })
    expect(everythingAllowed(open, all)).toBe(true)
    // Allowed everything before core read it: not everything now, and still locked down.
    const before = allowingEverything(developer, { unattendedDelegation: true, channels: false })
    expect(before.permissions?.channels).toBeUndefined()
    expect(everythingAllowed(before, all)).toBe(false)
    expect(withChannels(open, false).permissions).toEqual({ mode: 'bypass', memory: 'direct', unattendedDelegation: true })
    expect(withChannels(developer, true).permissions).toEqual({ channels: 'open' })
    expect(withNothingAllowed(open).permissions).toBeNull()
  })

  it.each([
    ['locked down, on an agent kind that can be', 'claude', null, true, null],
    ['locked down, on one that cannot', 'cursor', null, true, 'agent-no-lockdown'],
    ['open, on one that runs with nobody watching', 'opencode', { channels: 'open' as const }, true, null],
    ['open, on one that cannot run with nobody watching', 'cursor', { channels: 'open' as const }, true, 'agent-unattended-unsupported'],
    ['open and only reading, on one that cannot only read', 'hermes', { channels: 'open' as const }, true, 'agent-read-only-unsupported'],
    ['open, as a core that does not read it', 'opencode', { channels: 'open' as const }, false, 'agent-no-lockdown']
  ] as const)('says what keeps an agent %s from chat platforms', (_name, agent, permissions, offered, blocker) => {
    expect(channelBlocker({ agent, capability: agent === 'hermes' ? 'readOnly' : 'develop', permissions }, { channels: offered })).toBe(blocker)
  })

  it.each([
    ['held to no mode runs everything allowed', 'claude', 'develop', { channels: 'open' as const }, { kind: 'allowed', modeSet: false }],
    ['allowed everything runs so', 'claude', 'develop', { channels: 'open' as const, mode: 'bypass' as const }, { kind: 'allowed', modeSet: true }],
    ['held to a mode that asks waits in it', 'claude', 'develop', { channels: 'open' as const, mode: 'acceptEdits' as const }, { kind: 'waits', mode: 'acceptEdits' }],
    ['held to a mode its agent lacks waits in the next one down', 'codex', 'develop', { channels: 'open' as const, mode: 'auto' as const }, { kind: 'waits', mode: 'acceptEdits' }],
    ['that only reads only reads, whatever its mode', 'claude', 'readOnly', { channels: 'open' as const, mode: 'bypass' as const }, { kind: 'reads' }]
  ] as const)('says an open agent %s on a chat platform', (_name, agent, capability, permissions, run) => {
    expect(openChannelRun({ agent, capability, permissions })).toEqual(run)
  })
})
