import { z } from 'zod'
import { ISSUE_STATUS_CATEGORIES, SourceOwnership, sourceOwnership, type PullRequestLink, type SourceTransitions } from '@antumi/protocol'
import { assigneeNames } from './source-run-reconcile'

// What follows a task handed over from an automatic run (docs/SOURCE-AUTO-INVESTIGATION.md, 交接之后):
// the issue as it was once handed over, and the decision against the issue and its pull requests now.

export const HandoffFacts = z.object({
  status: z.string().max(100),
  statusCategory: z.enum(ISSUE_STATUS_CATEGORIES),
  ownership: SourceOwnership,
  assigneeIds: z.array(z.string().max(500)).max(50),
  at: z.number()
})
export type HandoffFacts = z.infer<typeof HandoffFacts>

export const handoffFacts = (facts: SourceTransitions, at: number): HandoffFacts => ({
  status: facts.status,
  statusCategory: facts.statusCategory,
  ownership: sourceOwnership(facts),
  assigneeIds: (facts.assignees ?? []).map((assignee) => assignee.id),
  at
})

// Fixed rather than settings, as the question loop's are: a task goes round at most this often.
export const REWORK_CYCLES = 3
export const PULL_HANDBACKS = 3

// What was handed back to the agent from pull requests already: how often per pull request (by
// repo and number), each failed check by the head it failed on, and each review by its id.
export type PullHandbacks = { counts: Record<string, number>; checks: readonly string[]; reviews: readonly string[] }

export type ReworkInput = {
  handoff: HandoffFacts | undefined
  // undefined: not read this round; null: read and failed.
  now: SourceTransitions | null | undefined
  // The issue as the last round saw it, so a change only told of is told once.
  last: HandoffFacts | undefined
  pulls: readonly PullRequestLink[]
  cycle: number
  handbacks: PullHandbacks
  // The source counts an issue shared with others as the user's.
  sharedCounts: boolean
}

export type ReworkVerdict =
  | { kind: 'none' }
  // Moved within the same kind of status, whose it is unchanged: forward or back cannot be told.
  | { kind: 'moved'; from: string; to: string }
  // Sent back, but to someone else.
  | { kind: 'noted'; from: string; to: string; assignee: string }
  | { kind: 'rework'; from: string; to: string }
  | { kind: 'accept'; cause: 'done'; status: string; assignee: string }
  | { kind: 'accept'; cause: 'merged' }
  | { kind: 'end'; cause: 'reassigned'; assignee: string }
  | { kind: 'hand-back'; repoPath: string; number: number; handoff: 'checks' | 'reviews'; ids: string[]; keys: string[] }
  | { kind: 'escalate'; cause: 'cycle-limit' | 'pull-limit'; message: string }

const RANK = { todo: 0, doing: 1, done: 2 } as const
const rank = (category: HandoffFacts['statusCategory']) => (category === 'unknown' ? null : RANK[category])
// Back: to a kind of status before the one it was handed over at; a kind not known is never that.
function compare(handoff: HandoffFacts, now: SourceTransitions) {
  const after = handoffFacts(now, handoff.at)
  const from = rank(handoff.statusCategory)
  const to = rank(after.statusCategory)
  return { before: handoff, after, back: from !== null && to !== null && to < from }
}
export const pullKey = (link: Pick<PullRequestLink, 'repoPath' | 'number'>) => `${link.repoPath}#${link.number}`
const names = (facts: SourceTransitions) => assigneeNames((facts.assignees ?? []).map((each) => each.name.trim() || each.id))
const same = (a: HandoffFacts | undefined, b: HandoffFacts) => !!a && a.status === b.status && a.statusCategory === b.statusCategory &&
  a.ownership === b.ownership && a.assigneeIds.join('\n') === b.assigneeIds.join('\n')

