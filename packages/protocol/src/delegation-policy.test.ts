import { describe, expect, it } from 'vitest'
import { ALLOW_EVERYTHING } from './agent-permissions'
import type { AgentPermissions } from './agent-profile'
import type { Conversation } from './conversation'
import { canDelegate } from './delegation-policy'

describe('canDelegate', () => {
  const conversation = (fields: Partial<Conversation>): Conversation => ({
    id: '00000000-0000-4000-8000-000000000001', title: 't', agent: 'claude', projectPath: '/p', projectPaths: ['/p'], workspacePath: '/p',
    sessionId: null, createdAt: 0, updatedAt: 0, ...fields
  }) as Conversation
  const profile = (permissions: AgentPermissions | null) => ({ permissions })

  it('lets a routine\'s run delegate only as an agent the user lets delegate with nobody watching', () => {
    const routineId = '00000000-0000-4000-8000-000000000002'
    expect(canDelegate(conversation({}))).toBe(true)
    expect(canDelegate(conversation({ routineId }))).toBe(false)
    expect(canDelegate(conversation({ routineId }), false, profile(null))).toBe(false)
    expect(canDelegate(conversation({ routineId }), false, profile(ALLOW_EVERYTHING))).toBe(true)
    // What else keeps a conversation from delegating still does.
    expect(canDelegate(conversation({ routineId, parentConversationId: '00000000-0000-4000-8000-000000000003' }), false, profile(ALLOW_EVERYTHING))).toBe(false)
    expect(canDelegate(conversation({ routineId }), true, profile(ALLOW_EVERYTHING))).toBe(false)
  })

  it.each([
    ['an open platform conversation of an agent that delegates unattended', true, { unattendedDelegation: true }, true],
    ['an open platform conversation of an agent that does not', true, null, false],
    ['an open platform conversation of an agent that opens it but no more', true, { channels: 'open' as const }, false],
    ['a locked platform conversation, whatever its agent allows', false, ALLOW_EVERYTHING, false]
  ])('%s', (_name, open, permissions, expected) => {
    const channel = { channelId: '00000000-0000-4000-8000-000000000004', platform: 'slack' as const, asker: 'U1', place: 'C1', ...(open ? { open } : {}) }
    expect(canDelegate(conversation({ channel }), false, profile(permissions))).toBe(expected)
  })
})
