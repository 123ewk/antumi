import { describe, expect, it } from 'vitest'
import { coordinatesNow, coordinatorFence, newlyCoordinating } from './agent-coordinator-fields'

const developer = { capability: 'develop', coordinator: true } as const

describe('an agent set to only coordinate in the editor', () => {
  it('coordinates where it develops and answers more than chat platforms', () => {
    expect(coordinatesNow(developer)).toBe(true)
    expect(coordinatesNow({ ...developer, capability: 'readOnly' })).toBe(false)
    expect(coordinatesNow({ coordinator: true })).toBe(false)
    expect(coordinatesNow({ ...developer, audience: 'channels' })).toBe(false)
    expect(coordinatesNow({ capability: 'develop' })).toBe(false)
  })

  it('is asked about when a save makes it coordinate, and not when it goes back', () => {
    expect(newlyCoordinating(null, developer)).toBe(true)
    expect(newlyCoordinating({ capability: 'develop' }, developer)).toBe(true)
    expect(newlyCoordinating(developer, developer)).toBe(false)
    expect(newlyCoordinating(developer, { ...developer, coordinator: false })).toBe(false)
    // An agent that only reads is no coordinator, whatever the field says.
    expect(newlyCoordinating(null, { ...developer, capability: 'readOnly' })).toBe(false)
  })

  it('says whose own rules keep it out of the projects, and where its instructions alone do', () => {
    expect(coordinatorFence('claude')).toBe('tools')
    expect(coordinatorFence('opencode')).toBe('tools')
    expect(coordinatorFence('codex')).toBe('instructions')
    expect(coordinatorFence('gemini')).toBe('instructions')
  })
})
