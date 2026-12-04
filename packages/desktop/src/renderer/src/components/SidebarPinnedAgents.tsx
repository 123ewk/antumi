import { useMemo, useState, type MouseEvent } from 'react'
import type { AgentProfile, Conversation } from '@antumi/protocol'
import { useCore } from '../core-store'
import { t } from '../i18n'
import { pinnedAgentStatus } from '../pinned-agent-status'
import { useTaskCalls } from '../task-calls'
import { agentHome, resetAgentHome, useAgentHomeSupported } from '../agent-home'
import { agentConversation, newAgentConversation, openPinnedAgent, pinAgent, pinnedAgents } from '../pinned-agents'
import { usePreferences } from '../preferences'
import { AgentAvatar } from './AgentAvatar'
import { openAgentProfile } from './AgentProfiles'
import { ContextMenu, MenuItem, menuPoint, type MenuPoint } from './ContextMenu'
import { MoreIcon, PencilIcon, PinIcon, PlusIcon, RefreshIcon } from './icons'
import './sidebar-pinned-agents.css'

export function SidebarPinnedAgents() {
  const ids = usePreferences((s) => s.pinnedAgentIds)
  const profiles = useCore((s) => s.agentProfiles)
  const conversations = useCore((s) => s.conversations)
  const current = useCore((s) => s.section === 'conversations' && !s.settingsOpen && !s.overviewOpen && !s.inboxOpen && !s.worktreesOpen && !s.routinesOpen ? s.selectedConversationId : null)
  const draft = useCore((s) => s.section === 'conversations' && s.conversationDraft && !s.settingsOpen && !s.overviewOpen && !s.inboxOpen && !s.worktreesOpen && !s.routinesOpen ? s.draftProfileId : null)
  const [menu, setMenu] = useState<{ id: string; at: MenuPoint } | null>(null)
  const homes = useAgentHomeSupported()
  const shown = pinnedAgents(ids, profiles)
  const selected = shown.find((profile) => profile.id === menu?.id)
  const chats = Object.values(conversations)
  const pick = (action: () => void) => () => { setMenu(null); action() }
  const openMenu = (id: string, event: MouseEvent<HTMLElement>) => {
    event.preventDefault()
    setMenu({ id, at: menuPoint(event) })
  }
  if (shown.length === 0) return null
  return <>
    <ul className="sidebar-pinned-agents" aria-label={t('AgentProfiles.pinnedAgents')}>
      {shown.map((profile) => <PinnedAgent key={profile.id} profile={profile} conversations={conversations} chats={chats} current={current} draft={draft} homes={homes} menuOpen={menu?.id === profile.id} onMenu={openMenu} />)}
    </ul>
    {menu && selected && <ContextMenu at={menu.at} label={t('AgentProfiles.agentActions', { name: selected.name })} onClose={() => setMenu(null)}>
      <MenuItem label={t('AgentProfiles.chat')} icon={<PlusIcon />} onSelect={pick(() => newAgentConversation(selected.id))} />
      {homes && agentHome(selected, conversations) && <MenuItem label={t('AgentHome.reset')} icon={<RefreshIcon />} onSelect={pick(() => void resetAgentHome(selected.id))} />}
      <MenuItem label={t('AgentProfiles.editAgent')} icon={<PencilIcon />} onSelect={pick(() => openAgentProfile(selected.id))} />
      <div className="menu-separator" role="separator" />
      <MenuItem label={t('AgentProfiles.unpinFromSidebar')} icon={<PinIcon />} onSelect={pick(() => pinAgent(selected.id, false))} />
    </ContextMenu>}
  </>
}

const STATE_LABEL = { awaiting: 'SidebarPinnedAgents.awaiting', running: 'SidebarPinnedAgents.running', idle: 'SidebarPinnedAgents.idle' } as const

// One pinned agent: its face ringed by how all it has going stands, and a dot for what is unread.
function PinnedAgent({ profile, conversations, chats, current, draft, homes, menuOpen, onMenu }: {
  profile: AgentProfile; conversations: Readonly<Record<string, Conversation>>; chats: readonly Conversation[]; current: string | null; draft: string | null
  homes: boolean; menuOpen: boolean; onMenu: (id: string, event: MouseEvent<HTMLElement>) => void
}) {
  const tasks = useCore((s) => s.tasks)
  const routines = useCore((s) => s.routines)
  const unseen = useCore((s) => s.unseen)
  // What the row opens: the agent's home where core keeps one, else its latest chat.
  const home = homes ? agentHome(profile, conversations) : null
  const conversation = homes ? home : agentConversation(profile.id, chats, current)
  const handedOut = useTaskCalls(home?.id ?? null).calls
  const status = useMemo(() => pinnedAgentStatus(profile.id, { conversations: chats, tasks, handedOut: handedOut ?? [], routines, unseen }), [profile.id, chats, tasks, handedOut, routines, unseen])
  const active = conversation?.id === current || draft === profile.id
  const label = [t(STATE_LABEL[status.state]), ...(status.unread ? [t('SidebarPinnedAgents.unread')] : [])].join(' · ')
  const hint = conversation && conversation.title !== profile.name ? `${profile.name} · ${conversation.title}` : profile.name
  return <li className="sidebar-pinned-agent" data-menu-open={menuOpen || undefined} onContextMenu={(event) => onMenu(profile.id, event)}>
    <button type="button" className="sidebar-pinned-agent-open" aria-label={profile.name} aria-current={active || undefined} title={hint} onClick={() => openPinnedAgent(profile.id)}>
      <span className="agent-status-mark" data-glyph={status.state} role="img" aria-label={label} title={label}>
        <AgentAvatar id={profile.id} />
        {status.state !== 'idle' && <span className="agent-status-ring" aria-hidden="true" />}
      </span>
      <span className="sidebar-pinned-agent-name">{profile.name}</span>
      {status.unread && <span className="sidebar-pinned-agent-unread" aria-hidden="true" />}
    </button>
    <button type="button" className="icon-button sidebar-pinned-agent-menu" aria-label={t('AgentProfiles.agentActions', { name: profile.name })} onClick={(event) => onMenu(profile.id, event)}><MoreIcon /></button>
  </li>
}
