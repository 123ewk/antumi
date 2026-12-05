import { SupportActions } from './ContactAuthor'
import { useEffect, useId, useRef, useState } from 'react'
import { agentDescriptor, agentMode, agentSupportsReadOnly, AgentProfileFields, DELEGATION_MODES, delegatesUnattended, forChannels, allowsChannels, heldMode, opensChannels, savesMemoryDirectly, takesWork, type AgentKind, type AgentProfile, type DelegationMode, type SkillRef, type SkillRepo } from '@antumi/protocol'
import { useAgentCatalog } from '../agent-models'
import { agentProfileTemplateModel, type AgentProfileTemplate } from '../agent-profile-templates'
import { perform, useAgentCoordinatorSupported, useAgentMemorySupported, useAgentPermissionsSupported, useCore, useProfileDelegationModeSupported } from '../core-store'
import { coordinatesNow, coordinatorFence, newlyCoordinating } from '../agent-coordinator-fields'
import { useInstalledAgents } from '../installed-agents'
import { agentLabel, channelBlockerText } from '../labels'
import { t } from '../i18n'
import { usePreferences } from '../preferences'
import { useAgentProfileDraft } from '../agent-profile-drafts'
import { downloadAgentProfileMarkdown, type AgentProfileMarkdownWarning } from '../agent-profile-markdown'
import { askConfirm } from '../confirm-dialog'
import { allowingEverything, channelBlocker, everythingAllowed, newlyAllowed, openChannelRun, withChannels, withMemory, withMode, withNothingAllowed, withUnattendedDelegation } from '../agent-permission-fields'
import { AgentAvatar } from './AgentAvatar'
import { AgentIcon, BoardIcon, BookmarkIcon, ChatIcon, CheckIcon, ClockIcon, DownloadIcon, GroupChatIcon, LockIcon, PersonIcon, PlugIcon, SlidersIcon } from './icons'
import { hasWork, useAgentWork, useAgentWorkSupported, workCounts } from '../agent-work'
import { agentPageSection, agentPageSections, type AgentPageSection } from '../agent-page-sections'
import { AgentWork } from './AgentWork'
import { AgentModelPicker } from './AgentModelPicker'
import { ChatPicker } from './ChatPicker'
import { modeLabel, modeOptions } from './ChatOptionsBar'
import { ProviderPicker } from './ProviderPicker'
import { GroupedChecklist } from './GroupedChecklist'
import type { ChecklistGroup } from '../grouped-checklist'
import { AgentChannels } from './AgentChannels'
import { useChannelOpenSupported, useChannels, useChannelsSupported } from '../channels'
import { AgentMemories } from './AgentMemories'
import { ProjectPicker } from './ProjectPicker'
import { agentHome, openAgentHome, resetAgentHome, useAgentHomeSupported } from '../agent-home'
import { useAgentMemories } from '../agent-memories'
import { useAgentPatrolSupported } from '../agent-patrol'
import { AgentPatrol } from './AgentPatrol'
import { AgentRoutines } from './AgentRoutines'
import './agent-profile-editor.css'

// A skill as the checklist names it, and the skills of each repository as its groups.
const skillId = (ref: SkillRef) => `${ref.repo}/${ref.skill}`
function skillGroups(repos: readonly SkillRepo[]): ChecklistGroup[] {
  return repos.flatMap((repo) => {
    const items = repo.skills.filter((skill) => skill.problem === null).map((skill) => ({ id: skillId({ repo: repo.id, skill: skill.name }), label: skill.name, detail: skill.description }))
    return items.length > 0 ? [{ id: repo.id, label: repo.plugin?.name ?? repo.id, items }] : []
  })
}

// The skills picked, back from the checklist's names: one no longer installed keeps its reference.
function skillRefs(ids: readonly string[], repos: readonly SkillRepo[], current: readonly SkillRef[]): SkillRef[] {
  const known = new Map([...current, ...repos.flatMap((repo) => repo.skills.map((skill) => ({ repo: repo.id, skill: skill.name })))].map((ref) => [skillId(ref), ref]))
  return ids.flatMap((id) => known.get(id) ?? [])
}

// The modes a developing profile can be delegated in: those of its agent's that Antumi may pick for it.
const delegationModes = (agent: AgentKind): DelegationMode[] => DELEGATION_MODES.filter((mode) => mode in agentDescriptor(agent).modes)
const CALLER_MODE = 'caller'
// The modes an agent can be held to wherever it runs. Allowing everything is offered for every
// agent: one with no mode for it runs in the widest it has, and Antumi answers what it still asks.
const HELD_MODES: readonly DelegationMode[] = ['ask', 'acceptEdits', 'auto']
const heldModes = (agent: AgentKind): DelegationMode[] => HELD_MODES.filter((mode) => mode in agentDescriptor(agent).modes)
const MEMORY_CONFIRM = 'confirm'
const MEMORY_DIRECT = 'direct'
const ALLOWED = 'allowed'
const REFUSED = 'refused'
const CHANNELS_OPEN = 'open'
const CHANNELS_LOCKED = 'locked'
const HANDS = 'hands'
const COORDINATES = 'coordinates'

// How an agent open on chat platforms runs there, in words (openChannelRun): an agent held to no
// mode runs everything allowed, which a bare "in its permission mode" would hide.
function openChannelRunText(fields: Parameters<typeof openChannelRun>[0]): string {
  const run = openChannelRun(fields)
  return run.kind === 'reads' ? t('AgentPermissions.channelsRunReads')
    : run.kind === 'waits' ? t('AgentPermissions.channelsRunWaits', { mode: modeLabel(fields.agent, run.mode) })
    : t(run.modeSet ? 'AgentPermissions.channelsRunAllowed' : 'AgentPermissions.channelsRunUnset')
}

