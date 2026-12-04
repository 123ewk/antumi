import { agentDescriptor } from './agents'
import { forChannels, type AgentCallWorkspace, type AgentProfile } from './agent-profile'
import { isLocked } from './channel'
import type { Conversation } from './conversation'

// A saved agent set to coordinate only (feature agent-coordinator). Its conversations read the
// projects and write only in a folder of their own; code work goes out as board tasks. It takes no
// work from others: no task, delegation or team seat. See docs/ARCHITECTURE.md, 只协调.

type Attached = { projectPaths: readonly string[]; referencePaths?: readonly string[] | undefined }
type Coordinated = Pick<AgentProfile, 'capability' | 'audience'> & { coordinator?: boolean | undefined }

// Only a developing agent coordinates: one that only reads changes nothing anyway, and hands out
// nothing that writes. One that answers chat platforms alone has no conversations of its own.
export function coordinates(profile: Coordinated | null | undefined): boolean {
  return Boolean(profile && profile.coordinator === true && profile.capability === 'develop' && !forChannels(profile))
}

// What a save keeps: the setting named, or the agent's where the writer does not know the field.
// Where it no longer applies it is put back, so it does not come back with a later change.
export function savedCoordinator(existing: { coordinator?: boolean | undefined } | null, incoming: Partial<Coordinated>): boolean | undefined {
  const named = incoming.coordinator ?? existing?.coordinator
  if (incoming.capability !== 'develop' || forChannels(incoming)) return named === undefined ? undefined : false
  return named
}

// Where a conversation of a saved agent runs as its agent's own: home, direct, a routine's run, an
// open chat platform thread. Not a member's, a team's, a task's, a group chat's, a helper's or an
// issue's, which run as something else's part.
type Entry = Pick<Conversation, 'channel' | 'parentConversationId' | 'agentCallId' | 'squadRunId' | 'taskId' | 'discussionId' | 'helperOf' | 'source' | 'autoInvestigationId'>
export function ownEntry(conversation: Partial<Entry>): boolean {
  return !isLocked(conversation) && !conversation.parentConversationId && !conversation.agentCallId && !conversation.squadRunId && !conversation.taskId
    && !conversation.discussionId && !conversation.helperOf && !conversation.source && !conversation.autoInvestigationId
}

// Whether the conversation runs as an agent that coordinates, by the agent it was given.
export function coordinating(conversation: Partial<Entry> & Pick<Conversation, 'profile'>): boolean {
  return coordinates(conversation.profile) && ownEntry(conversation)
}

// The projects work handed out of a conversation is done in: the ones it may write, and those it
// reads beside them. One with no project of its own (a coordinator's, which reads them all) hands
// out work in the ones it reads.
export function handOutProjects(conversation: Attached): { writable: string[]; reference: string[] } {
  const references = conversation.referencePaths ?? []
  if (!conversation.projectPaths.length) return { writable: [...references], reference: [] }
  return { writable: conversation.projectPaths.filter((each) => !references.includes(each)), reference: [...references] }
}

// Whether a conversation's projects are attached as the agent now has it: a coordinator's read
// them from a folder of its own, anyone else's works in them. One with no project fits either way.
export function coordinatorAttachFits(conversation: Attached, profile: Coordinated): boolean {
  return coordinates(profile) ? conversation.projectPaths.length === 0 : !(conversation.projectPaths.length === 0 && conversation.referencePaths?.length)
}

export type CoordinatorCallBlocker = 'coordinator-writes'

// What a coordinator cannot delegate: it has no project to share with a member that edits, and no
// commit of its own for a worktree to start from. Such work goes out as a task.
export function checkCoordinatorCall(call: { readOnly: boolean; workspace: AgentCallWorkspace }): CoordinatorCallBlocker | null {
  return call.readOnly && call.workspace === 'shared' ? null : 'coordinator-writes'
}

// Whether a saved agent takes work others hand it: a delegation, a team seat, a task.
export function takesWork(profile: Coordinated): boolean {
  return !coordinates(profile)
}

// Whether the agent's own edit tools are kept out of a folder it only reads in every mode. Where
// not, they are only where it asks first, so in a mode that edits without asking, coordinating
// rests on its instructions.
export function fencesReferences(agent: AgentProfile['agent']): boolean {
  return agentDescriptor(agent).capabilities.fencesReferences === true
}
