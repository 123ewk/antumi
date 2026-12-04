import { conversationAsking, conversationWaiting, conversationWorking, type AgentCall, type AgentWork, type Channel, type Conversation, type Routine, type ScheduledRun, type Task } from '@antumi/protocol'

const MAX_TASKS = 100
const RUNS_PER_ROUTINE = 5
const MAX_RUNS = 20
const MAX_THREADS = 50
const INSTRUCTION_CHARS = 200

// What there is to read a saved agent's work from. channels: its chat platform connections.
// calls: the delegations to it that have not ended. title: a conversation's, empty once it is gone.
// conversations: those its open threads are among, with their chat state; any others are passed by.
export type AgentWorkSources = {
  tasks: readonly Task[]
  channels: readonly Pick<Channel, 'id'>[]
  calls: readonly AgentCall[]
  title(conversationId: string): string
  routines: readonly Routine[]
  runs(routineId: string, limit: number): readonly ScheduledRun[]
  conversations: readonly Conversation[]
}

// What a saved agent has on its hands, newest first (AgentWork): nothing is kept for this, so it
// reads as the tasks, calls and routines do now.
export function agentWork(profileId: string, from: AgentWorkSources): AgentWork {
  const connections = new Set(from.channels.map((channel) => channel.id))
  const tasks = from.tasks.flatMap((task) => {
    if (task.status === 'abandoned') return []
    const via = task.profileId === profileId ? 'assigned' as const : task.channelSource && connections.has(task.channelSource.channelId) ? 'channel' as const : null
    return via ? [{ id: task.id, title: task.title, status: task.status, awaitingInput: task.awaitingInput, via, updatedAt: task.updatedAt }] : []
  }).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, MAX_TASKS)
  const calls = from.calls.map((call) => ({
    id: call.id, parentId: call.parentId, parentTitle: from.title(call.parentId), conversationId: call.conversationId,
    instruction: call.instruction.slice(0, INSTRUCTION_CHARS), state: call.state, updatedAt: call.updatedAt
  })).sort((a, b) => b.updatedAt - a.updatedAt)
  const runs = from.routines.flatMap((routine) => routine.target.kind === 'profile' && routine.target.profileId === profileId
    ? from.runs(routine.id, RUNS_PER_ROUTINE).map((run) => ({
        id: run.id, routineId: routine.id, title: routine.title, status: run.status, outcome: run.outcome ?? null,
        conversationId: run.conversationId, at: run.finishedAt ?? run.settledAt ?? run.createdAt
      }))
    : []).sort((a, b) => b.at - a.at).slice(0, MAX_RUNS)
  const threads = from.conversations.flatMap((conversation) => {
    const channel = conversation.channel
    if (!channel?.open || !connections.has(channel.channelId) || conversation.archivedAt != null) return []
    const awaiting = conversationWaiting(conversation) || conversationAsking(conversation)
    return [{
      conversationId: conversation.id, title: conversation.title, platform: channel.platform, place: channel.place, asker: channel.asker,
      awaiting, working: !awaiting && conversationWorking(conversation), updatedAt: conversation.updatedAt
    }]
  }).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, MAX_THREADS)
  return { tasks, calls, runs, threads }
}
