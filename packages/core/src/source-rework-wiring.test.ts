import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AutoInvestigationConfig, Conversation, EMPTY_WRITEBACK, NO_WRITEBACK_OPTIONS, resolveLane, type SourceComment, type SourceCommentOptions, type SourceCommentPage, type SourceDelivery, type SourceReport, type SourceSnapshot, type SourceTransitions, type SourceUser, type Task, type TaskSource, type TaskStatus, type WritebackLane } from '@antumi/protocol'
import { TaskStore } from './task-store'
import { SourceWriteback } from './source-writeback'
import { SourceWritebackStore } from './source-writeback-store'
import { SourceUpdates } from './source-updates'
import { SourceUpdateStore } from './source-update-store'
import { SourceRunEvents } from './source-run-events'
import { SourceRunChecks } from './source-run-reconcile'
import { SourceFixService, OBSERVE_INTERVAL_MS } from './source-fix-service'
import { SourceFixStore } from './source-fix-store'
import { InvestigationRun } from './source-investigation-store'
import { reworkIntro } from './source-rework'
import { Rejection } from './rejection'

// After the handover, with the real SourceWriteback (its intents and rules), SourceUpdates (its
// comments and deliveries) and SourceFixService joined as main.ts joins them; only the tracker,
// the chat and the git work are stand-ins.

const source: TaskSource = { provider: 'demo', instance: 'default', key: 'D-1', name: 'Demo', url: 'https://example.test/D-1' }
const runId = '40000000-0000-4000-8000-000000000001'
const chatId = '50000000-0000-4000-8000-000000000001'
const me: SourceUser = { id: 'me', name: 'Me' }
const qa: SourceUser = { id: 'qa', name: 'QA' }
const bug = { id: 'bug', name: 'Bug' }
// Handing in moves a bug to Resolved; accepting it would close it, were that ever noted.
const lanes: WritebackLane[] = [{ typeId: 'bug', name: 'Bug', mode: 'on', review: { status: 'Resolved', comment: false }, done: { status: 'Closed', comment: false } }]
const run = () => InvestigationRun.parse({ id: runId, provider: 'demo', instance: 'default', key: 'D-1', title: 'Fix redirect', url: source.url, status: 'completed', conversationId: runId, reason: null, message: null, attempts: 1, retryAt: null, createdAt: 1, updatedAt: 2, startedAt: 1, canRetry: false, binding: 'account', scope: 'mine', submitted: true, config: AutoInvestigationConfig.parse({ enabled: true, agent: 'codex', projectPaths: ['/repo'], autoFix: { enabled: true } }) })

