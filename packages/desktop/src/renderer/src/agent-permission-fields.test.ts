import { describe, expect, it } from 'vitest'
import type { AgentProfileFields } from '@antumi/protocol'
import { allowingEverything, everythingAllowed, newlyAllowed, withMemory, withMode, withNothingAllowed, withUnattendedDelegation } from './agent-permission-fields'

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
    const wider = { unattendedDelegation: true }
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
    expect(newlyAllowed(null, open)).toEqual({ everything: true, memory: true })
    expect(newlyAllowed(developer, open)).toEqual({ everything: true, memory: true })
    expect(newlyAllowed(open, open)).toEqual({ everything: false, memory: false })
    expect(newlyAllowed(withMemory(developer, true), open)).toEqual({ everything: true, memory: false })
    expect(newlyAllowed(open, withMode(open, 'auto'))).toEqual({ everything: false, memory: false })
    // Set for delegation before there were permissions, it was allowed everything already.
    expect(newlyAllowed({ ...developer, delegationMode: 'bypass' }, withMode(developer, 'bypass'))).toEqual({ everything: false, memory: false })
  })
})
