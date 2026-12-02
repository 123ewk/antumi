import { describe, expect, it } from 'vitest'
import type { PullRequestCheck, PullRequestLink, PullRequestReview, SourceTransitions } from '@antumi/protocol'
import { PULL_HANDBACKS, REWORK_CYCLES, decide, handoffFacts, type ReworkInput } from './source-rework'

const me = { id: 'me', name: 'Me' }
const qa = { id: 'qa', name: 'QA' }
const facts = (status: string, statusCategory: SourceTransitions['statusCategory'], assignees = [me]): SourceTransitions =>
  ({ status, statusCategory, options: [], viewer: me, assignees })
const at = (status: string, statusCategory: SourceTransitions['statusCategory'], assignees = [me]) => handoffFacts(facts(status, statusCategory, assignees), 1)
const pull = (state: 'open' | 'merged' | 'closed', checks: PullRequestCheck[] = [], reviews: PullRequestReview[] = [], number = 7): PullRequestLink => ({
  taskId: 't', repoPath: '/repo', repo: { host: 'github', owner: 'o', name: 'r' }, number, url: `https://github.com/o/r/pull/${number}`, headBranch: 'fix', base: 'main',
  status: { state, draft: false, title: 'Fix', headSha: 'sha1', base: 'main', mergeable: 'mergeable', checks, reviews, comments: [], mergedAt: null, updatedAt: 1 },
  problem: null, fetchedAt: 1, refreshing: false
})
const check = (id: string, state: PullRequestCheck['state']): PullRequestCheck => ({ id, name: id, state, url: null, completedAt: null })
const review = (id: string, author: string, state: PullRequestReview['state'], submittedAt = 1): PullRequestReview => ({ id, author, state, body: '', submittedAt })
const input = (patch: Partial<ReworkInput>): ReworkInput => ({
  handoff: at('Resolved', 'done', [qa]), now: undefined, last: undefined, pulls: [], cycle: 1,
  handbacks: { counts: {}, checks: [], reviews: [] }, sharedCounts: false, ...patch
})