describe('after the handover, wired as core runs it', () => {
  let dir: string
  let tasks: TaskStore
  let writebackStore: SourceWritebackStore
  let updateStore: SourceUpdateStore
  let fixStore: SourceFixStore
  let events: SourceRunEvents
  let writeback: SourceWriteback
  let updates: SourceUpdates
  let fixes: SourceFixService
  let clock: number
  let task: Task
  // The tracker: what the issue is, its comments, and the status moves Antumi made.
  let issue: SourceTransitions
  let tracker: SourceComment[]
  let moves: string[]
  // The chat: what it was sent, its agent's turn and latest report.
  let chat: { ref: string; text: string }[]
  let turn: 'idle' | 'running'
  let report: SourceReport

  const writer = {
    comments: true, mentions: false,
    transitions: async () => ({ ...issue, options: issue.statusCategory === 'done' ? [] : [{ id: 'resolve', name: 'Resolved', category: 'done' as const }] }),
    // The tracker hands a resolved bug to QA on its own.
    transition: async (id: string) => { moves.push(id); issue = { ...issue, status: 'Resolved', statusCategory: 'done', assignees: [qa] }; return { status: issue.status, statusCategory: issue.statusCategory } },
    comment: async () => ({ id: 'c-antumi', url: null })
  }
  const snapshot = (): SourceSnapshot => ({ markdown: 'A defect', images: [], fetchedAt: clock, commentState: { comments: [], checkpoint: { createdAt: 0, ids: [] } } })
  const settled = async () => { for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0)) }
  // A status change as TaskService.save makes it: with its intent, in one transaction.
  const move = (status: TaskStatus, journal = true) => {
    const before = tasks.get(task.id)!
    task = tasks.update(task.id, { status }, (journal ? writeback.journal(before, status) : null) ?? undefined)
    writeback.taskMoved()
  }
  // Delivered: the writes it asked for wait out the delivery a minute, then go.
  const delivered = async () => {
    await fixes.tick()
    clock += 60_000
    await writeback.drain(); await settled()
  }
  // A round: the issue synced, the task looked at, the writes it asked for delivered.
  const round = async () => {
    clock += OBSERVE_INTERVAL_MS
    await updates.poll()
    await fixes.tick()
    await writeback.drain()
    await settled()
  }

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'antumi-rework-wiring-'))
    const db = path.join(dir, 'core.db')
    tasks = new TaskStore(db)
    writebackStore = new SourceWritebackStore(db)
    updateStore = new SourceUpdateStore(db)
    fixStore = new SourceFixStore(db)
    events = new SourceRunEvents(db)
    clock = 1_000_000
    issue = { status: 'In Progress', statusCategory: 'doing', options: [], viewer: me, assignees: [me], reporter: qa, type: bug }
    tracker = []; moves = []; chat = []; turn = 'idle'
    report = { text: 'Fixed the redirect.', updatedAt: 10, outcome: 'delivered' }
    task = tasks.create('Fix redirect', { agent: 'codex', source, sourceSnapshot: snapshot(), repos: [{ path: '/repo', worktreePath: '/wt', branch: 'antumi/fix', startRef: null, start: null }] })
    task = tasks.update(task.id, { status: 'running' })
    fixStore.save({ id: runId, taskId: task.id, state: 'working', urls: [], message: null, attempts: 0, revision: null, transferred: true,
      startFacts: { statusCategory: 'doing', ownership: 'sole', assigneeIds: ['me'], at: 1 } })

    writeback = new SourceWriteback(writebackStore, {
      writer: () => writer,
      writebackFor: (_id: string, _instance: string, facts: Pick<SourceTransitions, 'type' | 'scope'>) => ({ ...resolveLane(EMPTY_WRITEBACK, lanes, [], facts), options: NO_WRITEBACK_OPTIONS }),
      writebackWanted: () => true
    }, {
      owner: (target) => target.kind === 'task' ? { target, source, conversationId: chatId, status: tasks.get(task.id)?.status } : null,
      defer: (target, trigger) => target.kind === 'task' && trigger !== 'start' && fixes.deferred(target.id),
      lastReply: () => null, changed: () => {}
    }, () => clock)

    updates = new SourceUpdates(updateStore, { updateConnection: () => ({
      binding: 'account', supported: true,
      fetch: async () => snapshot(),
      image: async () => null,
      comments: async ({ checkpoint }: SourceCommentOptions): Promise<SourceCommentPage> => {
        const comments = tracker.filter((comment) => comment.createdAt > checkpoint.createdAt || (comment.createdAt === checkpoint.createdAt && !checkpoint.ids.includes(comment.id)))
        const createdAt = Math.max(checkpoint.createdAt, ...tracker.map((comment) => comment.createdAt))
        return { comments, continuation: null, checkpoint: { createdAt, ids: tracker.filter((comment) => comment.createdAt === createdAt).map((comment) => comment.id) } }
      }
    }) }, {
      // As main.ts gives a task: in review it takes nothing until it goes on.
      owners: () => [{ target: { kind: 'task', id: task.id }, source, snapshot: null, active: true, conversationId: chatId,
        sendBlocker: tasks.get(task.id)?.status === 'review' ? '请先通过原有入口继续任务' : null }],
      snapshot: () => {},
      send: async (_owner, delivery: SourceDelivery) => { chat.push({ ref: delivery.ref, text: delivery.text }); turn = 'running'; return { state: 'submitted' } },
      receipt: () => null,
      changed: () => {}
    }, () => clock)
    updates.initial({ kind: 'task', id: task.id }, source, snapshot())
    updates.setOwnComments((from) => writeback.ownComments(from))

    fixes = new SourceFixService(fixStore, {
      candidates: () => [run()],
      allowed: () => true,
      task: (id) => tasks.get(id),
      conversation: (current) => Conversation.parse({ id: chatId, title: current.title, titleLocked: true, agent: 'codex', workspacePath: '/wt', projectPaths: ['/wt'], managedWorkspace: false, sessionId: 'session', createdAt: 1, updatedAt: 1, chat: { turn } }),
      capacity: () => true,
      validate: async () => {},
      prepare: async () => ({ source, snapshot: snapshot(), facts: await writer.transitions() }),
      create: async () => { throw new Error('unused') },
      start: async () => {},
      taskReport: () => report,
      receipt: () => 'submitted',
      revision: async () => `commit-${report.updatedAt}`,
      check: async () => [],
      repair: async () => {},
      deliver: async () => ({ urls: ['https://github.com/demo/repo/pull/1'], local: [] }),
      finish: () => move('review'),
      transferred: () => {},
      changed: () => { void writeback.drain() },
      events,
      checks: new SourceRunChecks(async () => writer.transitions(), () => clock),
      sent: (_task, ref) => chat.some((message) => message.ref === ref),
      writebackSettled: (current) => writeback.settled(current.id),
      writebackOptions: () => ({ dryRun: false, sharedCounts: false }),
      trackable: () => true,
      pulls: () => [],
      accept: () => move('done', false),
      // As main.ts sends the rework: going on from review, then the comments since the handover.
      reopen: async (current, step) => {
        if (chat.some((message) => message.ref === step.ref)) return true
        if (tasks.get(current.id)?.status === 'review') move('running')
        if (step.kind !== 'rework') return false
        try {
          const delivery = await updates.send({ kind: 'task', id: current.id }, step.requestId, Number.MAX_SAFE_INTEGER, { intro: reworkIntro(step.from, step.to), images: () => false })
          return delivery.state === 'submitted'
        } catch (error) {
          if (!(error instanceof Rejection && error.reason === 'source-no-new-comments')) throw error
        }
        chat.push({ ref: step.ref, text: 'alone' })
        return true
      }
    })
  })
  afterEach(async () => {
    await fixes.close(); await updates.close(); writeback.close()
    events.close(); updateStore.close(); writebackStore.close(); tasks.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('hands over, reworks a bug sent back with what QA said, hands over again, and accepts it once QA closes it', async () => {
    // Delivered: in review, handed to QA by the test rule, and that read as the handover.
    await delivered()
    expect(tasks.get(task.id)?.status).toBe('review')
    expect(moves).toEqual(['resolve'])
    await round()
    expect(fixStore.get(runId)).toMatchObject({ state: 'ready', cycle: 1, handoff: { status: 'Resolved', ownership: 'other' } })

    // QA sends it back with a comment; the task goes round again with it, once.
    issue = { ...issue, status: 'Reopened', statusCategory: 'doing', assignees: [me] }
    clock += 1000
    tracker.push({ id: 'c-qa', author: 'QA', authorId: 'qa', createdAt: clock, updatedAt: null, url: 'https://example.test/D-1#c-qa', markdown: 'Still broken on Safari', truncated: false })
    await round()
    expect(tasks.get(task.id)?.status).toBe('running')
    expect(chat).toHaveLength(1)
    expect(chat[0]?.text.startsWith(reworkIntro('Resolved', 'Reopened'))).toBe(true)
    expect(chat[0]?.text).toContain('Still broken on Safari')
    expect(chat[0]?.text).toContain('<untrusted-source')
    // Going on from review is no start: nothing is noted for it.
    expect(writeback.settled(task.id)).toBe(true)
    expect(fixStore.get(runId)).toMatchObject({ state: 'working', cycle: 2 })
    await fixes.tick()
    expect(chat).toHaveLength(1)

    // Its agent hands in anew: checked, delivered, in review and resolved for QA again.
    turn = 'idle'
    report = { text: 'Fixed Safari too.', updatedAt: Date.now() + 1000, outcome: 'delivered' }
    await delivered()
    expect(tasks.get(task.id)?.status).toBe('review')
    expect(moves).toEqual(['resolve', 'resolve'])
    await round()
    expect(fixStore.get(runId)).toMatchObject({ state: 'ready', cycle: 2, handoff: { status: 'Resolved' } })

    // QA closes it: accepted by core, and the rule for an accepted task never runs.
    issue = { ...issue, status: 'Closed', statusCategory: 'done', assignees: [qa] }
    await round()
    expect(tasks.get(task.id)?.status).toBe('done')
    expect(fixStore.get(runId)).toMatchObject({ settled: { cause: 'done', status: 'Closed' } })
    expect(writeback.settled(task.id)).toBe(true)
    expect(writebackStore.ruleWrites({ kind: 'task', id: task.id }).filter((write) => write.trigger === 'done')).toEqual([])
    expect(moves).toEqual(['resolve', 'resolve'])
    expect(events.list(runId).map((event) => event.kind)).toEqual(['handoff-facts', 'issue-returned', 'rework-started', 'handoff-facts', 'auto-accepted', 'observation-ended'])
  })
})
