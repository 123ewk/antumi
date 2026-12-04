import { describe, expect, it } from 'vitest'
import { AgentWork } from '@antumi/protocol'
import { workEmpty, workGroups, workRunText, workRunWaits } from './agent-work'
import { strings } from './i18n'

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`
const task = (n: number, status: string) => ({ id: `t${n}`, title: 't', status, awaitingInput: false, via: 'assigned', updatedAt: n })

describe('an agent\'s work on the phone', () => {
  it('groups it as the computer\'s page does', () => {
    const work = AgentWork.parse({
      tasks: [task(1, 'running'), task(2, 'done'), task(3, 'review')],
      calls: [{ id: id(5), parentId: id(6), parentTitle: '主会话', conversationId: id(9), instruction: '查一下', state: 'running', updatedAt: 1 }],
      runs: [{ id: id(7), routineId: id(8), title: '晨报', status: 'started', outcome: 'completed', conversationId: null, at: 1 }]
    })
    const groups = workGroups(work)
    expect(groups.open.map((each) => each.id)).toEqual(['t1', 't3'])
    expect(groups.done.map((each) => each.id)).toEqual(['t2'])
    expect([groups.calls.length, groups.runs.length, groups.threads.length]).toEqual([1, 1, 0])
    expect(workEmpty(work)).toBe(false)
    expect(workEmpty(AgentWork.parse({ tasks: [], calls: [], runs: [] }))).toBe(true)
  })

  it.each([
    [{ status: 'waiting', outcome: null }, 'waiting', false],
    [{ status: 'failed', outcome: null }, 'notStarted', false],
    [{ status: 'cancelled', outcome: null }, 'skipped', false],
    [{ status: 'started', outcome: 'completed' }, 'completed', false],
    [{ status: 'started', outcome: 'awaiting' }, 'awaiting', true],
    [{ status: 'started', outcome: null }, 'running', false]
  ] as const)('says a run %o went as %s', (run, word, waits) => {
    expect(workRunText(run)).toBe(strings.workRun[word])
    expect(workRunWaits(run)).toBe(waits)
  })
})
