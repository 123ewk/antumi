import { describe, expect, it } from 'vitest'
import { AgentWork, Conversation } from '@antumi/protocol'
import { hasWork, openThreadsKey, openWork, workCallText, workRunText } from './agent-work'

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`

const handed = (waits: string) => ({ kind: 'task', id: id(3), name: 'Codex', title: '修登录', state: waits, waits, parentId: id(4), parentTitle: '主会话', taskId: 'task-1', conversationId: null, updatedAt: 1 })

describe('openWork', () => {
  it('counts the tasks not yet done and the delegations still under way', () => {
    const task = (n: number, status: string) => ({ id: id(n), title: 't', status, awaitingInput: false, via: 'assigned', updatedAt: n })
    const work = AgentWork.parse({
      tasks: [task(1, 'pending'), task(2, 'running'), task(3, 'review'), task(4, 'done')],
      calls: [{ id: id(5), parentId: id(6), parentTitle: '主会话', conversationId: id(9), instruction: '查一下', state: 'queued', updatedAt: 1 }],
      runs: [{ id: id(7), routineId: id(8), title: '晨报', status: 'started', outcome: 'completed', conversationId: null, at: 1 }]
    })
    expect(openWork(work)).toBe(4)
    expect(openWork({ tasks: [], calls: [], runs: [] })).toBe(0)
  })

  it('counts its open threads on chat platforms that work or wait, from a core that lists them', () => {
    const thread = (n: number, awaiting: boolean, working: boolean) => ({ conversationId: id(n), title: 't', platform: 'slack', place: 'C1', asker: 'U1', awaiting, working, updatedAt: n })
    const work = AgentWork.parse({ tasks: [], calls: [], runs: [], threads: [thread(1, true, false), thread(2, false, true), thread(3, false, false)] })
    expect(openWork(work)).toBe(2)
  })

  it('counts all its conversations handed out and has not ended', () => {
    expect(openWork(AgentWork.parse({ tasks: [], calls: [], runs: [], handedOut: [handed('review'), handed('running'), handed('owner')] }))).toBe(3)
  })
})

describe('hasWork', () => {
  const run = { id: id(7), routineId: id(8), title: '晨报', status: 'started', outcome: 'completed', conversationId: null, at: 1 }
  it.each([
    ['nothing', {}, false],
    ['only routine runs, listed with its routines', { runs: [run] }, false],
    ['a finished task', { tasks: [{ id: id(1), title: 't', status: 'done', awaitingInput: false, via: 'assigned', updatedAt: 1 }] }, true],
    ['a delegation', { calls: [{ id: id(5), parentId: id(6), parentTitle: '主会话', conversationId: id(9), instruction: '查一下', state: 'running', updatedAt: 1 }] }, true],
    ['a thread', { threads: [{ conversationId: id(2), title: 't', platform: 'slack', place: 'C1', asker: 'U1', awaiting: false, working: false, updatedAt: 1 }] }, true],
    ['only what its conversations handed out', { handedOut: [handed('review')] }, true]
  ])('%s', (_name, fields, expected) => {
    expect(hasWork(AgentWork.parse({ tasks: [], calls: [], runs: [], ...fields }))).toBe(expected)
  })
})

describe('openThreadsKey', () => {
  const conversation = (n: number, fields: Partial<Conversation> = {}) => Conversation.parse({
    id: id(n), title: 't', titleLocked: false, agent: 'claude', workspacePath: '/p', projectPaths: [], managedWorkspace: true, sessionId: 's', createdAt: 0, updatedAt: 0,
    channel: { channelId: id(9), platform: 'slack', asker: 'U1', place: 'C1', open: true }, ...fields
  })
  it('changes as an open thread starts or stops working, and not for any other conversation', () => {
    const idle = { [id(1)]: conversation(1), [id(2)]: conversation(2, { channel: null }) }
    const before = openThreadsKey(idle)
    expect(openThreadsKey({ ...idle, [id(2)]: conversation(2, { channel: null, chat: { turn: 'running' } }) })).toBe(before)
    expect(openThreadsKey({ ...idle, [id(1)]: conversation(1, { chat: { turn: 'running' } }) })).not.toBe(before)
    expect(openThreadsKey({ ...idle, [id(1)]: conversation(1, { updatedAt: 5 }) })).toBe(before)
  })
})

describe('workRunText', () => {
  it('tells a run that never started from one that ended badly', () => {
    const said = [
      workRunText({ status: 'waiting', outcome: null }),
      workRunText({ status: 'failed', outcome: null }),
      workRunText({ status: 'cancelled', outcome: null }),
      workRunText({ status: 'started', outcome: null }),
      workRunText({ status: 'started', outcome: 'awaiting' }),
      workRunText({ status: 'started', outcome: 'completed' }),
      workRunText({ status: 'started', outcome: 'failed' }),
      workRunText({ status: 'started', outcome: 'interrupted' })
    ]
    expect(new Set(said).size).toBe(said.length)
    expect(workRunText({ status: 'starting', outcome: null })).toBe(said[0])
  })
})

describe('workCallText', () => {
  it('reads every state before a start as under way, but for the queue and a question', () => {
    expect(workCallText('starting')).toBe(workCallText('running'))
    expect(workCallText('queued')).not.toBe(workCallText('running'))
    expect(workCallText('awaiting')).not.toBe(workCallText('running'))
  })
})
