import { useMemo } from 'react'
import type { AgentProfile, Conversation, Routine, Task, TaskCall } from '@antumi/protocol'
import { agentHome, useAgentHomeSupported } from './agent-home'
import { conversationGlyph } from './conversation-state'
import { useCore } from './core-store'
import { tasksToReview, tasksWaitingOnYou, useTaskCalls } from './task-calls'

export type PinnedAgentState = 'awaiting' | 'running' | 'idle'
export type PinnedAgentStatus = { state: PinnedAgentState; unread: boolean }

// What a pinned agent's row says of it, from all it has going: its conversations (its home, its
// chats, the delegations to it, its routines' runs, its threads on chat platforms and the chats of
// tasks given to it all run as it), the tasks given to it, what its home handed out, and its
// routines. Anything waiting on the user wins over anything at work.
export function pinnedAgentStatus(profileId: string, facts: {
  conversations: readonly Conversation[]
  tasks: Readonly<Record<string, Task | undefined>>
  handedOut: readonly TaskCall[]
  routines: readonly Pick<Routine, 'target' | 'unread'>[]
  unseen: Readonly<Record<string, true | undefined>>
}): PinnedAgentStatus {
  const own = facts.conversations.filter((conversation) => conversation.profile?.id === profileId && conversation.archivedAt == null)
  const glyphs = own.map((conversation) => conversationGlyph(conversation, false))
  const tasks = Object.values(facts.tasks).filter((task): task is Task => task?.profileId === profileId)
  const awaiting = glyphs.includes('awaiting')
    || tasks.some((task) => task.status === 'running' && task.awaitingInput)
    || tasksWaitingOnYou(facts.handedOut).length > 0 || tasksToReview(facts.handedOut, facts.tasks).length > 0
  const unread = own.some((conversation) => facts.unseen[conversation.id])
    || facts.routines.some((routine) => routine.target.kind === 'profile' && routine.target.profileId === profileId && routine.unread > 0)
  return { state: awaiting ? 'awaiting' : glyphs.includes('running') ? 'running' : 'idle', unread }
}

// The same, live from this window's store: what its home handed out is read where core keeps one.
export function usePinnedAgentStatus(profile: AgentProfile): PinnedAgentStatus {
  const conversations = useCore((s) => s.conversations)
  const tasks = useCore((s) => s.tasks)
  const routines = useCore((s) => s.routines)
  const unseen = useCore((s) => s.unseen)
  const home = useAgentHomeSupported() ? agentHome(profile, conversations) : null
  const handedOut = useTaskCalls(home?.id ?? null).calls
  return useMemo(() => pinnedAgentStatus(profile.id, { conversations: Object.values(conversations), tasks, handedOut: handedOut ?? [], routines, unseen }), [profile.id, conversations, tasks, handedOut, routines, unseen])
}
