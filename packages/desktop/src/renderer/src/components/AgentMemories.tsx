import { useId, useRef, useState } from 'react'
import { MAX_MEMORY_CHARS, type AgentMemory, type AgentProfile } from '@antumi/protocol'
import { memoryCount, memoryGroups, memoryNearlyFull, memoryProjectNames, memoryReplaced, memoryScopes, saveAgentMemory, useAgentMemories, withAccepted } from '../agent-memories'
import { askConfirm } from '../confirm-dialog'
import { timeAgo } from '../conversation-state'
import { changeAgentMemories, perform, selectConversation, useCore } from '../core-store'
import { t } from '../i18n'
import { MEMORY_ORIGIN_LABEL, chatDayAndTime } from '../labels'
import { useNow } from '../usage-format'
import { ChatPicker } from './ChatPicker'
import { PencilIcon, PlusIcon, TrashIcon } from './icons'
import { Toggle } from './SettingsControls'
import './agent-memories.css'

// What a saved agent remembers from one run to the next (docs/ARCHITECTURE.md, 智能体记忆), in its
// own page: core keeps it and is asked for each change at once, so nothing here waits for the
// editor's save. Entries waiting for the user come first, as they are the ones that need them.

// A picker's values are strings; what applies everywhere has no project to name.
const EVERYWHERE = ''

// One entry being written: a new one, or an existing one's words. Enter keeps it, as a line of
// text does; Escape leaves it as it was.
function MemoryForm({ profileId, memory, scopes, projectName, onClose }: { profileId: string; memory: AgentMemory | null; scopes: readonly (string | null)[]; projectName: (project: string) => string; onClose: () => void }) {
  const fieldId = useId()
  const rpc = useCore((s) => s.rpc)
  const [text, setText] = useState(memory?.text ?? '')
  const [project, setProject] = useState<string | null>(memory?.project ?? null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const written = text.trim()
  const save = async () => {
    if (busy || !written) return
    setBusy(true)
    setProblem(null)
    const { problem: refused } = await saveAgentMemory(rpc, { profileId, ...(memory ? { id: memory.id } : {}), text: written, project })
    setBusy(false)
    if (refused) setProblem(refused)
    else onClose()
  }
  return <div className="agent-memory-form">
    <label className="visually-hidden" htmlFor={fieldId}>{t('AgentMemories.text')}</label>
    <textarea id={fieldId} className="input" rows={2} autoFocus disabled={busy} placeholder={t('AgentMemories.placeholder')} value={text} aria-invalid={problem ? true : undefined} aria-describedby={problem ? `${fieldId}-problem` : undefined}
      onFocus={(event) => event.currentTarget.setSelectionRange(text.length, text.length)}
      onChange={(event) => setText(event.target.value)}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return
        if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void save() }
        else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); if (!busy) onClose() }
      }} />
    {problem && <p id={`${fieldId}-problem`} className="agent-memory-problem" role="alert">{problem}</p>}
    <div className="agent-memory-form-actions">
      {!memory && scopes.length > 1 && <ChatPicker label={t('AgentMemories.scope')} value={project ?? EVERYWHERE} placeholder="" size="large" placement="below" disabled={busy}
        options={scopes.map((scope) => scope === null ? { value: EVERYWHERE, label: t('AgentMemories.everywhere'), description: t('AgentMemories.everywhereDetail') } : { value: scope, label: projectName(scope), description: scope })}
        onChange={(value) => setProject(value === EVERYWHERE ? null : value)} />}
      <span className="agent-memory-length" data-over={written.length > MAX_MEMORY_CHARS || undefined}>{memoryCount(written.length)} / {memoryCount(MAX_MEMORY_CHARS)}</span>
      <button type="button" className="button ghost" disabled={busy} onClick={onClose}>{t('ChatCommandSettings.cancel')}</button>
      <button type="button" className="button" disabled={busy || !written} onClick={() => void save()}>{t(busy ? 'ProfileEditor.saving' : 'FileEditor.save')}</button>
    </div>
  </div>
}

