import { sourceRunStop, type AutoInvestigationRun, type SourceRunStop } from '@antumi/protocol'
import type { Notice } from './attention'
import { t } from './i18n'
import { inboxKey } from './source-inboxes'

// What a stop for the issue's change says, by its cause. One a newer core gives that this one does
// not know reads as the core's own message.
export function sourceRunStopText(stop: SourceRunStop, message: string | null): string {
  if (stop.cause === 'done') return t('SourceRunStop.done')
  if (stop.cause === 'reassigned' && stop.assignee) return t('SourceRunStop.reassigned', { assignee: stop.assignee })
  return message || t('SourceRunStop.other')
}

// The notification for a run waiting on the user after such a stop, with a key that is the same
// however often core tells of the run while it waits, so it is told once.
export function runStopNotice(run: AutoInvestigationRun): { key: string; notice: Notice } | null {
  const stop = sourceRunStop(run)
  if (!stop) return null
  const message = run.fix?.state === 'waiting-user' && run.fix.stop ? run.fix.message : run.message
  const target = run.fix?.taskId ? { kind: 'task' as const, id: run.fix.taskId }
    : run.conversationId ? { kind: 'conversation' as const, id: run.conversationId } : { kind: 'inbox' as const, key: inboxKey(run) }
  return { key: `${run.id}:${stop.at}`, notice: { title: t('SourceRunStop.notice'), body: `${run.key} ${run.title} · ${sourceRunStopText(stop, message)}`, target } }
}
