import { describe, expect, it } from 'vitest'
import { AgentWork } from '@antumi/protocol'
import { openWork, workCallText, workRunText } from './agent-work'

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`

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