// The conversation an entry was written in, to open; one since deleted stays named, and cannot.
function MemorySource({ conversationId }: { conversationId: string }) {
  const title = useCore((s) => s.conversations[conversationId]?.title ?? null)
  return <button type="button" className="link-button" disabled={title === null} title={title ?? t('AgentMemories.sourceGone')} onClick={() => selectConversation(conversationId)}>{t('AgentMemories.source')}</button>
}

export function AgentMemories({ profile }: { profile: AgentProfile }) {
  const headingId = useId()
  const pendingId = useId()
  const list = useAgentMemories(profile.id)
  const now = useNow(60_000)
  const section = useRef<HTMLElement>(null)
  // The entry being rewritten, or 'new' for the one being added.
  const [writing, setWriting] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const memories = list?.memories ?? []
  const pending = memories.filter((memory) => memory.status === 'pending')
  const groups = memoryGroups(memories)
  // Two projects whose folders share a name are told apart wherever one is named.
  const projectName = memoryProjectNames(memories)
  // Focus goes back to what opened a form, or on from an entry that is gone, never to the page.
  const focus = (selector: string) => requestAnimationFrame(() => section.current?.querySelector<HTMLElement>(selector)?.focus())
  const close = (from: string) => { setWriting(null); focus(from === 'new' ? '[data-memory-add]' : `[data-memory-edit="${CSS.escape(from)}"]`) }
  const act = async (id: string, action: () => Promise<void>) => {
    if (busy) return
    setBusy(id)
    await action()
    setBusy(null)
  }
  const configure = (enabled: boolean) => act('switch', async () => {
    if (await perform((rpc) => rpc.call('agentMemories.configure', { profileId: profile.id, enabled }))) changeAgentMemories(profile.id, (current) => ({ ...current, enabled }))
  })
  const accept = (memory: AgentMemory) => act(memory.id, async () => {
    const accepted = await perform((rpc) => rpc.call('agentMemories.accept', { id: memory.id }))
    if (!accepted) return
    changeAgentMemories(profile.id, (current) => ({ ...current, memories: withAccepted(current.memories, memory, accepted) }))
    focus(`[data-memory-edit="${CSS.escape(accepted.id)}"]`)
  })
  const remove = (memory: AgentMemory) => act(memory.id, async () => {
    if (!await perform((rpc) => rpc.call('agentMemories.remove', { id: memory.id }))) return
    const shown = [...pending, ...groups.flatMap((group) => group.memories)]
    const at = shown.findIndex((each) => each.id === memory.id)
    const next = shown[at + 1] ?? shown[at - 1]
    changeAgentMemories(profile.id, (current) => ({ ...current, memories: current.memories.filter((each) => each.id !== memory.id) }))
    focus(next ? `[data-memory-remove="${CSS.escape(next.id)}"]` : '[data-memory-add]')
  })
  const clear = () => act('clear', async () => {
    if (!await askConfirm({ message: t('AgentMemories.clearConfirm', { name: profile.name, count: memories.length }), confirm: t('AgentMemories.clear'), danger: true })) return
    if (!await perform((rpc) => rpc.call('agentMemories.clear', { profileId: profile.id }))) return
    changeAgentMemories(profile.id, (current) => ({ ...current, memories: [] }))
    setWriting(null)
    focus('[data-memory-add]')
  })
  // What accepting a waiting entry does away with: that entry's words, on one line, whole on hover.
  const replaces = (memory: AgentMemory) => {
    const replaced = memoryReplaced(memories, memory)
    return replaced && <p className="agent-memory-replaces" title={replaced.text}>{t('AgentMemories.replaces', { text: replaced.text })}</p>
  }
  const row = (memory: AgentMemory) => <li key={memory.id} className="agent-memory" data-status={memory.status}>
    {writing === memory.id ? <MemoryForm profileId={profile.id} memory={memory} scopes={[]} projectName={projectName} onClose={() => close(memory.id)} /> : <>
      <div className="agent-memory-body">
        <p className="agent-memory-text">{memory.text}</p>
        {replaces(memory)}
        <p className="agent-memory-meta">
          {memory.status === 'pending' && <span title={memory.project ?? undefined}>{memory.project === null ? t('AgentMemories.everywhere') : projectName(memory.project)}</span>}
          <span>{MEMORY_ORIGIN_LABEL[memory.origin]}</span>
          <time dateTime={new Date(memory.updatedAt).toISOString()} title={chatDayAndTime(memory.updatedAt, now)}>{timeAgo(memory.updatedAt, now)}</time>
          {memory.source && <MemorySource conversationId={memory.source.conversationId} />}
        </p>
      </div>
      <div className="agent-memory-actions">
        {memory.status === 'pending'
          ? <button type="button" className="button" disabled={busy !== null} onClick={() => void accept(memory)}>{t('AgentMemories.accept')}</button>
          : <button type="button" className="tool-button" data-memory-edit={memory.id} aria-label={t('AgentMemories.edit')} data-tooltip={t('AgentMemories.edit')} disabled={busy !== null} onClick={() => setWriting(memory.id)}><PencilIcon /></button>}
        <button type="button" className="tool-button" data-memory-remove={memory.id} aria-label={t('AgentMemories.remove')} data-tooltip={t('AgentMemories.remove')} disabled={busy !== null} onClick={() => void remove(memory)}><TrashIcon /></button>
      </div>
    </>}
  </li>
  return <section ref={section} className="agent-memories" aria-labelledby={headingId}>
    <div className="profile-editor-section-heading agent-memories-heading">
      <div><h3 id={headingId}>{t('ProfileEditor.memory')}</h3><p>{t('AgentMemories.hint')}</p></div>
      <Toggle labelId={headingId} checked={list?.enabled ?? false} disabled={!list || busy !== null} onChange={(enabled) => void configure(enabled)} />
    </div>
    {!list ? <p className="agent-memories-empty muted">{t('DashboardPanel.loading')}</p> : <>
      {!list.enabled && <p className="profile-editor-note">{t('AgentMemories.offNote')}</p>}
      <div className="agent-memories-actions">
        <button type="button" className="button" data-memory-add="" disabled={writing === 'new'} onClick={() => setWriting('new')}><PlusIcon />{t('AgentMemories.add')}</button>
        {memories.length > 0 && <button type="button" className="button ghost" disabled={busy !== null} onClick={() => void clear()}>{t('AgentMemories.clear')}</button>}
      </div>
      {writing === 'new' && <MemoryForm profileId={profile.id} memory={null} scopes={memoryScopes(memories)} projectName={projectName} onClose={() => close('new')} />}
      {memories.length === 0 && writing !== 'new' && <p className="agent-memories-empty">{t('AgentMemories.empty')}</p>}
      {pending.length > 0 && <section className="agent-memory-group" data-pending="" aria-labelledby={pendingId}>
        <header><h4 id={pendingId}>{t('AgentMemories.pending')}</h4><span className="agent-memory-group-meta">{memoryCount(pending.length)}</span></header>
        <p className="agent-memory-group-hint">{t('AgentMemories.pendingHint')}</p>
        <ul>{pending.map(row)}</ul>
      </section>}
      {groups.map((group) => <section key={group.project ?? EVERYWHERE} className="agent-memory-group" aria-label={group.project === null ? t('AgentMemories.everywhere') : projectName(group.project)}>
        <header>
          <h4 title={group.project ?? undefined}>{group.project === null ? t('AgentMemories.everywhere') : projectName(group.project)}</h4>
          <span className="agent-memory-group-meta" data-near={memoryNearlyFull(group) || undefined}>{t(memoryNearlyFull(group) ? 'AgentMemories.capacityNearlyFull' : 'AgentMemories.capacity', { used: memoryCount(group.used), limit: memoryCount(group.capacity) })}</span>
        </header>
        <ul>{group.memories.map(row)}</ul>
      </section>)}
    </>}
  </section>
}
