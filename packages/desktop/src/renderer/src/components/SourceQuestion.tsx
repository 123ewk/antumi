import type { ReactNode } from 'react'
import { SOURCE_RUN_AWAITING_REPLY, type AutoInvestigationRun, type SourceRunQuestion } from '@antumi/protocol'
import { t } from '../i18n'

// What a run asked on its issue while it waits for the answer: whom, and where the question is,
// first among the run's other links.
export function SourceQuestionNotice({ question, children }: { question: SourceRunQuestion; children?: ReactNode }) {
  const names = question.mentions.map((user) => user.name || user.id).join('、')
  return <div className="source-question">
    <p className="source-fix-reason">{names ? t('SourceQuestion.waiting', { names }) : t('SourceQuestion.waitingAnyone')}</p>
    {question.unattributed && <p className="source-fix-reason" data-attention>{t('SourceQuestion.unattributed')}</p>}
    {(question.url || children) && <div className="source-fix-actions">
      {question.url && <a className="link-button" href={question.url} target="_blank" rel="noreferrer">{t('SourceQuestion.view')}</a>}
      {children}
    </div>}
  </div>
}

// The question an analysis waits on, if it waits on one; nothing for any other state.
export function AnalysisQuestion({ run }: { run: AutoInvestigationRun }) {
  if (run.status !== 'waiting-user' || run.reason !== SOURCE_RUN_AWAITING_REPLY) return null
  return run.question?.state === 'asked' ? <SourceQuestionNotice question={run.question} /> : <div className="source-question"><p className="source-fix-reason">{t('SourceQuestion.asking')}</p></div>
}
