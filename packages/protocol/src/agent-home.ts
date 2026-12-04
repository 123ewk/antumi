import { forChannels, type AgentProfile } from './agent-profile'
import type { Conversation } from './conversation'

// Whether a conversation opened as a saved agent's home can go on as it: put away by nobody, on
// the agent the saved one runs on now, and reading or developing as it does now. One that cannot
// goes on as the conversation it was, and the agent's home is opened anew. profile: as saved now.
export function homeFollows(
  conversation: Pick<Conversation, 'agent' | 'workspaceReadOnly' | 'archivedAt'>,
  profile: Pick<AgentProfile, 'agent' | 'capability' | 'archivedAt' | 'audience'>
): boolean {
  return conversation.archivedAt == null && profile.archivedAt === null && !forChannels(profile)
    && conversation.agent === profile.agent && Boolean(conversation.workspaceReadOnly) === (profile.capability !== 'develop')
}

// Whether the conversation is that agent's home now.
export function isHome(conversation: Pick<Conversation, 'id' | 'agent' | 'workspaceReadOnly' | 'archivedAt'>, profile: Pick<AgentProfile, 'agent' | 'capability' | 'archivedAt' | 'audience' | 'homeConversationId'>): boolean {
  return profile.homeConversationId === conversation.id && homeFollows(conversation, profile)
}
