import { SOURCE_RUN_AWAITING_REPLY, type AutoInvestigationRun, type SourceFixInfo, type SourceFixSettled, type Task } from '@antumi/protocol'
import { t } from './i18n'

// The inbox's view of automatic runs by where they stand (docs/SOURCE-AUTO-INVESTIGATION.md):
// at work, waiting on a reply on the issue, waiting on the user, and handed over. A run the user
// took over, one that never became anything, or an analysis that only gave its conclusion (no task
// was handed over) is no longer automatic and is left out.
export const AUTOMATION_GROUPS = ['working', 'awaiting', 'attention', 'handed'] as const
export type AutomationGroup = typeof AUTOMATION_GROUPS[number]

const FIX_WORKING = new Set(['queued', 'preparing', 'working', 'checking', 'opening-pr'])
const RUN_WORKING = new Set(['queued', 'preparing', 'running', 'retry-wait'])
const awaitsReply = (fix: SourceFixInfo) => fix.state === 'waiting-user' && !fix.stop && fix.question?.state === 'asked'

export type TaskAlertKind = 'reply' | 'attention' | 'awaiting-reply'
// What a task's waiting agent badge says: a task stopped by reconcile waits on the user to go on,
// one that asked on its issue waits on someone else, any other waits on the user's reply.
export function taskAlertKind(task: Pick<Task, 'awaitingInput'>, fix?: SourceFixInfo | null): TaskAlertKind | null {
  if (!task.awaitingInput) return null
  if (fix?.state === 'waiting-user' && fix.stop) return 'attention'
  return fix && awaitsReply(fix) ? 'awaiting-reply' : 'reply'
}

export function automationGroup(run: AutoInvestigationRun): AutomationGroup | null {
  const fix = run.fix
  // Once a task is opened, it is what the run stands at.
  if (fix && fix.state !== 'skipped') {
    if (fix.state === 'handed-over') return null
    if (FIX_WORKING.has(fix.state)) return 'working'
    if (awaitsReply(fix)) return 'awaiting'
    if (fix.state === 'waiting-user' || fix.state === 'failed') return 'attention'
    return fix.settled?.attention ? 'attention' : 'handed'
  }
  if (RUN_WORKING.has(run.status)) return 'working'
  if (run.status === 'waiting-user') return run.reason === SOURCE_RUN_AWAITING_REPLY ? 'awaiting' : 'attention'
  return run.status === 'failed' ? 'attention' : null
}

// Each group's runs, the latest change first.
export function automationGroups(runs: readonly AutoInvestigationRun[]): Record<AutomationGroup, AutoInvestigationRun[]> {
  const groups: Record<AutomationGroup, AutoInvestigationRun[]> = { working: [], awaiting: [], attention: [], handed: [] }
  for (const run of [...runs].sort((a, b) => b.updatedAt - a.updatedAt)) {
    const group = automationGroup(run)
    if (group) groups[group].push(run)
  }
  return groups
}

// Why core no longer follows a task in review, by its cause; one a newer core gives that this
// one does not know reads as the core's own message.
export function settledText(settled: SourceFixSettled, message: string | null): string {
  if (settled.cause === 'done') return settled.assignee ? t('SourceRework.acceptedDoneBy', { status: settled.status ?? '', assignee: settled.assignee }) : t('SourceRework.acceptedDone', { status: settled.status ?? '' })
  if (settled.cause === 'merged') return t('SourceRework.acceptedMerged')
  if (settled.cause === 'reassigned') return t('SourceRework.reassigned', { assignee: settled.assignee ?? '' })
  if (settled.cause === 'cycle-limit') return t('SourceRework.cycleLimit')
  if (settled.cause === 'pull-limit') return t('SourceRework.pullLimit')
  if (settled.cause === 'expired') return t('SourceRework.expired')
  return message || t('SourceRework.settled')
}

const ACCEPTED = new Set(['done', 'merged'])
// What a task's state reads as: one core accepted for the user is no longer awaiting acceptance.
export function fixStateText(info: SourceFixInfo): string {
  if (info.state === 'ready' && info.settled && ACCEPTED.has(info.settled.cause)) return t('SourceRework.accepted')
  return t(`SourceFix.state.${info.state}`)
}

// What went on after the handover, beside the state: the round the task is in, the latest time it
// was sent back, and how often a pull request's feedback went back to its agent.
export function reworkFacts(info: SourceFixInfo): string[] {
  return [
    info.cycle && info.cycle > 1 ? t('SourceRework.cycle', { cycle: info.cycle }) : null,
    info.returned ? t('SourceRework.returned', { from: info.returned.from, to: info.returned.to }) : null,
    info.handbacks ? t('SourceRework.handbacks', { count: info.handbacks }) : null
  ].filter((fact) => fact !== null)
}

// Told once, by its time: what core did on its own that the user should hear of, a task taken
// back out of review to rework or to answer its pull request's feedback included.
const TITLES: Record<string, () => string> = {
  'returned': () => t('SourceRework.reworkNotice'), 'handed-back': () => t('SourceRework.handedBackNotice'), 'review-noted': () => t('SourceRework.reviewNotedNotice'),
  'returned-elsewhere': () => t('SourceRework.returnedElsewhereNotice'), 'accepted': () => t('SourceRework.acceptedNotice')
}
export function reworkNotice(run: AutoInvestigationRun): { key: string; at: number; title: string; body: string } | null {
  const fix = run.fix
  const notice = fix?.notice
  if (!fix || !notice || (notice.kind !== 'settled' && !TITLES[notice.kind])) return null
  const text = (notice.kind === 'accepted' || notice.kind === 'settled') && fix.settled ? settledText(fix.settled, notice.message) : notice.message
  const title = TITLES[notice.kind]?.() ?? (fix.settled?.attention ? t('SourceRework.attentionNotice') : t('SourceRework.endedNotice'))
  return { key: `${run.id}:rework:${notice.at}`, at: notice.at, title, body: `${run.key} ${run.title} · ${text}` }
}

// What of core's own moves the user has been told of, kept across launches (by key, and the time
// before which nothing is told, so a first launch does not tell all that came before it).
export type ReworkTold = { since: number; keys: readonly string[] }
export const REWORK_TOLD_MAX = 500
// The notices among these runs not told yet.
export function untoldReworkNotices(runs: readonly AutoInvestigationRun[], told: ReworkTold): NonNullable<ReturnType<typeof reworkNotice>>[] {
  const keys = new Set(told.keys)
  return runs.flatMap((run) => {
    const notice = reworkNotice(run)
    return notice && notice.at >= told.since && !keys.has(notice.key) ? [notice] : []
  })
}
