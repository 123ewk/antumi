import { forChannels, type AgentProfile } from './agent-profile'
import { coordinatorAttachFits } from './agent-coordinator'
import type { Conversation } from './conversation'

type Followed = Pick<AgentProfile, 'agent' | 'capability' | 'archivedAt' | 'audience'> & { coordinator?: boolean | undefined }
type Home = Pick<Conversation, 'agent' | 'workspaceReadOnly' | 'archivedAt'> & Partial<Pick<Conversation, 'projectPaths' | 'referencePaths'>>

// Whether a conversation opened as a saved agent's home can go on as it: put away by nobody, on
// the agent the saved one runs on now, reading or developing as it does now, and with its projects
// attached as the agent works now (read from a folder of its own where it only coordinates): its
// agent keeps its session in the folder it works in, so a home is not moved to another. One that
// cannot goes on as the conversation it was, and the agent's home is opened anew. profile: as saved now.
export function homeFollows(conversation: Home, profile: Followed): boolean {
  return conversation.archivedAt == null && profile.archivedAt === null && !forChannels(profile)
    && conversation.agent === profile.agent && Boolean(conversation.workspaceReadOnly) === (profile.capability !== 'develop')
    && coordinatorAttachFits({ projectPaths: conversation.projectPaths ?? [], referencePaths: conversation.referencePaths }, profile)
}

// Whether the conversation is that agent's home now.
export function isHome(conversation: Home & Pick<Conversation, 'id'>, profile: Followed & Pick<AgentProfile, 'homeConversationId'>): boolean {
  return profile.homeConversationId === conversation.id && homeFollows(conversation, profile)
}
