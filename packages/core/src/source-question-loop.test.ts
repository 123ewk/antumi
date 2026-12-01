import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { NO_WRITEBACK_OPTIONS, type SourceWrite, type TaskSource, type WritebackOptions } from '@antumi/protocol'
import { TaskStore } from './task-store'
import { SourceQuestionStore } from './source-question-store'
import { SourceQuestionLoop, type QuestionSubject } from './source-question-loop'
import { SourceRunEvents } from './source-run-events'
import { REPLY_WINDOW_MS } from './source-question'
import type { QuestionRequest } from './source-writeback'

const source: TaskSource = { provider: 'demo', instance: 'default', key: 'D-1', name: 'Demo', url: 'https://example.test/D-1' }
const runId = '20000000-0000-4000-8000-000000000001'
const pm = { id: 'pm', name: 'PM' }

describe('questions on the issue', () => {
  let dir: string
  let tasks: TaskStore
  let store: SourceQuestionStore
  let events: SourceRunEvents
  let loop: SourceQuestionLoop
  let clock: number
  let options: WritebackOptions
  let writes: Map<string, SourceWrite>
  let asked: QuestionRequest[]
  // How the next post ends: a state, or an error thrown before it is tried.
  let outcome: SourceWrite['state'] | Error
  let changes: number

  const write = (request: QuestionRequest, state: SourceWrite['state']): SourceWrite => ({
    id: request.writeId, target: { kind: 'conversation', id: runId }, provider: 'demo', instance: 'default', key: 'D-1', kind: 'comment', trigger: 'manual',
    detail: `@PM ${request.text}`, origin: 'report', state, result: state === 'sent' ? 'c-q' : null, url: state === 'sent' ? 'https://example.test/D-1#c-q' : null,
    reason: state === 'skipped' ? '演练模式，没有在事项上提问' : state === 'failed' ? '没有写权限' : null, createdAt: clock, updatedAt: clock, purpose: 'question',
    ...(state === 'skipped' ? { planned: true } : {})
  })
  const make = () => new SourceQuestionLoop(store, {
    options: () => options,
    // Queued behind the issue's other writes, as SourceWriteback does.
    ask: async (_target, request) => {
      await Promise.resolve()
      asked.push(request)
      if (outcome instanceof Error) throw outcome
      const existing = writes.get(request.writeId)
      if (existing) return existing
      request.posting({ mentions: [pm], reporter: pm, viewer: { id: 'me', name: 'Me' } })
      const made = write(request, outcome)
      writes.set(made.id, made)
      return made
    },
    write: (id) => writes.get(id),
    events,
    changed: () => { changes++ }
  }, () => clock)
  const subject = (updatedAt = 10, question = 'Which browser shows it?'): QuestionSubject =>
    ({ runId, stage: 'analysis', target: { kind: 'conversation', id: runId }, source, report: { text: 'Need the browser.', updatedAt, outcome: 'needs_input', question } })
  // Lets a post started by a look finish.
  const settled = () => new Promise((resolve) => setTimeout(resolve, 0))

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'antumi-source-questions-'))
    tasks = new TaskStore(path.join(dir, 'core.db'))
    store = new SourceQuestionStore(path.join(dir, 'core.db'))
    events = new SourceRunEvents(path.join(dir, 'core.db'))
    clock = 1_000_000; options = { ...NO_WRITEBACK_OPTIONS, askOnIssue: true }
    writes = new Map(); asked = []; outcome = 'sent'; changes = 0
    loop = make()
  })
  afterEach(() => { events.close(); store.close(); tasks.close(); rmSync(dir, { recursive: true, force: true }) })

  it('asks only where the source has it on', () => {
    expect(loop.wanted('demo', 'default')).toBe(true)
    options = NO_WRITEBACK_OPTIONS
    expect(loop.wanted('demo', 'default')).toBe(false)
  })

  it('posts a report\'s question once, and waits on it across a restart', async () => {
    expect(loop.state(subject())).toEqual({ kind: 'asking' })
    expect(loop.state(subject())).toEqual({ kind: 'asking' })
    await settled()
    expect(asked).toHaveLength(1)
    expect(changes).toBe(1)
    const state = loop.state(subject())
    expect(state).toMatchObject({ kind: 'waiting', question: { posted: true, commentId: 'c-q', mentions: [pm], reporter: pm, viewerId: 'me', askedAt: clock, deadline: clock + REPLY_WINDOW_MS, text: 'Which browser shows it?' } })
    expect(loop.handled(runId, 'analysis', 10)).toBe(true)
    expect(loop.view(runId, 'analysis')).toEqual({ state: 'asked', askedAt: clock, deadline: clock + REPLY_WINDOW_MS, mentions: [pm], url: 'https://example.test/D-1#c-q' })
    expect(events.list(runId)).toMatchObject([{ kind: 'question-asked', detail: { stage: 'analysis', commentId: 'c-q', mentions: [pm] } }])
    loop = make()
    expect(loop.state(subject())).toMatchObject({ kind: 'waiting' })
    expect(asked).toHaveLength(1)
  })

  it('posts again under the same ids where core stopped before the post was recorded', async () => {
    outcome = new Error('offline')
    loop.state(subject())
    await settled()
    const first = asked[0]!.writeId
    outcome = 'sent'
    loop = make()
    loop.state(subject())
    await settled()
    expect(asked.map((request) => request.writeId)).toEqual([first, first])
    expect(loop.state(subject())).toMatchObject({ kind: 'waiting' })
  })

  it('gives up on a question it could not post, and on one the tracker refused or a dry run held', async () => {
    outcome = new Error('offline')
    for (let i = 0; i < 3; i++) { loop.state(subject()); await settled() }
    expect(loop.state(subject())).toEqual({ kind: 'unasked', reason: '没能在事项上提问：offline' })
    outcome = 'failed'
    loop.state(subject(20)); await settled()
    expect(loop.state(subject(20))).toEqual({ kind: 'unasked', reason: '没有写权限' })
    outcome = 'skipped'
    loop.state(subject(30)); await settled()
    expect(loop.state(subject(30))).toEqual({ kind: 'unasked', reason: '演练模式，没有在事项上提问' })
    expect(events.list(runId).map((event) => event.kind)).toEqual(['question-not-asked', 'question-not-asked', 'question-not-asked'])
    expect(events.list(runId)[2]).toMatchObject({ detail: { planned: '@PM Which browser shows it?' } })
    // None of them counts against the cycle.
    expect(store.posted(runId, 1)).toBe(0)
  })

  it('waits on a post whose result is unknown as asked', async () => {
    outcome = 'uncertain'
    loop.state(subject()); await settled()
    expect(loop.state(subject())).toMatchObject({ kind: 'waiting', question: { posted: true, commentId: null, url: null } })
    expect(events.list(runId)).toMatchObject([{ kind: 'question-asked', detail: { uncertain: true } }])
  })

  it('asks three times a cycle, and tells the run of a fourth', async () => {
    for (const at of [10, 20, 30]) { loop.state(subject(at)); await settled() }
    expect(loop.state(subject(40))).toEqual({ kind: 'unasked', reason: '这一轮已经在事项上问过 3 次，不再提问' })
    expect(asked).toHaveLength(3)
    expect(events.list(runId).at(-1)).toMatchObject({ kind: 'question-not-asked' })
  })

  it('expires a question nobody answered in three days, once', async () => {
    loop.state(subject()); await settled()
    clock += REPLY_WINDOW_MS
    expect(loop.state(subject())).toMatchObject({ kind: 'expired', question: { state: 'expired' } })
    expect(loop.state(subject())).toMatchObject({ kind: 'expired' })
    expect(events.list(runId).filter((event) => event.kind === 'question-expired')).toHaveLength(1)
  })

  it('cancels what a run waits on once the user takes over', async () => {
    loop.state(subject()); await settled()
    loop.cancel(runId, 'user-took-over')
    expect(loop.state(subject())).toMatchObject({ kind: 'cancelled', question: { state: 'cancelled', reason: 'user-took-over' } })
    loop.cancel(runId, 'again')
    expect(events.list(runId).filter((event) => event.kind === 'question-cancelled')).toMatchObject([{ detail: { reason: 'user-took-over' } }])
  })
})
