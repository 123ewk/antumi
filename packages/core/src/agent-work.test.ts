import { describe, expect, it } from 'vitest'
import { AgentCall, AgentProfile, Routine, ScheduledRun, Task } from '@antumi/protocol'
import { agentWork } from './agent-work'

const id = (n: number) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`
const profile = AgentProfile.parse({ id: id(1), name: '实现者', agent: 'claude', capability: 'develop', archivedAt: null, createdAt: 1, updatedAt: 1 })
const task = (n: number, fields: Partial<Task> = {}) => Task.parse({ id: `task-${n}`, title: `任务 ${n}`, details: '', status: 'pending', repos: [], dependsOn: [], agent: 'claude', createdAt: n, updatedAt: n, ...fields })
const channelSource = (channelId: string) => ({
  channelId, requestId: id(90), conversationId: id(91), platform: 'slack' as const, tenant: 'T', asker: 'U1', place: 'C1', messageId: 'm1', thread: null, direct: false, text: '修一下', createdAt: 1
})
const call = (n: number, state: AgentCall['state'], to = profile) => AgentCall.parse({
  id: id(100 + n), parentId: id(200 + n), conversationId: id(300 + n), profile: to, instruction: `做第 ${n} 件事`.padEnd(260, '。'), permissionMode: 'ask', readOnly: false,
  state, result: null, error: null, delivered: false, createdAt: n, updatedAt: n
})
const routine = (n: number, profileId: string | null) => Routine.parse({
  id: id(400 + n), title: `巡视 ${n}`, schedule: { kind: 'manual' }, enabled: true, nextRunAt: null, lastFiredAt: 0, lastRun: null, unread: 0, createdAt: n, updatedAt: n,
  target: profileId ? { kind: 'profile', profileId, into: 'new', projectPaths: [], text: '看一圈' } : { kind: 'new', agent: 'claude', projectPaths: [], text: '看一圈' }
})
const run = (n: number, routineId: string, fields: Partial<ScheduledRun> = {}) => ScheduledRun.parse({
  id: id(500 + n), target: { kind: 'routine', routineId }, title: '巡视', agent: 'claude', notBefore: null, resetsAt: null, heldBy: null, status: 'started', error: null,
  attempts: 0, conversationId: id(600 + n), createdAt: n, updatedAt: n, settledAt: n, routineId, ...fields
})

describe('agentWork', () => {
  it('lists the tasks given to it and those its connections collected, newest first, cancelled ones left out', () => {
    const work = agentWork(profile.id, {
      tasks: [
        task(1, { profileId: profile.id }),
        task(2, { profileId: id(2) }),
        task(3, { channelSource: channelSource(id(50)), status: 'running', awaitingInput: true }),
        task(4, { channelSource: channelSource(id(51)) }),
        task(5, { profileId: profile.id, status: 'abandoned' }),
        task(6, { profileId: profile.id, channelSource: channelSource(id(50)), status: 'review' })
      ],
      channels: [{ id: id(50) }], calls: [], title: () => '', routines: [], runs: () => []
    })
    expect(work.tasks).toEqual([
      { id: 'task-6', title: '任务 6', status: 'review', awaitingInput: false, via: 'assigned', updatedAt: 6 },
      { id: 'task-3', title: '任务 3', status: 'running', awaitingInput: true, via: 'channel', updatedAt: 3 },
      { id: 'task-1', title: '任务 1', status: 'pending', awaitingInput: false, via: 'assigned', updatedAt: 1 }
    ])
  })

  it('names the conversation each open delegation came from, its instruction cut short', () => {
    const work = agentWork(profile.id, {
      tasks: [], channels: [], calls: [call(1, 'running'), call(2, 'queued')], title: (conversationId) => (conversationId === id(201) ? '修登录' : ''), routines: [], runs: () => []
    })
    expect(work.calls.map((each) => [each.id, each.parentTitle, each.state, each.instruction.length])).toEqual([[id(102), '', 'queued', 200], [id(101), '修登录', 'running', 200]])
  })

  it('reads the latest runs of the routines that run it, and of no other', () => {
    const mine = routine(1, profile.id)
    const asked: Array<[string, number]> = []
    const work = agentWork(profile.id, {
      tasks: [], channels: [], calls: [], title: () => '', routines: [mine, routine(2, id(2)), routine(3, null)],
      runs: (routineId, limit) => { asked.push([routineId, limit]); return [run(1, routineId, { finishedAt: 30, outcome: 'completed' }), run(2, routineId, { status: 'cancelled', conversationId: null, settledAt: 40, error: 'previous-awaiting' })] }
    })
    expect(asked).toEqual([[mine.id, 5]])
    expect(work.runs).toEqual([
      { id: id(502), routineId: mine.id, title: '巡视 1', status: 'cancelled', outcome: null, conversationId: null, at: 40 },
      { id: id(501), routineId: mine.id, title: '巡视 1', status: 'started', outcome: 'completed', conversationId: id(601), at: 30 }
    ])
  })
})
