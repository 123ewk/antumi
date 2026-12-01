import { randomUUID } from 'node:crypto'
import type { SourceReport, SourceRunQuestion, SourceUpdateTarget, SourceWrite, TaskSource, WritebackOptions } from '@antumi/protocol'
import { Rejection } from './rejection'
import { QUESTIONS_PER_CYCLE, REPLY_WINDOW_MS } from './source-question'
import { QUESTION_STATE, type SourceQuestion, type SourceQuestionStore } from './source-question-store'
import { SOURCE_RUN_EVENT, type SourceRunEvents } from './source-run-events'
import type { QuestionRequest } from './source-writeback'

// An automatic run's questions on its issue, from the report that asks to the reply that takes it
// on (docs/SOURCE-AUTO-INVESTIGATION.md, 在事项上提问). Both stages' services ask it where their run
// stands and do what the answer says; the question's own steps (posting, waiting, expiring) are here.

export type QuestionStage = 'analysis' | 'execution'
// The run a question is for: where its comments are watched, and the report that asks.
export type QuestionSubject = { runId: string; stage: QuestionStage; target: SourceUpdateTarget; source: TaskSource; report: SourceReport & { question: string } }
export type QuestionState =
  | { kind: 'asking' }
  | { kind: 'waiting'; question: SourceQuestion }
  | { kind: 'unasked'; reason: string }
  | { kind: 'expired'; question: SourceQuestion }
  | { kind: 'cancelled'; question: SourceQuestion }

type Deps = {
  options(provider: string, instance: string): WritebackOptions
  ask(target: SourceUpdateTarget, request: QuestionRequest): Promise<SourceWrite>
  write(id: string): SourceWrite | undefined
  events?: SourceRunEvents
  // Something a run waits on moved: the services look again.
  changed(): void
}

// A run's first pass; rework (a later stage of the plan) starts another.
const CYCLE = 1
// Tries at reading the issue before a question that could not be posted is given up on.
const ASK_TRIES = 3

export class SourceQuestionLoop {
  private readonly asking = new Set<string>()
  private readonly failures = new Map<string, number>()
  constructor(private readonly store: SourceQuestionStore, private readonly deps: Deps, private readonly now: () => number = Date.now) {}

  // Whether the source asks on the issue at all; off, a run that needs input waits for the user as before.
  wanted(provider: string, instance: string): boolean {
    return this.deps.options(provider, instance).askOnIssue === true
  }

  // Whether this report already asked, whatever came of it: one report asks once.
  handled(runId: string, stage: QuestionStage, reportAt: number): boolean {
    return !!this.store.forReport(runId, stage, reportAt)
  }

  // Where asking this report stands, starting it where it has not been.
  state(subject: QuestionSubject): QuestionState {
    const question = this.store.forReport(subject.runId, subject.stage, subject.report.updatedAt) ?? this.open(subject)
    return this.stateOf(question)
  }

  // The latest question of a run in a stage, as the run shows it.
  view(runId: string, stage: QuestionStage): SourceRunQuestion | undefined {
    const question = this.store.forRun(runId).find((each) => each.stage === stage && each.posted)
    if (!question) return undefined
    return {
      state: question.state, askedAt: question.askedAt, deadline: question.deadline,
      mentions: question.mentions.map(({ id, name }) => ({ id, name })), url: question.url,
      ...(question.unattributed ? { unattributed: true } : {})
    }
  }

  // The user took the run over, or it ended: its open questions are no longer waited on. A reply
  // that comes still syncs, and goes to the agent only as the user sends it.
  cancel(runId: string, reason: string): void {
    for (const question of this.store.forRun(runId)) {
      if (question.state !== QUESTION_STATE.asked) continue
      this.save({ ...question, state: QUESTION_STATE.cancelled, reason })
      this.event(question, SOURCE_RUN_EVENT.questionCancelled, { reason })
    }
  }

  private open(subject: QuestionSubject): SourceQuestion {
    const at = this.now()
    const question: SourceQuestion = {
      id: randomUUID(), runId: subject.runId, stage: subject.stage, target: subject.target, source: subject.source, cycle: CYCLE,
      reportAt: subject.report.updatedAt, text: subject.report.question, writeId: randomUUID(), requestId: randomUUID(),
      state: QUESTION_STATE.asked, reason: null, posted: false, commentId: null, url: null,
      askedAt: at, deadline: at + REPLY_WINDOW_MS, reporter: null, mentions: [], updatedAt: at
    }
    // The fourth is kept as not asked, so the run is told once.
    if (this.store.posted(subject.runId, CYCLE) >= QUESTIONS_PER_CYCLE) {
      const capped = this.save({ ...question, state: QUESTION_STATE.cancelled, reason: `这一轮已经在事项上问过 ${QUESTIONS_PER_CYCLE} 次，不再提问` })
      this.event(capped, SOURCE_RUN_EVENT.questionNotAsked, { reason: capped.reason })
      return capped
    }
    return this.save(question)
  }

