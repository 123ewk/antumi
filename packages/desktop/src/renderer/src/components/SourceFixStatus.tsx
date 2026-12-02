import { useEffect, useState } from 'react'
import { SOURCE_RUN_STOPPED, type AutoInvestigationRun, type SourceFixInfo } from '@antumi/protocol'
import { selectTask, useCore } from '../core-store'
import { t } from '../i18n'
import { SourceRunStopNotice } from './SourceRunStop'
import { AnalysisQuestion, SourceQuestionNotice } from './SourceQuestion'
import { fixStateText, reworkFacts, settledText } from '../source-automation'

// runId: the run the task belongs to, so a stop for the issue's change can be gone on from here.
export function SourceFixStatus({ info, showTaskLink = true, runId, onContinued }: { info: SourceFixInfo; showTaskLink?: boolean; runId?: string; onContinued?: (run: AutoInvestigationRun) => void }) {
  const stop = runId && info.state === 'waiting-user' ? info.stop : undefined
  // Waiting on a reply to what it asked on the issue: told as such, not as needing the user.
  const asked = info.state === 'waiting-user' && !stop && info.question?.state === 'asked' ? info.question : undefined
  // No longer followed in review: why, in place of the message that said so.
  const settled = info.state === 'ready' && info.settled ? info.settled : undefined
  return <div className="auto-investigation-summary source-fix-status" role="status">
    {!asked && <span>{fixStateText(info)}</span>}
    {reworkFacts(info).map((fact) => <span key={fact} className="source-fix-rework">{fact}</span>)}
    {stop && runId ? <SourceRunStopNotice runId={runId} stop={stop} message={info.message} onContinued={onContinued} />
      : asked ? <SourceQuestionNotice question={asked} />
      : settled ? <span className="source-fix-message" data-attention={settled.attention || undefined}>{settledText(settled, info.message)}</span>
      : info.message && <span className="source-fix-message">{info.message}</span>}
    {showTaskLink && info.taskId && <button type="button" className="link-button" onClick={() => selectTask(info.taskId)}>{t('SourceFix.openTask')}</button>}
    {info.urls.map((url) => <a key={url} href={url} target="_blank" rel="noreferrer">{url}</a>)}
  </div>
}

// An analysis stopped for the issue's change, with the way on; nothing for any other state.
export function AnalysisStop({ run, onContinued }: { run: AutoInvestigationRun; onContinued?: (run: AutoInvestigationRun) => void }) {
  if (run.status !== 'waiting-user' || run.reason !== SOURCE_RUN_STOPPED || !run.stop) return null
  return <SourceRunStopNotice runId={run.id} stop={run.stop} message={run.message} onContinued={onContinued} />
}

// The automatic run of a conversation or of the task it became: where its task is, and a stop for
// the issue's change in either stage. A core without source-run-reconcile tells of the task alone.
export function ConversationSourceFix({ id, showTaskLink }: { id: string; showTaskLink?: boolean }) {
  const rpc = useCore((state) => state.rpc)
  const [info, setInfo] = useState<SourceFixInfo | null>(null)
  const [run, setRun] = useState<AutoInvestigationRun | null>(null)
  useEffect(() => {
    setInfo(null); setRun(null)
    if (!rpc?.features.includes('source-auto-fix')) return
    let live = true
    const whole = rpc.features.includes('source-run-reconcile')
    if (whole) void rpc.call('sources.autoInvestigation', { id }).then((value) => { if (live) { setRun(value); setInfo(value?.fix ?? null) } }, () => {})
    else void rpc.call('sources.fix', { id }).then((value) => { if (live) setInfo(value) }, () => {})
    const unsubscribe = rpc.on('sources.autoInvestigationChanged', ({ run }) => {
      if (run?.id !== id) return
      if (whole) setRun(run)
      if (run.fix) setInfo(run.fix)
    })
    return () => { live = false; unsubscribe() }
  }, [rpc, id])
  const continued = (next: AutoInvestigationRun) => { setRun(next); if (next.fix) setInfo(next.fix) }
  return <>
    {run && <AnalysisStop run={run} onContinued={continued} />}
    {run && <AnalysisQuestion run={run} />}
    {info && <SourceFixStatus info={info} showTaskLink={showTaskLink} runId={run ? id : undefined} onContinued={continued} />}
  </>
}