export type ProfileEditorSection = AgentPageSection

function markdownWarningText(warning: AgentProfileMarkdownWarning): string {
  if (warning.kind === 'truncated') {
    const field = warning.field === 'name' ? t('AgentProfiles.name')
      : warning.field === 'description' ? t('AgentProfiles.expertise')
      : warning.field === 'instructions' ? t('AgentProfiles.instructions')
      : warning.field === 'skills' ? t('AgentProfiles.skills')
      : 'MCP'
    return t('AgentMarkdown.warningTruncated', { field, limit: warning.limit })
  }
  if (warning.kind === 'unmatched-skills') return t('AgentMarkdown.warningUnmatchedSkills', { names: warning.names.join(', ') })
  return t('AgentMarkdown.warningUnmatchedMcp', { names: warning.names.join(', ') })
}

// initialSection: the one to open on, for whatever leads here about one of them.
export function AgentProfileEditor({ profile, seed, template, copyFrom, imported, draftKey, onCancelCopy, initialSection, onSaved }: { profile: AgentProfile | null; seed: AgentProfileFields | null; template: AgentProfileTemplate | null; copyFrom?: string | null; imported?: { sourceName: string | null; warnings: readonly AgentProfileMarkdownWarning[] } | null; draftKey?: string; onCancelCopy?: () => void; initialSection?: ProfileEditorSection; onSaved: (profile: AgentProfile) => void }) {
  const formId = useId()
  const installed = useInstalledAgents()
  const draft = useAgentProfileDraft(profile, seed, template?.id, installed[0] ?? 'claude', copyFrom, draftKey)
  const { fields, setFields, replaceBaseline } = draft
  const [picked, setSection] = useState<ProfileEditorSection | null>(initialSection ?? null)
  const [saved, setSaved] = useState(false)
  const profiles = useCore((state) => state.agentProfiles)
  const squads = useCore((state) => state.squads)
  const repos = useCore((state) => state.skillRepos)
  const servers = useCore((state) => state.mcpServers)
  const provider = useCore((state) => state.modelProviders.find((item) => item.id === fields.modelProvider) ?? null)
  const hasProviders = agentDescriptor(fields.agent).capabilities.modelProviders.length > 0
  const modeSupported = useProfileDelegationModeSupported()
  const permissionsSupported = useAgentPermissionsSupported()
  const coordinatorSupported = useAgentCoordinatorSupported()
  const homes = useAgentHomeSupported()
  const patrols = useAgentPatrolSupported()
  // The agent as core has it now, which names its home conversation once one is open.
  const home = useCore((state) => { const current = profile ? state.agentProfiles[profile.id] : null; return current ? agentHome(current, state.conversations) : null })
  // Left out where the agent never had any, so a form opened and closed again is not a change.
  const setProjects = (paths: string[]) => {
    const { projectPaths: _none, ...rest } = fields
    setFields(paths.length > 0 || profile?.projectPaths ? { ...rest, projectPaths: paths } : rest)
  }
  const channels = useChannels()
  const readOnlyUnsupported = !forChannels(fields) && fields.capability !== 'develop' && !agentSupportsReadOnly(fields.agent)
  const catalog = useAgentCatalog(readOnlyUnsupported ? null : fields.agent, true, provider, fields.modelProvider)
  const quickPreference = usePreferences((state) => state.quickModels[fields.agent])
  const [modelPending, setModelPending] = useState(Boolean(template))
  // Only check imported model/effort while still targeting the imported engine/provider; if a
  // restored draft already switched engines, checking baseline against the new catalog would
  // wipe a valid model from the imported baseline.
  const [importedModelCheck, setImportedModelCheck] = useState(Boolean(
    imported && (seed?.model || seed?.effort)
    && fields.agent === seed?.agent
    && (fields.modelProvider ?? null) === (seed?.modelProvider ?? null)
  ))
  useEffect(() => {
    if (!template || !modelPending || catalog === undefined) return
    setFields((current) => ({ ...current, ...agentProfileTemplateModel(template, current.agent, catalog, provider?.smallModel ?? quickPreference, Boolean(provider)) }))
    setModelPending(false)
  }, [template, modelPending, catalog, provider, quickPreference])
  useEffect(() => {
    if (!importedModelCheck || readOnlyUnsupported || catalog === undefined) return
    setImportedModelCheck(false)
    if (!catalog?.models.length) return
    replaceBaseline((current) => {
      if (!current.model && !current.effort) return current
      const matched = current.model
        ? catalog.models.find((item) => item.id === current.model)
        : catalog.models.find((item) => item.isDefault) ?? catalog.models[0]
      if (!matched) return { ...current, model: null, effort: null }
      if (current.effort && !matched.efforts.includes(current.effort)) return { ...current, effort: null }
      return current
    })
  }, [importedModelCheck, readOnlyUnsupported, catalog, replaceBaseline])
  const form = useRef<HTMLFormElement>(null)
  const saving = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const save = async () => {
    if (modelPending || importedModelCheck || readOnlyUnsupported || platformUnsupported || saving.current) return
    if (!fields.name.trim()) { setError(t('ProfileEditor.nameRequired')); setSection('config'); requestAnimationFrame(() => document.getElementById(`${formId}-name`)?.focus()); return }
    const parsed = AgentProfileFields.safeParse(permissionsSupported ? { ...fields, permissions: fields.permissions ?? null } : fields)
    if (!parsed.success) { setError(parsed.error.issues[0]?.message ?? ''); return }
    // Allowing everything, or opening chat platforms, is said out loud once more before it takes
    // effect, however it got into the form: picked here, copied from another agent or read from a
    // file. One dialog a save: allowing everything says the rest. Opening chat platforms is said even
    // for an agent on none yet, as it takes effect once one is connected, with nothing said then.
    // Turned down, the form stays as it is, to change the mode first.
    const opening = newlyAllowed(profile, parsed.data)
    const opensChannelsNow = permissionsSupported && offers.channels && opening.channels
    if (permissionsSupported && opening.everything && !await askConfirm({
      message: t('AgentPermissions.confirmEverything', { name: parsed.data.name }) + (opening.memory ? t('AgentPermissions.confirmMemory') : '')
        + (opensChannelsNow ? t('AgentPermissions.confirmChannels') : ''), confirm: t('ChatPlan.allowEverything')
    })) return
    if (!(permissionsSupported && opening.everything) && opensChannelsNow && !await askConfirm({
      message: t('AgentPermissions.confirmChannelsOpen', { name: parsed.data.name, how: openChannelRunText(parsed.data) }), confirm: t('AgentPermissions.channelsOpen')
    })) return
    // Coming to only coordinate changes where its conversations work and what it takes, said once;
    // going back to doing the work itself is not asked about.
    if (coordinatorSupported && newlyCoordinating(profile, parsed.data) && !await askConfirm({
      message: t('AgentCoordinator.confirm', { name: parsed.data.name }), confirm: t('AgentCoordinator.coordinates')
    })) return
    if (saving.current || !form.current) return
    saving.current = true
    setBusy(true)
    setError(null)
    const saved = await perform((rpc) => rpc.call('agentProfiles.save', { ...parsed.data, ...(profile ? { id: profile.id } : {}) }))
    saving.current = false
    if (saved) {
      useCore.setState((state) => ({ agentProfiles: { ...state.agentProfiles, [saved.id]: saved } }))
      draft.commit(saved, saved.id)
    }
    if (!form.current) return
    setBusy(false)
    if (!saved) { setError(useCore.getState().error); return }
    setSaved(true)
    onSaved(saved)
  }
  const agents = installed.includes(fields.agent) ? installed : [fields.agent, ...installed]
  const onPlatform = channels.some((channel) => channel.profileId === profile?.id)
  const channelsSupported = useChannelsSupported()
  const audience = fields.audience ?? 'user'
  const toChannels = audience === 'channels'
  const channelsEnabled = audience !== 'user'
  // Open on chat platforms, as this core reads it: it runs there as it does anywhere else. Kept
  // locked down, an agent that only answers there has no tools, mode or memory of its own to set.
  const channelOpen = useChannelOpenSupported()
  const opened = channelOpen && opensChannels(fields)
  const lockedDown = toChannels && !opened
  const targets = [
    {
      field: 'callableProfiles', label: t('AgentProfiles.callable'), hint: t('AgentProfiles.callableHint'), empty: t('ProfileEditor.noAgents'),
      records: profiles, available: Object.values(profiles).filter((item) => item.archivedAt === null && !forChannels(item) && takesWork(item) && item.id !== profile?.id)
    },
    {
      field: 'callableSquads', label: t('TeamCalls.callable'), hint: null, empty: t('ProfileEditor.noTeams'),
      records: squads, available: Object.values(squads).filter((item) => item.archivedAt === null)
    }
  ] as const
  const targetGroups = targets.map((group) => {
    const selected = fields[group.field] ?? []
    const missing = selected.filter((id) => !group.available.some((item) => item.id === id))
    return { ...group, selected, missing }
  })
  // An agent for a chat platform is one its agent kind can run there, locked down or open.
  const blocker = channelsEnabled ? channelBlocker(fields, { channels: channelOpen }) : null
  const platformUnsupported = blocker !== null
  const problem = error ?? (blocker ? channelBlockerText(blocker, channelOpen) : readOnlyUnsupported ? t('AgentTemplates.readOnlyUnsupported') : null)
  const ownedChannels = channels.filter((channel) => channel.profileId === profile?.id)
  const channelSummary = !channelsEnabled ? t('ProfileEditor.notEnabled') : ownedChannels.length === 0 ? t('ProfileEditor.notConnected') : t('ProfileEditor.connectionCount', { count: ownedChannels.length })
  // Who has a memory is core's to say, a conversation at a time (docs/ARCHITECTURE.md, 智能体记忆);
  // this only leaves out a page that would stay empty. A saved agent's conversations have one
  // except those a chat platform opens locked down, and an agent that only answers there locked
  // down has no others. core still keeps and lists one for it, should it come to work for the user.
  const remembering = useAgentMemorySupported() && profile !== null && (!forChannels(profile) || (channelOpen && opensChannels(profile))) ? profile : null
  const memory = useAgentMemories(remembering?.id ?? null)
  const waiting = memory?.memories.filter((each) => each.status === 'pending').length ?? 0
  const memorySummary = !memory ? t('ProfileEditor.memoryHint') : !memory.enabled ? t('ProfileEditor.memoryOff')
    : waiting > 0 ? t('ProfileEditor.memoryCountWaiting', { count: memory.memories.length - waiting, waiting }) : t('ProfileEditor.memoryCount', { count: memory.memories.length })
  // What it has on its hands is read from what is saved, so an agent being made has none to show.
  const working = useAgentWorkSupported() ? profile : null
  // Read while the page is open: whether there is any decides if its section shows.
  const work = useAgentWork(working?.id ?? null, true)
  const { underWay, waiting: waitingOnUser } = work ? workCounts(work) : { underWay: 0, waiting: 0 }
  const workSummary = [underWay > 0 && t('ProfileEditor.workUnderWay', { count: underWay }), waitingOnUser > 0 && t('ProfileEditor.workWaiting', { count: waitingOnUser })].filter(Boolean).join(' · ')
  // What the user lets it do, wherever it runs. An agent that only reads has no mode to be held to.
  const develops = fields.capability === 'develop'
  const mode = agentMode(fields)
  const direct = savesMemoryDirectly(fields)
  // What this core has come to read beyond the mode and the memory: offered once there is an entry that reads it.
  const offers = { unattendedDelegation: useCore((state) => state.rpc?.features.includes('routine-profiles') ?? false), channels: channelOpen }
  const delegating = delegatesUnattended(fields)
  // How it works, for a developing agent of the user's own: doing the work too, or coordinating only.
  const workModes = coordinatorSupported && develops && !toChannels
  const coordinating = workModes && coordinatesNow(fields)
  // Left out where the agent never had it, so picking it and back again is no change.
  const setCoordinating = (on: boolean) => {
    const { coordinator: _none, ...rest } = fields
    setFields(on || profile?.coordinator !== undefined ? { ...rest, coordinator: on } : rest)
  }
  const coordinatorHint = coordinating ? [
    t('AgentCoordinator.coordinatesHint'),
    t(coordinatorFence(fields.agent) === 'tools' ? 'AgentCoordinator.fencedHint' : 'AgentCoordinator.unfencedHint', { agent: agentLabel(fields.agent) }),
    ...(offers.unattendedDelegation && !delegating ? [t('AgentCoordinator.unattendedHint')] : [])
  ].join('') : t('AgentCoordinator.handsHint')
  const everything = develops && everythingAllowed(fields, offers)
  const widest = heldMode({ capability: 'develop', permissions: { mode: 'bypass' } }, Object.keys(agentDescriptor(fields.agent).modes))
  const ownBypass = 'bypass' in agentDescriptor(fields.agent).modes
  const permissionBase = mode ? (mode === 'bypass' && !ownBypass ? t('ChatPlan.allowEverything') : modeLabel(fields.agent, mode)) : direct ? t('AgentPermissions.memoryDirect') : null
  // "Default" would hide that it is open on chat platforms, where no mode means everything allowed.
  const permissionSummary = everything ? t('ChatPlan.allowEverything') : opened ? [permissionBase, t('AgentPermissions.summaryChannelsOpen')].filter(Boolean).join(' · ') : permissionBase ?? t('AgentPermissions.summaryDefault')
  // Its standing abilities, each a section once on: until then what turns it on stays in config.
  const routines = useCore((state) => profile ? state.routines.filter((routine) => routine.target.kind === 'profile' && routine.target.profileId === profile.id).length : 0)
  const permissionsShown = permissionsSupported && (!toChannels || channelOpen)
  const shown = agentPageSections({
    home: homes && !toChannels && home !== null, work: work !== null && hasWork(work), routines: routines > 0,
    channels: channelsSupported && (channelsEnabled || ownedChannels.length > 0), memory: remembering !== null, permissions: permissionsShown
  })
  const nav: Record<ProfileEditorSection, { title: string; detail: string; icon: typeof PersonIcon }> = {
    home: { title: t('AgentHome.title'), detail: t('ProfileEditor.homeNav'), icon: ChatIcon },
    work: { title: t('ProfileEditor.work'), detail: workSummary || t('ProfileEditor.workHint'), icon: BoardIcon },
    routines: { title: t('ProfileEditor.routines'), detail: t('ProfileEditor.routineCount', { count: routines }), icon: ClockIcon },
    channels: { title: t('ProfileEditor.channels'), detail: channelSummary, icon: GroupChatIcon },
    memory: { title: t('ProfileEditor.memory'), detail: memorySummary, icon: BookmarkIcon },
    permissions: { title: t('AgentPermissions.title'), detail: permissionSummary, icon: LockIcon },
    config: { title: t('ProfileEditor.config'), detail: t('ProfileEditor.configHint'), icon: SlidersIcon }
  }
  const sections = shown.map((id) => ({ id, ...nav[id] }))
  // A section this agent does not have, or no longer has, shows the first of what it has on.
  const section = agentPageSection(shown, picked)
  const homeShown = shown.includes('home')
  const homeBlock = homes && !toChannels && <section className="profile-editor-section"><header className="agent-card-head"><span className="agent-card-icon"><ChatIcon /></span><div><h3>{t('AgentHome.title')}</h3><p>{t('AgentHome.hint')}</p></div></header>
    <div className="squad-field">{t('AgentHome.projects')}<ProjectPicker projects={(fields.projectPaths ?? []).map((path) => ({ path, worktreePath: null }))} onChange={setProjects} locked={busy} /></div>
    <p className="squad-block-hint muted">{t('AgentHome.projectsHint')}</p>
    {profile && profile.archivedAt === null && <div className="agent-home-actions">
      <p className="muted">{t('AgentHome.followsHint')}</p>
      {home && <button type="button" className="button" onClick={() => void resetAgentHome(profile.id)}>{t('AgentHome.reset')}</button>}
      <button type="button" className="button" onClick={() => void openAgentHome(profile.id)}>{t('AgentHome.open')}</button>
    </div>}
  </section>
  const patrolBlock = patrols && profile && !toChannels && <AgentPatrol profile={profile} />
  const routinesShown = shown.includes('routines')
  const discard = async () => {
    if (!draft.dirty || !await askConfirm({ message: t('ProfileEditor.discardQuestion'), confirm: t('ProfileEditor.discard'), danger: true })) return
    draft.reset()
    if (imported && (seed?.model || seed?.effort)) setImportedModelCheck(true)
    setError(null)
    setSaved(false)
  }
  return <div className="squad-page-body profile-editor" onKeyDown={(event) => { if (event.target instanceof HTMLElement && event.target.closest('dialog')) return; if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') { event.preventDefault(); if (!busy && (draft.dirty || !profile)) event.currentTarget.querySelector('form')?.requestSubmit() } }}>
    <header className="profile-editor-summary">
      <span className="profile-editor-avatar">{profile ? <AgentAvatar id={profile.id} /> : <AgentIcon agent={fields.agent} />}</span>
      <div><h3>{fields.name.trim() || t('AgentProfiles.create')}</h3><p>{[agentLabel(fields.agent), fields.model].filter(Boolean).join(' · ')} · {t(toChannels ? 'ProfileEditor.platformOnly' : 'ProfileEditor.localAvailable')}{permissionsSupported && !lockedDown && mode === 'bypass' ? ` · ${t('ChatPlan.allowEverything')}` : ''}</p></div>
      <span className="profile-editor-draft">{draft.dirty ? t('ProfileEditor.unsaved') : saved ? t('ProfileEditor.saved') : t(profile ? 'ProfileEditor.savedConfiguration' : 'ProfileEditor.newDraft')}</span>
    </header>
    <div className="profile-editor-layout">
      <nav className="profile-editor-nav" aria-label={t('ProfileEditor.navigation')}>
        {sections.map(({ id, title, detail, icon: Icon }) => <button key={id} type="button" aria-current={section === id ? 'page' : undefined} onClick={() => setSection(id)}><Icon /><span><strong>{title}</strong><small>{detail}</small></span></button>)}
      </nav>
      <div className="profile-editor-content">

  <form ref={form} id={formId} className="profile-editor-fields" onInvalidCapture={(event) => { event.preventDefault(); setSection('config'); setError(t('ProfileEditor.nameRequired')); const field = event.target; if (field instanceof HTMLElement) requestAnimationFrame(() => field.focus()) }} onSubmit={(event) => { event.preventDefault(); void save() }}>
    <fieldset className="squad-fields" disabled={busy}>
    {homeShown && <div hidden={section !== 'home'}>{homeBlock}</div>}
    <div hidden={section !== 'config'} className="profile-editor-basics">
      {template && <p className="agent-template-origin">{t('AgentTemplates.fromTemplate', { name: template.name })}</p>}
      {imported && <div className="agent-template-origin">
        <strong>{imported.sourceName ? t('AgentMarkdown.fromFile', { name: imported.sourceName }) : t('AgentMarkdown.fromMarkdown')}</strong>
        {imported.warnings.length > 0 && <ul>{imported.warnings.map((warning, index) => <li key={index}>{markdownWarningText(warning)}</li>)}</ul>}
      </div>}
      <div className="profile-editor-section-heading"><h3>{t('ProfileEditor.usage')}</h3><p>{t('ProfileEditor.usageHint')}</p></div>
      {channelsSupported && <div className="profile-editor-audience" role="group" aria-label={t('AgentProfiles.audience')}>
        {([['user', PersonIcon, 'AgentProfiles.audienceUser', 'AgentProfiles.audienceUserHint', null], ['channels', GroupChatIcon, 'AgentProfiles.audienceChannels', 'AgentProfiles.audienceChannelsHint', 'AgentProfiles.audienceChannelsDetail']] as const).map(([value, Icon, title, hint, detail]) =>
          <button key={value} type="button" role="checkbox" aria-checked={value === 'user' ? !toChannels : channelsEnabled} className="profile-editor-entry" disabled={(audience === value) || (onPlatform && value === 'channels' && channelsEnabled)}
            title={onPlatform && value === 'channels' ? t('AgentProfiles.audienceLocked') : undefined} data-tooltip={detail ? t(opened ? 'AgentProfiles.audienceChannelsOpenDetail' : detail) : undefined}
            onClick={() => setFields({ ...fields, audience: audience === 'both' ? (value === 'user' ? 'channels' : 'user') : 'both' })}>
            <span className="profile-editor-entry-icon"><Icon /></span>
            <span className="profile-editor-entry-text"><strong>{t(title)}</strong><span>{t(hint)}</span></span>
            <span className="profile-editor-entry-check" aria-hidden="true"><CheckIcon /></span>
          </button>)}
      </div>}
      <section className="profile-editor-section"><header className="agent-card-head"><span className="agent-card-icon"><PersonIcon /></span><div><h3>{t('AgentProfiles.sectionIdentity')}</h3><p>{t('AgentProfiles.sectionIdentityHint')}</p></div></header>
      <div className="squad-field"><label htmlFor={`${formId}-name`}>{t('AgentProfiles.name')}</label><input id={`${formId}-name`} className="input" required autoFocus={!profile} maxLength={60} value={fields.name} onChange={(event) => setFields({ ...fields, name: event.target.value })} /></div>
      <div className="squad-field"><label htmlFor={`${formId}-description`}>{t('AgentProfiles.expertise')}</label><textarea id={`${formId}-description`} className="input" rows={2} maxLength={2000} value={fields.description ?? ''} onChange={(event) => setFields({ ...fields, description: event.target.value })} /></div>
      <div className="squad-field"><label htmlFor={`${formId}-instructions`}>{t('AgentProfiles.instructions')}</label><textarea id={`${formId}-instructions`} className="input" rows={6} maxLength={20000} value={fields.instructions ?? ''} onChange={(event) => setFields({ ...fields, instructions: event.target.value })} /></div>
      </section>
      <section className="profile-editor-section"><header className="agent-card-head"><span className="agent-card-icon"><SlidersIcon /></span><div><h3>{t('AgentProfiles.sectionRuntime')}</h3><p>{t('AgentProfiles.sectionRuntimeHint')}</p></div></header>
      <div className="agent-profile-options"><div className="squad-field">{t('AgentProfiles.engine')}<ChatPicker label={t('AgentProfiles.engine')} value={fields.agent} placeholder="" size="field" placement="below" options={(channelsEnabled ? agents.filter((agent) => !channelBlocker({ ...fields, agent }, { channels: channelOpen })) : agents).map((agent) => ({ value: agent, label: agentLabel(agent), icon: <AgentIcon agent={agent} /> }))} onChange={(value) => { const agent = agents.find((item) => item === value); if (agent) { setImportedModelCheck(false); setFields({ ...fields, agent, model: null, effort: null, modelProvider: null, ...(permissionsSupported ? {} : { delegationMode: fields.delegationMode && delegationModes(agent).includes(fields.delegationMode) ? fields.delegationMode : null }) }); setModelPending(Boolean(template)) } }} /></div>
        {hasProviders && <div className="squad-field">{t('ProviderPicker.provider')}<ProviderPicker agent={fields.agent} value={fields.modelProvider ?? null} size="field" placement="below" onChange={(modelProvider) => { setImportedModelCheck(false); setFields({ ...fields, modelProvider, model: null, effort: null }); setModelPending(Boolean(template)) }} /></div>}
        <div className="squad-field">{t('AgentModelPicker.model')}<AgentModelPicker catalog={catalog} choice={{ model: fields.model ?? undefined, effort: fields.effort ?? undefined }} size="field" onChange={(choice) => { setImportedModelCheck(false); setModelPending(false); setFields({ ...fields, model: choice.model ?? null, effort: choice.effort ?? null }) }} /></div>
        {!lockedDown && <div className="squad-field">{t('Squads.capability_1905')}<ChatPicker label={t('Squads.capability_1905')} value={fields.capability ?? 'readOnly'} placeholder="" size="field" placement="below" options={[{ value: 'readOnly', label: t('Squads.readOnlyAnalysis') }, { value: 'develop', label: t('Squads.developmentTesting') }]} onChange={(value) => setFields(value === 'develop' ? { ...fields, capability: 'develop' } : permissionsSupported ? { ...withMode(fields, null), capability: 'readOnly' } : { ...fields, capability: 'readOnly', delegationMode: null })} /></div>}
        {modeSupported && !permissionsSupported && !lockedDown && fields.capability === 'develop' && <div className="squad-field">{t('AgentProfiles.delegationMode')}<ChatPicker label={t('AgentProfiles.delegationMode')} value={fields.delegationMode ?? CALLER_MODE} placeholder="" size="field" placement="below"
          options={[{ value: CALLER_MODE, label: t('AgentProfiles.delegationModeCaller') }, ...modeOptions(fields.agent, delegationModes(fields.agent))]}
          onChange={(value) => setFields({ ...fields, delegationMode: delegationModes(fields.agent).find((mode) => mode === value) ?? null })} /></div>}
        {workModes && <div className="squad-field">{t('AgentCoordinator.workMode')}<ChatPicker label={t('AgentCoordinator.workMode')} value={coordinating ? COORDINATES : HANDS} placeholder="" size="field" placement="below"
          options={[{ value: HANDS, label: t('AgentCoordinator.hands') }, { value: COORDINATES, label: t('AgentCoordinator.coordinates') }]}
          onChange={(value) => setCoordinating(value === COORDINATES)} /></div>}
      </div>
      {blocker && <p className="modal-error" role="alert">{channelBlockerText(blocker, channelOpen)}</p>}
      {template && <p className="squad-block-hint muted">{t('AgentTemplates.modelHint')}</p>}
      {lockedDown ? <p className="squad-block-hint muted">{t('AgentProfiles.channelsRunHint')}</p> : <p className="squad-block-hint muted" role={readOnlyUnsupported ? 'alert' : undefined}>{t(readOnlyUnsupported ? 'AgentTemplates.readOnlyUnsupported' : fields.capability !== 'develop' ? 'AgentTemplates.readOnlyHint'
        : permissionsSupported ? 'AgentPermissions.developHint' : !modeSupported || !fields.delegationMode ? 'AgentTemplates.developHint' : fields.delegationMode === 'bypass' ? 'AgentTemplates.developBypassHint' : 'AgentTemplates.developModeHint')}</p>}
      {workModes && <p className="squad-block-hint muted">{coordinatorHint}</p>}
      </section>
      {!homeShown && homeBlock}
      {!routinesShown && patrolBlock}
      {lockedDown && <p className="profile-editor-note">{t('ProfileEditor.channelToolsNotice')}</p>}
      {(!lockedDown || targetGroups.some((group) => group.missing.length > 0)) && <section className="profile-editor-section"><header className="agent-card-head"><span className="agent-card-icon"><PlugIcon /></span><div><h3>{t('AgentProfiles.sectionTools')}</h3><p>{t('AgentTemplates.toolsHint')}</p></div></header>
      <div className="profile-editor-resources">
        {targetGroups.filter((group) => !lockedDown || group.missing.length > 0).map(({ field, label, hint, empty, records, available, selected, missing }) =>
          <details key={field} className="profile-editor-resource" open={missing.length > 0 || undefined}>
            <summary>{label}<span>{selected.length}</span></summary>
            <div className="profile-editor-resource-body">
              {hint && !lockedDown && <p className="muted">{hint}</p>}
              {missing.map((id) => <label key={id} className="agent-profile-check"><input type="checkbox" checked onChange={() => setFields({ ...fields, [field]: selected.filter((each) => each !== id) })} />{t('ProfileEditor.unavailableTarget', { name: records[id]?.name ?? id })}</label>)}
              {!lockedDown && available.length === 0 && <p className="muted">{empty}</p>}
              {!lockedDown && available.map((item) => <label key={item.id} className="agent-profile-check"><input type="checkbox" checked={selected.includes(item.id)} onChange={(event) => setFields({ ...fields, [field]: event.target.checked ? [...selected, item.id] : selected.filter((id) => id !== item.id) })} />{item.name}</label>)}
            </div>
          </details>
        )}
        {!lockedDown && <>
        <details className="profile-editor-resource"><summary>{t('AgentProfiles.skills')}<span>{fields.skills == null ? t('ProfileEditor.inherited') : fields.skills.length}</span></summary><div className="profile-editor-resource-body">
          <label className="agent-profile-check"><input type="checkbox" checked={fields.skills == null} onChange={(event) => setFields({ ...fields, skills: event.target.checked ? null : [] })} />{t('AgentProfiles.inherit')}</label>
          {fields.skills != null && <GroupedChecklist groups={skillGroups(repos)} selected={fields.skills.map(skillId)} searchLabel={t('AgentProfiles.searchSkills')} onChange={(ids) => setFields({ ...fields, skills: skillRefs(ids, repos, fields.skills ?? []) })} />}
        </div></details>
        <details className="profile-editor-resource"><summary>MCP<span>{fields.mcpServers == null ? t('ProfileEditor.inherited') : fields.mcpServers.length}</span></summary><div className="profile-editor-resource-body">
          <label className="agent-profile-check"><input type="checkbox" checked={fields.mcpServers == null} onChange={(event) => setFields({ ...fields, mcpServers: event.target.checked ? null : [] })} />{t('AgentProfiles.inherit')}</label>
          {fields.mcpServers != null && <GroupedChecklist groups={[{ id: 'mcp', label: '', items: servers.map((server) => ({ id: server.name, label: server.name })) }]} selected={fields.mcpServers} searchLabel={t('AgentProfiles.searchMcp')} onChange={(mcpServers) => setFields({ ...fields, mcpServers })} />}
        </div></details>
        </>}
      </div>
      </section>}
    </div>
    {permissionsShown && <div hidden={section !== 'permissions'}>
      <section className="profile-editor-section"><header className="agent-card-head"><span className="agent-card-icon"><LockIcon /></span><div><h3>{t('AgentPermissions.title')}</h3><p>{t('AgentPermissions.hint')}</p></div></header>
        <div className="agent-permissions-preset">
          <p className="muted" role="status">{t(!develops ? 'AgentPermissions.everythingReadOnly' : everything ? 'AgentPermissions.everythingOn' : 'AgentPermissions.everythingHint')}</p>
          {everything ? <button type="button" className="button" onClick={() => setFields(withNothingAllowed(fields))}>{t('AgentPermissions.backToDefault')}</button>
            : <button type="button" className="button" disabled={!develops} onClick={() => setFields(allowingEverything(fields, offers))}>{t('ChatPlan.allowEverything')}</button>}
        </div>
        <div className="agent-profile-options">
          {develops && <div className="squad-field">{t('ChatHandoff.permissionMode')}<ChatPicker label={t('ChatHandoff.permissionMode')} value={mode ?? CALLER_MODE} placeholder="" size="field" placement="below"
            options={[{ value: CALLER_MODE, label: t('AgentPermissions.modeUnset') }, ...modeOptions(fields.agent, heldModes(fields.agent)),
              ...(ownBypass ? modeOptions(fields.agent, ['bypass']) : [{ value: 'bypass', label: t('ChatPlan.allowEverything'), description: t('AgentPermissions.bypassAnswered', { mode: widest ? modeLabel(fields.agent, widest) : '' }) }])]}
            onChange={(value) => setFields(withMode(fields, [...heldModes(fields.agent), 'bypass' as const].find((each) => each === value) ?? null))} /></div>}
          {remembering && <div className="squad-field">{t('AgentPermissions.memory')}<ChatPicker label={t('AgentPermissions.memory')} value={direct ? MEMORY_DIRECT : MEMORY_CONFIRM} placeholder="" size="field" placement="below"
            options={[{ value: MEMORY_CONFIRM, label: t('AgentPermissions.memoryConfirm') }, { value: MEMORY_DIRECT, label: t('AgentPermissions.memoryDirect') }]}
            onChange={(value) => setFields(withMemory(fields, value === MEMORY_DIRECT))} /></div>}
          {offers.unattendedDelegation && <div className="squad-field">{t('AgentPermissions.unattendedDelegation')}<ChatPicker label={t('AgentPermissions.unattendedDelegation')} value={delegating ? ALLOWED : REFUSED} placeholder="" size="field" placement="below"
            options={[{ value: REFUSED, label: t('AgentPermissions.refused') }, { value: ALLOWED, label: t('AgentPermissions.allowed') }]}
            onChange={(value) => setFields(withUnattendedDelegation(fields, value === ALLOWED))} /></div>}
          {offers.channels && <div className="squad-field">{t('AgentPermissions.channels')}<ChatPicker label={t('AgentPermissions.channels')} value={opened ? CHANNELS_OPEN : CHANNELS_LOCKED} placeholder="" size="field" placement="below"
            options={[{ value: CHANNELS_LOCKED, label: t('AgentPermissions.channelsLocked') }, { value: CHANNELS_OPEN, label: t('AgentPermissions.channelsOpen') }]}
            onChange={(value) => setFields(withChannels(fields, value === CHANNELS_OPEN))} /></div>}
        </div>
        <p className="squad-block-hint muted">{t(!develops ? 'AgentPermissions.modeReadOnly' : !mode ? 'AgentPermissions.modeUnsetHint' : mode !== 'bypass' ? 'AgentPermissions.modeHeldHint' : ownBypass ? 'AgentPermissions.modeBypassHint' : 'AgentPermissions.modeBypassAnsweredHint',
          { agent: agentLabel(fields.agent), mode: widest ? modeLabel(fields.agent, widest) : '' })}</p>
        {remembering && <p className="squad-block-hint muted">{t(direct ? 'AgentPermissions.memoryDirectHint' : 'AgentPermissions.memoryConfirmHint')}</p>}
        {offers.unattendedDelegation && <p className="squad-block-hint muted">{t(delegating ? 'AgentPermissions.unattendedDelegationOnHint' : 'AgentPermissions.unattendedDelegationOffHint')}</p>}
        {offers.channels && <p className="squad-block-hint muted">{opened ? t('AgentPermissions.channelsOpenHint', { how: openChannelRunText(fields) }) : t('AgentPermissions.channelsLockedHint')}</p>}
      </section>
    </div>}
    </fieldset>
  </form>
  <section hidden={section !== 'channels'} className="profile-editor-platforms">
    <div className="profile-editor-section-heading"><h3>{t('ProfileEditor.channels')}</h3><p>{t('ProfileEditor.channelsHint')}</p></div>
    <p className="profile-editor-note">{t(opened ? 'AgentProfiles.channelsOpenRunHint' : 'AgentProfiles.channelsRunHint')}</p>
    {!channelsEnabled ? <div className="profile-editor-empty"><h4>{t('ProfileEditor.platformDisabled')}</h4><p>{t('ProfileEditor.platformDisabledHint')}</p><button type="button" className="button" onClick={() => setSection('config')}>{t('ProfileEditor.toUsage')}</button></div>
      : <>
        {(draft.dirty || !profile || !allowsChannels(profile)) && <p className="profile-editor-note">{t('ProfileEditor.saveBeforeConnect')}</p>}
        <fieldset className="profile-editor-connection" disabled={draft.dirty || busy} aria-label={t('ProfileEditor.channels')}><AgentChannels profileId={profile && allowsChannels(profile) ? profile.id : null} agent={profile?.agent ?? fields.agent} hasProvider={Boolean(profile ? profile.modelProvider : fields.modelProvider)}
          blocker={channelBlocker(profile ?? fields, { channels: channelOpen })} open={channelOpen && opensChannels(profile ?? fields)} how={openChannelRunText(profile ?? fields)} /></fieldset>
      </>}
  </section>
  {remembering && <div hidden={section !== 'memory'}><AgentMemories profile={remembering} /></div>}
  {working && <div hidden={section !== 'work'}><AgentWork profile={working} work={work} /></div>}
  {routinesShown && profile && <div hidden={section !== 'routines'} className="profile-editor-routines">{patrolBlock}<AgentRoutines profile={profile} work={work} /></div>}
      </div>
    </div>
    <footer className="profile-editor-save">
      <div role="status">{problem ? <p className="modal-error" role="alert">{problem}<SupportActions error={problem} /></p> : <><strong>{draft.dirty ? t('ProfileEditor.unsaved') : saved ? t('ProfileEditor.saved') : t(profile ? 'ProfileEditor.savedConfiguration' : 'ProfileEditor.newDraft')}</strong><p>{draft.dirty ? t(copyFrom || imported ? 'ProfileEditor.unsavedNewDiscarded' : draft.persisted ? 'ProfileEditor.draftRetained' : 'ProfileEditor.draftMemory') : t(section === 'channels' ? 'ProfileEditor.independentSave' : section === 'memory' ? 'ProfileEditor.memorySaveHint' : section === 'work' ? 'ProfileEditor.workSaveHint' : section === 'routines' ? 'ProfileEditor.routinesSaveHint' : 'ProfileEditor.saveHint')}</p></>}</div>
      <button type="button" className="button ghost" disabled={busy || (!fields.name.trim() && !(fields.instructions ?? '').trim())} onClick={() => downloadAgentProfileMarkdown(fields)}><DownloadIcon />{t('AgentMarkdown.exportShort')}</button>
      {copyFrom && <button type="button" className="button ghost" disabled={busy} onClick={onCancelCopy}>{t('ChatCommandSettings.cancel')}</button>}
      {!copyFrom && draft.dirty && <button type="button" className="button ghost" disabled={busy} onClick={() => void discard()}>{t('ProfileEditor.discard')}</button>}
      <button type="submit" form={formId} className="button primary" disabled={busy || modelPending || importedModelCheck || readOnlyUnsupported || platformUnsupported || (!draft.dirty && Boolean(profile))}>{t(busy ? 'ProfileEditor.saving' : 'FileEditor.save')}</button>
    </footer>
  </div>
}
