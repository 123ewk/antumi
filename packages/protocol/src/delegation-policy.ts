import { delegatesUnattended } from './agent-permissions'
import type { AgentProfile } from './agent-profile'
import { isLocked } from './channel'
import type { Conversation } from './conversation'

// A routine's run, or an answer to a chat platform's asker, delegates only as an agent the user
// lets delegate with nobody watching; one locked down for an asker never does.
// profile: the saved agent the conversation runs as, as it is now, since the user may have taken
// that back; left out, the one frozen on the conversation when it started.
export function canDelegate(conversation: Conversation, squadTask = false, profile: Pick<AgentProfile, 'permissions'> | null = conversation.profile ?? null): boolean {
  return !(conversation.autoInvestigationId && conversation.workspaceReadOnly) && !isLocked(conversation) && !conversation.parentConversationId && !conversation.discussionId
    && !conversation.squadRunId && (!(conversation.routineId || conversation.channel) || Boolean(profile && delegatesUnattended(profile))) && !conversation.helperOf && !squadTask && conversation.archivedAt == null
}

export function callerReadOnly(conversation: Pick<Conversation, 'workspaceReadOnly' | 'planOnly' | 'chatOptions'>): boolean {
  return Boolean(conversation.workspaceReadOnly || conversation.planOnly)
    || ['plan', 'readOnly'].includes(conversation.chatOptions?.permissionMode ?? '')
}
