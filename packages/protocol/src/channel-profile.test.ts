import { describe, expect, it } from 'vitest'
import { ALLOW_EVERYTHING } from './agent-permissions'
import { checkChannelProfile } from './channel-profile'

const open = { channels: 'open' } as const

describe('checkChannelProfile', () => {
  it.each([
    // Kept locked down: only an agent kind that can be.
    ['claude', 'readOnly', null, null],
    ['codex', 'develop', null, null],
    ['pi', 'readOnly', { channels: 'locked' }, null],
    ['cursor', 'readOnly', null, 'agent-no-lockdown'],
    ['opencode', 'develop', { mode: 'bypass' }, 'agent-no-lockdown'],
    // Opened: any kind that works with nobody watching, held to reading where it only reads.
    ['opencode', 'develop', open, null],
    ['hermes', 'develop', ALLOW_EVERYTHING, null],
    ['claude', 'readOnly', open, null],
    ['cursor', 'develop', open, 'agent-unattended-unsupported'],
    ['mcode', 'develop', ALLOW_EVERYTHING, 'agent-unattended-unsupported'],
    ['hermes', 'readOnly', open, 'agent-read-only-unsupported']
  ] as const)('%s, %s, %o: %s', (agent, capability, permissions, blocker) => {
    expect(checkChannelProfile({ agent, capability, permissions })).toBe(blocker)
  })
})
