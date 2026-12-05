import { useId, useMemo } from 'react'
import type { AgentProfile, AgentWork as Work } from '@antumi/protocol'
import { setRoutinesOpen, useCore } from '../core-store'
import { t } from '../i18n'
import { pausedText, scheduleText } from '../routines'
import { useNow } from '../usage-format'
import { Group, RunRow } from './AgentWork'
import './agent-work.css'

// The routines that run a saved agent and how their latest runs went, on its own page: what it is
// doing on a schedule. They are made and edited on the routines page, which each row opens; the
// patrol switch is in its configuration.
export function AgentRoutines({ profile, work }: { profile: AgentProfile; work: Work | null }) {
  const headingId = useId()
  const now = useNow(60_000)
  const all = useCore((state) => state.routines)
  const routines = useMemo(() => all.filter((routine) => routine.target.kind === 'profile' && routine.target.profileId === profile.id), [all, profile.id])
  const runs = work?.runs ?? []
  return <section className="agent-work" aria-labelledby={headingId}>
    <div className="profile-editor-section-heading">
      <h3 id={headingId}>{t('ProfileEditor.routines')}</h3>
      <p>{t('AgentRoutines.hint', { name: profile.name })}</p>
    </div>
    {routines.length > 0 && <Group title={t('ProfileEditor.routines')} count={routines.length}>
      {routines.map((routine) => <li key={routine.id}><button type="button" className="agent-work-row" onClick={() => setRoutinesOpen(true, 'routines')}>
        <span className="agent-work-body">
          <span className="agent-work-title">{routine.title}</span>
          <span className="agent-work-detail">{scheduleText(routine.schedule)}</span>
        </span>
        <span className="agent-work-state">{routine.enabled ? t('AgentRoutines.on') : pausedText(routine) ?? t('AgentRoutines.paused')}</span>
      </button></li>)}
    </Group>}
    {runs.length > 0 && <Group title={t('AgentWork.runs')} count={runs.length}>{runs.map((run) => <RunRow key={run.id} run={run} now={now} />)}</Group>}
  </section>
}
