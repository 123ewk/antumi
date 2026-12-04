import { describe, expect, it } from 'vitest'
import { AgentCall, AgentProfile } from './agent-profile'
import { withoutMessageNotes } from './agent-update'
import { CallerQuestion } from './caller-question'
import { hasWorkNote, handedOutItems, workNote, workNoteMessage, withoutWorkNote, type HandedOutItem } from './handed-out-work'
import { Squad } from './squad'
import { SquadCall } from './squad-call'
import { TaskCall } from './task-call'

const PARENT = '11111111-1111-4111-8111-111111111111'
const uuid = (n: number) => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`
const profile = AgentProfile.parse({ id: uuid(3), name: '审阅', agent: 'codex', capability: 'readOnly', archivedAt: null, createdAt: 1, updatedAt: 1 })
const agentCall = (state: AgentCall['state'], over: Partial<AgentCall> = {}) => AgentCall.parse({
  id: uuid(4), parentId: PARENT, conversationId: uuid(5), profile, instruction: '审一下登录改动\n细节略', permissionMode: 'ask', readOnly: true,
  state, result: null, error: null, delivered: false, createdAt: 1, updatedAt: 1, ...over
})
const taskCall = (state: TaskCall['state'], over: Partial<TaskCall> = {}) => TaskCall.parse({
  id: uuid(6), parentId: PARENT, taskId: 't', ref: 'r', title: '修登录', brief: 'b', profileId: null, name: 'Claude Code', agent: 'claude',
  plan: false, planning: false, permissionMode: 'acceptEdits', allowBypass: false, state, createdAt: 1, updatedAt: 1, ...over
})
const squad = Squad.parse({ id: uuid(7), name: '前端组', leaderId: uuid(1), archivedAt: null, createdAt: 0, updatedAt: 0, members: [
  { id: uuid(1), name: 'Lead', agent: 'claude', capability: 'readOnly' }, { id: uuid(2), name: 'Build', agent: 'codex', capability: 'develop' }
] })
const teamCall = (state: SquadCall['state']) => SquadCall.parse({ id: uuid(7), parentId: PARENT, taskId: 't', ref: 'r', squad, instruction: '做设置页', sources: [],
  permissionMode: 'ask', allowBypass: false, runId: null, state, result: null, error: null, version: 0, deliveredVersion: 0, outcomes: [], createdAt: 1, updatedAt: 1 })
const question = () => CallerQuestion.parse({ id: uuid(8), text: '?', askedAt: 1 })

describe('what a conversation handed out', () => {
  it('reads each by whom it waits on', () => {
    const items = handedOutItems({
      calls: [agentCall('awaiting'), agentCall('awaiting', { id: uuid(9), questions: [question()] }), agentCall('running', { id: uuid(1) }), agentCall('completed', { id: uuid(2) })],
      tasks: [taskCall('awaiting'), taskCall('review', { id: uuid(1) }), taskCall('done', { id: uuid(2) })]
    })
    expect(items.map((item) => [item.kind, item.waits])).toEqual([
      ['agent', 'owner'], ['agent', 'caller'], ['agent', 'running'], ['agent', 'ended'], ['task', 'owner'], ['task', 'review'], ['task', 'ended']
    ])
    expect(items[0]?.title).toBe('审一下登录改动')
  })

  it('reads a team that waits or is paused as waiting on the user', () => {
    const [awaiting, paused, review] = handedOutItems({ teams: [teamCall('awaiting'), teamCall('paused'), teamCall('review')] })
    expect([awaiting?.waits, paused?.waits, review?.waits]).toEqual(['owner', 'owner', 'review'])
  })
})

const item = (over: Partial<HandedOutItem>): HandedOutItem => ({ kind: 'task', id: 'a', name: 'Claude Code', title: '修登录', state: 'running', waits: 'running', updatedAt: 1, ...over })

describe('the note a caller\'s message carries', () => {
  it.each<[string, HandedOutItem[], string | null, boolean]>([
    ['nothing ever handed out', [], null, false],
    ['the same as last told', [item({})], '[["task","a","running"]]', false],
    ['something new', [item({})], null, true],
    ['one coming to wait on the user', [item({ waits: 'owner' })], '[["task","a","running"]]', true],
    ['the last ending', [item({ waits: 'ended' })], '[["task","a","running"]]', true],
    ['only ended ones, never told', [item({ waits: 'ended' })], null, false]
  ])('is there for %s: %s', (_case, items, told, there) => {
    expect(workNote(items, told) !== null).toBe(there)
  })

  it('puts what waits on the user first, then the caller, what runs and what came back', () => {
    const note = workNote([item({ id: 'r', waits: 'review', title: '交回的' }), item({ id: 'g', waits: 'running', title: '在跑的' }),
      item({ id: 'c', kind: 'agent', name: '审阅', waits: 'caller', title: '问了的' }), item({ id: 'o', waits: 'owner', title: '等确认的' })], null)
    const text = note?.text ?? ''
    const order = ['在等用户处理', '等确认的', '在等你回答', '问了的', '在进行', '在跑的', '交回了、等用户验收', '交回的'].map((word) => text.indexOf(word))
    expect(order.every((at, index) => at >= 0 && (index === 0 || at > order[index - 1]!))).toBe(true)
    expect(text).toContain('antumi_agent_reply')
    // Its signature does not depend on the order things are listed in.
    expect(workNote([item({ id: 'o', waits: 'owner' }), item({ id: 'g' })], null)?.signature).toBe(workNote([item({ id: 'g' }), item({ id: 'o', waits: 'owner' })], null)?.signature)
  })

  it('says so once everything has ended', () => {
    expect(workNote([], '[["task","a","running"]]')?.text).toContain('都已经结束')
  })

  it('goes ahead of the message and comes off again, with the other notes', () => {
    const sent = workNoteMessage('在进行：\n- 任务「修登录」', '接着做')
    expect(hasWorkNote(sent)).toBe(true)
    expect(withoutWorkNote(sent)).toBe('接着做')
    expect(withoutMessageNotes(sent)).toBe('接着做')
    expect(withoutWorkNote(`引用：${sent}`)).toBe(`引用：${sent}`)
  })
})
