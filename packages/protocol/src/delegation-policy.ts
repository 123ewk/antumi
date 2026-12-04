import { delegatesUnattended } from './agent-permissions'
import type { AgentProfile } from './agent-profile'
import type { Conversation } from './conversation'

// A routine's run delegates only as an agent the user lets delegate with nobody watching.
// profile: the saved agent the conversation runs as, as it is now, since the user may have taken
// that back; left out, the one frozen on the conversation when it started.
export function canDelegate(conversation: Conversation, squadTask = false, profile: Pick<AgentProfile, 'permissions'> | null = conversation.profile ?? null): boolean {
  return !(conversation.autoInvestigationId && conversation.workspaceReadOnly) && !conversation.channel && !conversation.parentConversationId && !conversation.discussionId
    && !conversation.squadRunId && (!conversation.routineId || Boolean(profile && delegatesUnattended(profile))) && !conversation.helperOf && !squadTask && conversation.archivedAt == null
}

export function callerReadOnly(conversation: Pick<Conversation, 'workspaceReadOnly' | 'planOnly' | 'chatOptions'>): boolean {
  return Boolean(conversation.workspaceReadOnly || conversation.planOnly)
    || ['plan', 'readOnly'].includes(conversation.chatOptions?.permissionMode ?? '')
}