// Unsure is no reason to act: anything not plainly one of these leaves the task as it is.
export function decide({ handoff, now, last, pulls, cycle, handbacks, sharedCounts }: ReworkInput): ReworkVerdict {
  if (now === null) return { kind: 'none' }
  const mine = (ownership: HandoffFacts['ownership']) => ownership === 'sole' || (ownership === 'shared' && sharedCounts)
  const issue = handoff && now ? compare(handoff, now) : null
  if (issue && now) {
    const { before, after, back } = issue
    if (after.statusCategory === 'done' && (before.statusCategory !== 'done' || after.status !== before.status)) {
      return { kind: 'accept', cause: 'done', status: after.status, assignee: names(now) }
    }
    // Handed to someone else at the handover, back with the user now: QA sent it back.
    const returned = !mine(before.ownership) && before.ownership !== 'unknown' && mine(after.ownership) && after.statusCategory !== 'done'
    if ((back || returned) && mine(after.ownership)) {
      if (cycle >= REWORK_CYCLES) return { kind: 'escalate', cause: 'cycle-limit', message: `事项又被打回（「${before.status}」→「${after.status}」），已返工 ${REWORK_CYCLES} 轮，需要你处理` }
      return { kind: 'rework', from: before.status, to: after.status }
    }
    if (back && !same(last, after)) return { kind: 'noted', from: before.status, to: after.status, assignee: names(now) }
  }
  if (pulls.length > 0 && pulls.every((link) => link.status?.state === 'merged')) return { kind: 'accept', cause: 'merged' }
  if (issue && now && issue.before.ownership !== 'other' && issue.after.ownership === 'other' && !issue.back) {
    return { kind: 'end', cause: 'reassigned', assignee: names(now) }
  }
  const handBack = pullVerdict(pulls, handbacks)
  if (handBack) return handBack
  if (issue && issue.before.statusCategory === issue.after.statusCategory && issue.before.status !== issue.after.status &&
    issue.before.ownership === issue.after.ownership && !same(last, issue.after)) {
    return { kind: 'moved', from: issue.before.status, to: issue.after.status }
  }
  return { kind: 'none' }
}

// A pull request's failed checks once its head's are all done, or the reviews asking for changes
// that are each reviewer's latest word; never what was handed back before. Plain comments do not count.
function pullVerdict(pulls: readonly PullRequestLink[], handbacks: PullHandbacks): ReworkVerdict | null {
  for (const link of pulls) {
    const status = link.status
    if (status?.state !== 'open') continue
    const capped = (handbacks.counts[pullKey(link)] ?? 0) >= PULL_HANDBACKS
    const running = status.checks.some((check) => check.state === 'queued' || check.state === 'running')
    const failed = running ? [] : status.checks.filter((check) => check.state === 'failure' && !handbacks.checks.includes(`${status.headSha}:${check.id}`))
    const latest = new Map<string, (typeof status.reviews)[number]>()
    for (const review of [...status.reviews].sort((a, b) => a.submittedAt - b.submittedAt)) if (review.state !== 'commented') latest.set(review.author, review)
    const changes = [...latest.values()].filter((review) => review.state === 'changes_requested' && !handbacks.reviews.includes(review.id))
    if ((failed.length || changes.length) && capped) {
      return { kind: 'escalate', cause: 'pull-limit', message: `PR #${link.number} 已自动交回 Agent ${PULL_HANDBACKS} 次，仍有${failed.length ? '失败的检查' : '要求修改的评审'}，需要你处理` }
    }
    if (failed.length) return { kind: 'hand-back', repoPath: link.repoPath, number: link.number, handoff: 'checks', ids: failed.map((check) => check.id), keys: failed.map((check) => `${status.headSha}:${check.id}`) }
    if (changes.length) return { kind: 'hand-back', repoPath: link.repoPath, number: link.number, handoff: 'reviews', ids: changes.map((review) => review.id), keys: changes.map((review) => review.id) }
  }
  return null
}
