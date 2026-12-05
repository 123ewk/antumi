import { describe, expect, it } from 'vitest'
import type { AgentProfileFields } from '@antumi/protocol'
import { allowingEverything, channelBlocker, everythingAllowed, newlyAllowed, openChannelRun, opensConnection, withMemory, withMode, withNothingAllowed, withUnattendedDelegation } from './agent-permission-fields'

const developer: Pick<AgentProfileFields, 'capability' | 'delegationMode' | 'permissions'> = { capability: 'develop' }
// What a core offers that reads the mode and the memory alone.
const basic = { unattendedDelegation: false }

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
    // What the agent had of chat platforms before each connection chose goes back as it came.
    expect(withMemory({ ...developer, permissions: { mode: 'auto', channels: 'open' } }, false).permissions).toEqual({ mode: 'auto', channels: 'open' })
  })

  it('opens everything it offers, the mode of an agent that only reads too, and takes it all back', () => {
    const open = allowingEverything(developer, basic)
    expect(open).toEqual({ capability: 'develop', delegationMode: 'bypass', permissions: { mode: 'bypass', memory: 'direct' } })
    expect(everythingAllowed(open, basic)).toBe(true)
    expect(everythingAllowed(withMemory(open, false), basic)).toBe(false)
    expect(allowingEverything({ capability: 'readOnly' }, basic)).toEqual({ capability: 'readOnly', delegationMode: 'bypass', permissions: { mode: 'bypass', memory: 'direct' } })
    expect(withNothingAllowed(open)).toEqual({ capability: 'develop', delegationMode: null, permissions: null })
  })

  it('offers delegating with nobody watching once core reads it, and then counts it toward everything', () => {
    const wider = { unattendedDelegation: true }
    const open = allowingEverything(developer, wider)
    expect(open.permissions).toEqual({ mode: 'bypass', memory: 'direct', unattendedDelegation: true })
    expect(everythingAllowed(open, wider)).toBe(true)
    // Opened before core read it, an agent is no longer allowed everything: the user opens the rest.
    expect(everythingAllowed(allowingEverything(developer, basic), wider)).toBe(false)
    expect(withUnattendedDelegation(open, false).permissions).toEqual({ mode: 'bypass', memory: 'direct' })
    expect(withUnattendedDelegation(developer, true).permissions).toEqual({ unattendedDelegation: true })
  })

  it('leaves chat platforms out of everything: an agent allowed everything with them open or locked still is', () => {
    const all = { unattendedDelegation: true }
    const open = allowingEverything(developer, all)
    expect(open.permissions).toEqual({ mode: 'bypass', memory: 'direct', unattendedDelegation: true })
    expect(everythingAllowed({ ...open, permissions: { ...open.permissions, channels: 'open' } }, all)).toBe(true)
    expect(everythingAllowed({ ...open, permissions: { ...open.permissions, channels: 'locked' } }, all)).toBe(true)
  })

  it('says what a save opens that was closed as last saved', () => {
    const open = allowingEverything(developer, basic)
    expect(newlyAllowed(null, open)).toEqual({ everything: true, memory: true })
    expect(newlyAllowed(developer, open)).toEqual({ everything: true, memory: true })
    expect(newlyAllowed(open, open)).toEqual({ everything: false, memory: false })
    expect(newlyAllowed(withMemory(developer, true), open)).toEqual({ everything: true, memory: false })
    expect(newlyAllowed(open, withMode(open, 'auto'))).toEqual({ everything: false, memory: false })
    // Set for delegation before there were permissions, it was allowed everything already.
    expect(newlyAllowed({ ...developer, delegationMode: 'bypass' }, withMode(developer, 'bypass'))).toEqual({ everything: false, memory: false })
  })

  it.each([
    ['a new connection, open', null, true, true],
    ['a new connection, locked', null, false, false],
    ['a locked one, opened', { open: false }, true, true],
    ['one saved without the choice, opened', {}, true, true],
    ['an open one, saved open', { open: true }, true, false],
    ['an open one, locked', { open: true }, false, false]
  ] as const)('says aloud saving %s: %s', (_name, saved, open, said) => {
    expect(opensConnection(saved, open)).toBe(said)
  })

  it.each([
    ['with no connection, on an agent kind that can be locked down', 'claude', [], null],
    ['with no connection, on one that can only be opened', 'opencode', [], null],
    ['with no connection, on one that can be neither', 'cursor', [], 'agent-no-lockdown'],
    ['locked down, on one that cannot be', 'opencode', [false], 'agent-no-lockdown'],
    ['open, on one that runs with nobody watching', 'opencode', [true], null],
    ['open and locked, on one that can be both', 'claude', [true, false], null],
    ['open, on one that cannot run with nobody watching', 'cursor', [true], 'agent-unattended-unsupported'],
    ['open and only reading, on one with no read-only mode', 'hermes', [true], null],
    ['as a core that cannot open one', 'opencode', null, 'agent-no-lockdown']
  ] as const)('says what keeps an agent %s from chat platforms', (_name, agent, opens, blocker) => {
    expect(channelBlocker({ agent, capability: agent === 'hermes' ? 'readOnly' : 'develop' }, opens)).toBe(blocker)
  })

  it.each([
    ['held to no mode runs everything allowed', 'claude', 'develop', null, { kind: 'allowed', modeSet: false }],
    ['allowed everything runs so', 'claude', 'develop', { mode: 'bypass' as const }, { kind: 'allowed', modeSet: true }],
    ['held to a mode that asks waits in it', 'claude', 'develop', { mode: 'acceptEdits' as const }, { kind: 'waits', mode: 'acceptEdits' }],
    ['held to a mode its agent lacks waits in the next one down', 'codex', 'develop', { mode: 'auto' as const }, { kind: 'waits', mode: 'acceptEdits' }],
    ['that only reads runs allowed everything, told to read', 'hermes', 'readOnly', null, { kind: 'reads' }],
    ['that only reads, held to a mode that asks, waits in it', 'claude', 'readOnly', { mode: 'acceptEdits' as const }, { kind: 'waits', mode: 'acceptEdits' }]
  ] as const)('says an agent %s on a connection the user opened', (_name, agent, capability, permissions, run) => {
    expect(openChannelRun({ agent, capability, permissions })).toEqual(run)
  })
})
