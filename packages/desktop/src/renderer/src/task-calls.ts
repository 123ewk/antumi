import { useMemo, useSyncExternalStore } from 'react'
import { checkMove, openQuestion, taskCallOpen, type RpcConnection, type Task, type TaskCall } from '@antumi/protocol'
import { useCore } from './core-store'
import { conversationRecordFeed } from './conversation-record-feed'

const EMPTY: { calls: readonly TaskCall[] | null; error: string | null } = { calls: null, error: null }
const EMPTY_FEED = { getSnapshot: () => EMPTY, subscribe: (_listener: () => void) => () => {} }
function createFeed(rpc: RpcConnection, id: string) {
  return conversationRecordFeed(() => rpc.call('taskCalls.list', { id }), (receive) => rpc.on('taskCalls.changed', ({ call }) => { if (call.parentId === id) receive(call) }))
}
const feeds = new WeakMap<RpcConnection, Map<string, ReturnType<typeof createFeed>>>()

// The board tasks a conversation handed out, on a core with task-calls; one subscription each.
export function useTaskCalls(id: string | null) {
  const rpc = useCore((state) => state.rpc)
  const feed = useMemo(() => {
    if (!rpc || !id || !rpc.features.includes('task-calls')) return EMPTY_FEED
    let pool = feeds.get(rpc)
    if (!pool) { pool = new Map(); feeds.set(rpc, pool) }
    let found = pool.get(id)
    if (!found) { found = createFeed(rpc, id); pool.set(id, found) }
    return found
  }, [rpc, id])
  return useSyncExternalStore(feed.subscribe, feed.getSnapshot, EMPTY_FEED.getSnapshot)
}

// Those whose agent waits on the user (an approval, a question of its agent's own), answered above
// the caller's composer as a member's are. One waiting on the caller's answer is not among them.
export function tasksWaitingOnYou(calls: readonly TaskCall[]): (TaskCall & { conversationId: string })[] {
  return calls.flatMap((call) => taskCallOpen(call) && call.state === 'awaiting' && !openQuestion(call) && call.conversationId ? [{ ...call, conversationId: call.conversationId }] : [])
}

// Those back for the user to accept or send back, by the task's own rules: its task is under review.
export function tasksToReview(calls: readonly TaskCall[], tasks: Readonly<Record<string, Task | undefined>>): { call: TaskCall; task: Task; acceptable: boolean }[] {
  return calls.flatMap((call) => {
    const task = tasks[call.taskId]
    return call.state === 'review' && task?.status === 'review' ? [{ call, task, acceptable: checkMove(task, 'done') === null }] : []
  }).sort((a, b) => a.call.updatedAt - b.call.updatedAt)
}
