import { useId } from 'react'
import type { AgentProfile } from '@antumi/protocol'
import { agentHome, openAgentHome } from '../agent-home'
import { conversationGlyph, conversationState, timeAgo } from '../conversation-state'
import { useCore } from '../core-store'
import { t } from '../i18n'
import { useNow } from '../usage-format'
import './agent-work.css'

// The agent's home conversation on its own page: what it is doing, and the way in. Its projects
// and starting it anew are in its configuration.
export function AgentHomeStatus({ profile }: { profile: AgentProfile }) {
  const headingId = useId()
  const now = useNow(60_000)
  const home = useCore((state) => { const current = state.agentProfiles[profile.id]; return current ? agentHome(current, state.conversations) : null })
  const archived = profile.archivedAt !== null
  const state = home ? conversationState(home) : null
  return <section className="agent-work" aria-labelledby={headingId}>
    <div className="profile-editor-section-heading">
      <h3 id={headingId}>{t('AgentHome.title')}</h3>
      <p>{t('AgentHomeStatus.hint')}</p>
    </div>
    {home && state && <div className="agent-work-group"><ul><li>
      <button type="button" className="agent-work-row" disabled={archived} onClick={() => void openAgentHome(profile.id)}>
        <span className="agent-work-body">
          <span className="agent-work-title">{home.title}</span>
          {state.detail && <span className="agent-work-detail">{state.detail}</span>}
        </span>
        <span className="agent-work-state" data-waiting={conversationGlyph(home, false) === 'awaiting' || undefined}>{state.label}</span>
        <span className="agent-work-time">{timeAgo(home.updatedAt, now)}</span>
      </button>
    </li></ul></div>}
  </section>
}
