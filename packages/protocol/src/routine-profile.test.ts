import { describe, expect, it } from 'vitest'
import { ALLOW_EVERYTHING } from './agent-permissions'
import { checkRoutineProfile, routineProfileRun, routineReads } from './routine-profile'

const developer = { agent: 'claude', capability: 'develop', archivedAt: null, audience: 'user' } as const
const run = { into: 'new' } as const

describe('checkRoutineProfile', () => {
  it('lets a routine run an agent that is there, the user\'s to call, on an agent that works unattended', () => {
    expect(checkRoutineProfile(developer, run)).toBeNull()
    expect(checkRoutineProfile({ ...developer, capability: 'readOnly' }, run)).toBeNull()
    expect(checkRoutineProfile({ ...developer, audience: 'both' }, run)).toBeNull()
    expect(checkRoutineProfile(null, run)).toBe('profile-not-found')
    expect(checkRoutineProfile({ ...developer, archivedAt: 1 }, run)).toBe('profile-archived')
    expect(checkRoutineProfile({ ...developer, audience: 'channels' }, run)).toBe('profile-for-channels')
    expect(checkRoutineProfile({ ...developer, agent: 'cursor' }, run)).toBe('agent-unattended-unsupported')
  })

  it('refuses a run that only reads on an agent that cannot be held to reading', () => {
    expect(checkRoutineProfile({ ...developer, agent: 'hermes' }, run)).toBeNull()
    expect(checkRoutineProfile({ ...developer, agent: 'hermes' }, { ...run, readOnly: true })).toBe('agent-read-only-unsupported')
    expect(checkRoutineProfile(developer, { ...run, readOnly: true })).toBeNull()
  })

  it('sends a run into the agent\'s home conversation only where core has one', () => {
    expect(checkRoutineProfile(developer, { into: 'home' })).toBe('routine-home-unsupported')
    expect(checkRoutineProfile(developer, { into: 'home' }, true)).toBeNull()
    expect(checkRoutineProfile({ ...developer, capability: 'readOnly' }, { into: 'home' }, true)).toBeNull()
  })

  it('holds no run of a developing agent to reading in its home, which goes on developing', () => {
    expect(checkRoutineProfile(developer, { into: 'home', readOnly: true }, true)).toBe('routine-home-read-only')
    expect(checkRoutineProfile({ ...developer, capability: 'readOnly' }, { into: 'home', readOnly: true }, true)).toBeNull()
  })
})

describe('routineProfileRun', () => {
  it('only reads for an agent that only reads, or a run held to it', () => {
    expect(routineReads({ capability: 'readOnly' }, {})).toBe(true)
    expect(routineReads({ capability: 'develop' }, { readOnly: true })).toBe(true)
    expect(routineReads({ capability: 'develop' }, {})).toBe(false)
    expect(routineProfileRun({ capability: 'readOnly', permissions: ALLOW_EVERYTHING }, {})).toEqual({ kind: 'reads' })
    expect(routineProfileRun({ capability: 'develop', permissions: ALLOW_EVERYTHING }, { readOnly: true })).toEqual({ kind: 'reads' })
  })

  it('allows everything for an agent held to no mode, or to that one, as a run of a bare agent is', () => {
    expect(routineProfileRun({ capability: 'develop' }, {})).toEqual({ kind: 'allowed', mode: 'bypass' })
    expect(routineProfileRun({ capability: 'develop', permissions: { mode: 'bypass' } }, {})).toEqual({ kind: 'allowed', mode: 'bypass' })
  })

  it('waits for the user in the mode they hold the agent to, when it is one that asks', () => {
    for (const mode of ['ask', 'acceptEdits', 'auto'] as const) expect(routineProfileRun({ capability: 'develop', permissions: { mode } }, {})).toEqual({ kind: 'waits', mode })
    expect(routineProfileRun({ capability: 'develop', delegationMode: 'ask' }, {})).toEqual({ kind: 'waits', mode: 'ask' })
  })
})
