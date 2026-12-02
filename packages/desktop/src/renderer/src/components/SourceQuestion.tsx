import { SOURCE_RUN_AWAITING_REPLY, type AutoInvestigationRun, type SourceRunQuestion } from '@antumi/protocol'
import { t } from '../i18n'

// What a run asked on its issue while it waits for the answer: whom, and where the question is.
export function SourceQuestionNotice({ question }: { question: SourceRunQuestion }) {
  const names = question.mentions.map((user) => user.name || user.id).join('、')
  return <div className="source-question" role="status">
    <span>{names ? t('SourceQuestion.waiting', { names }) : t('SourceQuestion.waitingAnyone')}</span>
    {question.url && <a className="link-button" href={question.url} target="_blank" rel="noreferrer">{t('SourceQuestion.view')}</a>}
    {question.unattributed && <span className="muted">{t('SourceQuestion.unattributed')}</span>}
  </div>
}

// The question an analysis waits on, if it waits on one; nothing for any other state.
export function AnalysisQuestion({ run }: { run: AutoInvestigationRun }) {
  if (run.status !== 'waiting-user' || run.reason !== SOURCE_RUN_AWAITING_REPLY) return null
  return run.question?.state === 'asked' ? <SourceQuestionNotice question={run.question} /> : <div className="source-question" role="status">{t('SourceQuestion.asking')}</div>
}