describe('decide', () => {
  it.each<[string, Partial<ReworkInput>, unknown]>([
    ['nothing read this round, no pull request', {}, { kind: 'none' }],
    ['the issue could not be read: nothing at all, a merged PR included', { now: null, pulls: [pull('merged')] }, { kind: 'none' }],
    ['unchanged', { now: facts('Resolved', 'done', [qa]) }, { kind: 'none' }],
    ['sent back and to me', { now: facts('Reopened', 'doing') }, { kind: 'rework', from: 'Resolved', to: 'Reopened' }],
    ['doing back to todo, mine all along', { handoff: at('In Test', 'doing'), now: facts('Open', 'todo') }, { kind: 'rework', from: 'In Test', to: 'Open' }],
    ['back to me in the same kind of status', { handoff: at('In Test', 'doing', [qa]), now: facts('In Test', 'doing') }, { kind: 'rework', from: 'In Test', to: 'In Test' }],
    ['back to me from no one', { handoff: at('In Test', 'doing', []), now: facts('Fixing', 'doing') }, { kind: 'rework', from: 'In Test', to: 'Fixing' }],
    ['handed back as done to me: closed, not sent back', { handoff: at('In Test', 'doing', [qa]), now: facts('Closed', 'done') }, { kind: 'accept', cause: 'done', status: 'Closed', assignee: 'Me' }],
    ['sent back but to someone else', { now: facts('Reopened', 'doing', [qa]) }, { kind: 'noted', from: 'Resolved', to: 'Reopened', assignee: 'QA' }],
    ['sent back to someone else, told already', { now: facts('Reopened', 'doing', [qa]), last: at('Reopened', 'doing', [qa]) }, { kind: 'none' }],
    ['moved within done to another done status', { now: facts('Closed', 'done', [qa]) }, { kind: 'accept', cause: 'done', status: 'Closed', assignee: 'QA' }],
    ['done by someone, handed over not done', { handoff: at('In Test', 'doing', [qa]), now: facts('Verified', 'done', [qa]) }, { kind: 'accept', cause: 'done', status: 'Verified', assignee: 'QA' }],
    ['moved within the same kind of status', { handoff: at('In Test', 'doing', [qa]), now: facts('Verifying', 'doing', [qa]) }, { kind: 'moved', from: 'In Test', to: 'Verifying' }],
    ['moved within the same kind, told already', { handoff: at('In Test', 'doing', [qa]), now: facts('Verifying', 'doing', [qa]), last: at('Verifying', 'doing', [qa]) }, { kind: 'none' }],
    ['reassigned, status kept', { handoff: at('In Review', 'doing'), now: facts('In Review', 'doing', [qa]) }, { kind: 'end', cause: 'reassigned', assignee: 'QA' }],
    ['reassigned onward among others: still not mine, nothing ends', { handoff: at('In Test', 'doing', [qa]), now: facts('In Test', 'doing', [{ id: 'qa2', name: 'QA2' }]) }, { kind: 'none' }],
    ['a status of no known kind is never back', { handoff: at('In Test', 'doing', [qa]), now: facts('Limbo', 'unknown', [qa]) }, { kind: 'none' }],
    ['no handover facts: the issue says nothing', { handoff: undefined, now: facts('Reopened', 'doing') }, { kind: 'none' }],
    ['every pull request merged', { pulls: [pull('merged'), { ...pull('merged'), repoPath: '/web' }] }, { kind: 'accept', cause: 'merged' }],
    ['one of two merged', { pulls: [pull('merged'), { ...pull('open'), repoPath: '/web' }] }, { kind: 'none' }]
  ])('%s', (_name, patch, verdict) => {
    expect(decide(input(patch))).toEqual(verdict)
  })

  it('takes an issue shared with others as the user\'s only where the source says so', () => {
    const shared = facts('Reopened', 'doing', [me, qa])
    expect(decide(input({ now: shared }))).toMatchObject({ kind: 'noted' })
    expect(decide(input({ now: shared, sharedCounts: true }))).toMatchObject({ kind: 'rework' })
    // Shared at the handover and not counted: back with the user alone is sent back.
    expect(decide(input({ handoff: at('In Test', 'doing', [me, qa]), now: facts('In Test', 'doing') }))).toMatchObject({ kind: 'rework' })
    expect(decide(input({ handoff: at('In Test', 'doing', [me, qa]), now: facts('In Test', 'doing'), sharedCounts: true }))).toEqual({ kind: 'none' })
  })

  it('does not take an unknown owner at the handover as someone else', () => {
    expect(decide(input({ handoff: { ...at('In Test', 'doing'), ownership: 'unknown' }, now: facts('In Test', 'doing') }))).toEqual({ kind: 'none' })
  })

  it('hands the user a task sent back once its cycles are spent', () => {
    expect(decide(input({ now: facts('Reopened', 'doing'), cycle: REWORK_CYCLES - 1 }))).toMatchObject({ kind: 'rework' })
    expect(decide(input({ now: facts('Reopened', 'doing'), cycle: REWORK_CYCLES }))).toMatchObject({ kind: 'escalate', cause: 'cycle-limit' })
  })

  it('hands back failed checks once the head\'s checks are done, each failure once', () => {
    const failing = pull('open', [check('ci', 'failure'), check('lint', 'success')])
    expect(decide(input({ pulls: [pull('open', [check('ci', 'failure'), check('e2e', 'running')])] }))).toEqual({ kind: 'none' })
    expect(decide(input({ pulls: [failing] }))).toEqual({ kind: 'hand-back', repoPath: '/repo', number: 7, handoff: 'checks', ids: ['ci'], keys: ['sha1:ci'] })
    expect(decide(input({ pulls: [failing], handbacks: { counts: { '/repo#7': 1 }, checks: ['sha1:ci'], reviews: [] } }))).toEqual({ kind: 'none' })
    // The same check failing on a new head is a new failure.
    const again = pull('open', [check('ci', 'failure')])
    if (again.status) again.status.headSha = 'sha2'
    expect(decide(input({ pulls: [again], handbacks: { counts: { '/repo#7': 1 }, checks: ['sha1:ci'], reviews: [] } }))).toMatchObject({ kind: 'hand-back', keys: ['sha2:ci'] })
  })

  it('hands back only reviews that ask for changes and are still the reviewer\'s word', () => {
    expect(decide(input({ pulls: [pull('open', [], [review('r1', 'ann', 'commented')])] }))).toEqual({ kind: 'none' })
    expect(decide(input({ pulls: [pull('open', [], [review('r1', 'ann', 'changes_requested', 1), review('r2', 'ann', 'approved', 2)])] }))).toEqual({ kind: 'none' })
    expect(decide(input({ pulls: [pull('open', [], [review('r1', 'ann', 'changes_requested', 1), review('r2', 'ann', 'commented', 2)])] })))
      .toEqual({ kind: 'hand-back', repoPath: '/repo', number: 7, handoff: 'reviews', ids: ['r1'], keys: ['r1'] })
    expect(decide(input({ pulls: [pull('open', [], [review('r1', 'ann', 'changes_requested')])], handbacks: { counts: {}, checks: [], reviews: ['r1'] } }))).toEqual({ kind: 'none' })
  })

  it('hands the user a pull request handed back as often as it may be', () => {
    const failing = pull('open', [check('ci', 'failure')])
    expect(decide(input({ pulls: [failing], handbacks: { counts: { '/repo#7': PULL_HANDBACKS - 1 }, checks: [], reviews: [] } }))).toMatchObject({ kind: 'hand-back' })
    expect(decide(input({ pulls: [failing], handbacks: { counts: { '/repo#7': PULL_HANDBACKS }, checks: [], reviews: [] } }))).toMatchObject({ kind: 'escalate', cause: 'pull-limit' })
  })

  it('puts the issue first: sent back wins over a pull request to hand back', () => {
    expect(decide(input({ now: facts('Reopened', 'doing'), pulls: [pull('open', [check('ci', 'failure')])] }))).toMatchObject({ kind: 'rework' })
    expect(decide(input({ now: facts('Reopened', 'doing', [qa]), pulls: [pull('open', [check('ci', 'failure')])] }))).toMatchObject({ kind: 'noted' })
  })
})