  private stateOf(question: SourceQuestion): QuestionState {
    if (question.state === QUESTION_STATE.expired) return { kind: 'expired', question }
    if (question.state === QUESTION_STATE.cancelled) return question.posted ? { kind: 'cancelled', question } : { kind: 'unasked', reason: question.reason ?? '没有在事项上提问' }
    if (question.state !== QUESTION_STATE.asked) return { kind: 'cancelled', question }
    if (!question.posted) {
      const write = this.deps.write(question.writeId)
      if (!write || write.state === 'pending') { this.post(question); return { kind: 'asking' } }
      return this.stateOf(this.settle(question, write))
    }
    if (this.now() >= question.deadline) return { kind: 'expired', question: this.expire(question) }
    return { kind: 'waiting', question }
  }

  // Posts the question in the background; the services hear once it is out, or not.
  private post(question: SourceQuestion): void {
    if (this.asking.has(question.id)) return
    this.asking.add(question.id)
    void this.deps.ask(question.target, {
      writeId: question.writeId, text: question.text,
      posting: ({ mentions, reporter, viewer }) => {
        const current = this.store.get(question.id) ?? question
        this.save({ ...current, mentions, reporter, ...(viewer ? { viewerId: viewer.id } : {}) })
      }
    }).then((write) => {
      this.failures.delete(question.id)
      const current = this.store.get(question.id)
      if (current?.state === QUESTION_STATE.asked && !current.posted) this.settle(current, write)
    }, (error: unknown) => {
      const current = this.store.get(question.id)
      if (current?.state !== QUESTION_STATE.asked || current.posted) return
      const tries = (this.failures.get(question.id) ?? 0) + 1
      this.failures.set(question.id, tries)
      // Gone, or tried enough: the next look tells the run it was not asked.
      if ((error instanceof Rejection && error.reason === 'source-none') || tries >= ASK_TRIES) {
        this.failures.delete(question.id)
        const reason = `没能在事项上提问：${error instanceof Error ? error.message : String(error)}`
        this.save({ ...current, state: QUESTION_STATE.cancelled, reason })
        this.event(current, SOURCE_RUN_EVENT.questionNotAsked, { reason })
      }
    }).catch((error: unknown) => console.error('[antumi-core] asking on an issue failed:', error))
      .finally(() => { this.asking.delete(question.id); this.deps.changed() })
  }

  // What the post's record says of a question not yet known to have gone.
  private settle(question: SourceQuestion, write: SourceWrite): SourceQuestion {
    if (write.state === 'sent' || write.state === 'uncertain') {
      const sent = write.state === 'sent'
      const posted = this.save({ ...question, posted: true, commentId: sent ? write.result : null, url: sent ? write.url : null })
      this.event(posted, SOURCE_RUN_EVENT.questionAsked, { writeId: write.id, mentions: posted.mentions, ...(sent ? { commentId: write.result, url: write.url } : { uncertain: true }) })
      return posted
    }
    if (write.state === 'pending') return question
    const reason = write.reason ?? '没有在事项上提问'
    const dropped = this.save({ ...question, state: QUESTION_STATE.cancelled, reason })
    this.event(dropped, SOURCE_RUN_EVENT.questionNotAsked, { writeId: write.id, reason, ...(write.planned ? { planned: write.detail } : {}) })
    return dropped
  }

  private expire(question: SourceQuestion): SourceQuestion {
    const expired = this.save({ ...question, state: QUESTION_STATE.expired })
    this.event(expired, SOURCE_RUN_EVENT.questionExpired, {})
    return expired
  }

  private save(question: SourceQuestion): SourceQuestion {
    return this.store.save({ ...question, updatedAt: this.now() })
  }

  // The history beside the question: failing to write it never holds up what it records.
  private event(question: SourceQuestion, kind: string, detail: Record<string, unknown>): void {
    try { this.deps.events?.append(question.runId, kind, { stage: question.stage, questionId: question.id, ...detail }, this.now()) }
    catch (error) { console.error('[antumi-core] recording a source run event failed:', error) }
  }
}
