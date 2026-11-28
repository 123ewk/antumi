import path from 'node:path'
import { MAX_MEMORY_CHARS, MAX_PENDING_MEMORIES, isHelper, memoryCapacity, memoryUse, withoutInvisible, type AgentMemory, type AgentProfile, type Conversation, type ConversationMemory, type MemoryScope, type MemoryWrite } from '@antumi/protocol'
import type { AgentMemoryNote, AgentMemoryStore, MemoryFields } from './agent-memory-store'
import { redact } from './channel-output'
import { mainCheckout } from './git-workspaces'
import { Rejection } from './rejection'

// What the rules ask of the rest of core.
export type MemoryDeps = {
  chats: { get(id: string): Conversation; isUnattended(id: string): boolean }
  profiles: { saved(id: string): AgentProfile | null; available(conversationId: string): AgentProfile[] }
  // Whether the task's text was written outside Antumi: a tracker's issue, a chat platform's asker.
  taskFromOutside(taskId: string): boolean
  // The squad run a member's conversation names: its task, and its leader's conversation.
  squadRun(runId: string): { taskId: string; leaderConversationId: string | null } | null
  // Whether the conversation's agent has had a page of the built-in browser before it.
  browsed(conversationId: string): boolean
  changed(profileId: string): void
  // A test names a folder's repository without making one.
  mainCheckout?: (directory: string) => Promise<string | null>
}

type Place = Pick<ConversationMemory, 'project' | 'defaultScope'>
type Entry = Omit<MemoryFields, 'profileId'>

// One line, without what a reader would not see in it.
const oneLine = (text: string) => withoutInvisible(text.replace(/\s+/g, ' ')).replace(/ {2,}/g, ' ').trim()

// Every rule of a saved agent's memory: which conversations run with one, what may be written to
// it and by whom, and what waits for the user first. Core is its only writer, so an agent reaches
// it through here whatever CLI it runs in. The limits hold at each write, so whatever is kept and
// in use is exactly what an agent is given.
export class AgentMemoryService {
  private readonly checkout: (directory: string) => Promise<string | null>
  constructor(private readonly store: AgentMemoryStore, private readonly deps: MemoryDeps) {
    this.checkout = deps.mainCheckout ?? mainCheckout
  }

  // ---- which conversations run with a memory

  // The saved agent whose memory the conversation runs with, or null: only a profile still found
  // among the saved ones has one (what a direct call runs as has an id too, and an inline squad
  // member has no profile), never where it answers a chat platform, sits in a group chat or helps
  // another conversation, and not while the user has it off.
  profileOf(conversation: Conversation): string | null {
    if (conversation.channel || conversation.discussionId || isHelper(conversation) || !conversation.profile) return null
    const profile = this.deps.profiles.saved(conversation.profile.id)
    return profile && this.store.settings(profile.id).enabled ? profile.id : null
  }

  async of(conversationId: string): Promise<ConversationMemory | null> {
    const conversation = this.deps.chats.get(conversationId)
    const profileId = this.profileOf(conversation)
    if (!profileId) return null
    return { profileId, ...(await this.place(conversation)), epoch: this.store.settings(profileId).epoch }
  }

  // What an agent starting there is given: the entries in use that apply everywhere, then its project's.
  inUse(memory: Pick<ConversationMemory, 'profileId' | 'project'>): AgentMemory[] {
    const active = this.store.list(memory.profileId).filter((each) => each.status === 'active')
    return [...active.filter((each) => each.project === null), ...active.filter((each) => each.project !== null && each.project === memory.project)]
  }

  // A project's entries are kept under its repository's main checkout, so a worktree's are its
  // repository's; a folder outside git is its own project.
  async projectKey(directory: string): Promise<string> {
    if (!path.isAbsolute(directory)) throw new Rejection('invalid-params', '项目路径必须是绝对路径')
    return (await this.checkout(directory)) ?? path.resolve(directory)
  }

  // Reference projects are read, not worked in: they count only when it has no other.
  private async place(conversation: Conversation): Promise<Place> {
    const reference = conversation.referencePaths ?? []
    const own = conversation.projectPaths.filter((each) => !reference.includes(each))
    const projects = own.length ? own : conversation.projectPaths
    const first = projects[0]
    return { project: first ? await this.projectKey(first) : null, defaultScope: projects.length === 1 ? 'project' : 'everywhere' }
  }

  // ---- as the user reads and edits it

  list(profileId: string): { memories: AgentMemory[]; enabled: boolean } {
    this.profile(profileId)
    return { memories: this.store.list(profileId), enabled: this.store.settings(profileId).enabled }
  }

  // The user's own entry, in use at once: a new one, or the one named rewritten, which keeps where
  // it first came from.
  async save(profileId: string, text: string, project: string | null, id?: string): Promise<AgentMemory> {
    this.profile(profileId)
    const clean = this.clean(text)
    const scope = project === null ? null : await this.projectKey(project)
    const existing = id === undefined ? null : this.store.get(id)
    if (existing && existing.profileId !== profileId) throw new Rejection('memory-not-found', '这条记忆已经不在了')
    return this.write(profileId, { text: clean, project: scope, origin: 'user', status: 'active', source: existing?.source ?? null }, existing).memory
  }

  remove(id: string): void {
    const memory = this.store.get(id)
    this.store.remove(id)
    this.deps.changed(memory.profileId)
  }

  // A waiting entry put to use, if its scope still has room for it.
  accept(id: string): AgentMemory {
    const memory = this.store.get(id)
    if (memory.status === 'active') return memory
    this.requireRoom(this.store.list(memory.profileId), memory.project, memory.text.length)
    const accepted = this.store.update(id, { status: 'active' })
    this.deps.changed(memory.profileId)
    return accepted
  }

  // Everything goes, and the epoch moves on: a run still holding what it read before may write it
  // back, and that must not pass for new.
  clear(profileId: string): void {
    this.profile(profileId)
    this.store.clear(profileId)
    this.deps.changed(profileId)
  }

  // Off keeps the entries; its conversations start without them and cannot write.
  configure(profileId: string, enabled: boolean): void {
    this.profile(profileId)
    this.store.setEnabled(profileId, enabled)
    this.deps.changed(profileId)
  }

  // ---- as an agent writes it, for the conversation it runs in

  // replaces: an entry of its own this one takes the place of, in that entry's scope unless one is
  // given. epoch: the one the memory it was shown was read at; absent, the one recorded with the
  // note the conversation was last given.
  async remember(conversationId: string, input: { text: string; scope?: MemoryScope; replaces?: string; epoch?: number }): Promise<MemoryWrite> {
    const conversation = this.deps.chats.get(conversationId)
    const memory = await this.of(conversationId)
    if (!memory) throw new Rejection('memory-unavailable', '这个会话没有可用的智能体记忆')
    const text = this.clean(input.text)
    const named = input.replaces === undefined ? null : this.store.find(input.replaces)
    // Another agent's entry reads as one that is gone.
    const replacing = named?.profileId === memory.profileId ? named : null
    const project = input.scope || !replacing ? this.scoped(memory, input.scope ?? memory.defaultScope) : replacing.project
    const status = this.waits(conversation, memory.epoch, input.epoch) ? 'pending' : 'active'
    const source = { conversationId, ...(conversation.agentCallId ? { callId: conversation.agentCallId } : {}) }
    const written = this.write(memory.profileId, { text, project, origin: 'agent', status, source }, replacing)
    return input.replaces !== undefined && !replacing && written.outcome === 'saved' ? { ...written, outcome: 'replaced-missing' } : written
  }

  // Where its write would wait for the user it may take back what waits, never an entry in use:
  // whatever could put words in its mouth there could as well have it delete what the user wrote.
  forget(conversationId: string, id: string): void {
    const conversation = this.deps.chats.get(conversationId)
    const profileId = this.profileOf(conversation)
    if (!profileId) throw new Rejection('memory-unavailable', '这个会话没有可用的智能体记忆')
    const memory = this.store.find(id)
    if (!memory || memory.profileId !== profileId) throw new Rejection('memory-not-found', `没有 id 为 ${id} 的记忆，可能已经删掉了`)
    if (memory.status === 'active' && this.waits(conversation, this.store.settings(profileId).epoch)) {
      throw new Rejection('memory-forget-held', '这次运行里不能删除已经生效的记忆（没有人看着、任务来自外部、用过内置浏览器，或记忆在这之后被清空过）；等用户确认的那些可以删。确实该删的，在回复里告诉用户，由用户来删')
    }
    this.store.remove(id)
    this.deps.changed(profileId)
  }

  // A caller leaving an entry for an agent it may call: what the user said of that agent's work is
  // said where the caller hears it, not the agent. Whoever cannot delegate cannot leave one.
  async note(conversationId: string, profileId: string, input: { text: string; scope?: MemoryScope }): Promise<MemoryWrite> {
    const conversation = this.deps.chats.get(conversationId)
    if (!this.deps.profiles.available(conversationId).some((each) => each.id === profileId)) throw new Rejection('agent-call-forbidden', '此会话不能调用这个智能体，也就不能给它留记忆')
    if (!this.store.settings(profileId).enabled) throw new Rejection('memory-off', '这个智能体的记忆已关闭')
    const text = this.clean(input.text)
    const place = await this.place(conversation)
    const project = this.scoped(place, input.scope ?? place.defaultScope)
    return this.write(profileId, { text, project, origin: 'caller', status: this.unconfirmed(conversation) ? 'pending' : 'active', source: { conversationId } }, null)
  }

  // ---- the note a conversation's agent was last given (see AgentMemoryNote)

  frozenNote(conversationId: string): AgentMemoryNote | null { return this.store.note(conversationId) }
  freezeNote(note: AgentMemoryNote): void { this.store.saveNote(note) }
  dropNote(conversationId: string): void { this.store.dropNote(conversationId) }

  // ---- the rules of a write

  private profile(id: string): AgentProfile {
    const profile = this.deps.profiles.saved(id)
    if (!profile) throw new Rejection('profile-not-found', '智能体不存在')
    return profile
  }

  // What is kept is what a model later reads as its own notes: one line of bounded length, and
  // nothing that looks like a secret, which is refused rather than kept with a hole in it.
  private clean(text: string): string {
    const clean = oneLine(text)
    if (!clean) throw new Rejection('invalid-params', '记忆内容不能为空')
    if (clean.length > MAX_MEMORY_CHARS) throw new Rejection('memory-too-long', `一条记忆最多 ${MAX_MEMORY_CHARS} 字，这条有 ${clean.length} 字。写成一句话，或拆成几条分别保存`)
    if (redact(clean).redacted) throw new Rejection('memory-secret', '这条内容里有像密钥或令牌的文字，不能存进记忆。去掉后再保存')
    return clean
  }

  private scoped(place: Place, scope: MemoryScope): string | null {
    if (scope === 'everywhere') return null
    if (place.project === null) throw new Rejection('memory-no-project', '这个会话没有项目，只能存为处处适用的记忆（scope: everywhere）')
    return place.project
  }

  // Whether what the conversation's agent writes now waits for the user: it read the memory before
  // the user cleared it, or nothing vouches for what it has been told since (unconfirmed). epoch:
  // the profile's, now. readAt: the one the memory it was shown was read at, by default the one
  // kept with the note the conversation was last given.
  private waits(conversation: Conversation, epoch: number, readAt = this.store.note(conversation.id)?.epoch ?? epoch): boolean {
    return readAt < epoch || this.unconfirmed(conversation)
  }

  // Whether what its agent writes waits for the user: nobody watches it or the conversation it
  // answers to, either was opened on text from outside (an issue, an automatic investigation, a
  // task from a tracker or a chat platform), or it has read the web in the built-in browser. Any of
  // them can put words in an agent's mouth, and memory is where they would last.
  private unconfirmed(conversation: Conversation): boolean {
    return this.deps.browsed(conversation.id) || [conversation, this.above(conversation)].some((each) => each !== null
      && (this.deps.chats.isUnattended(each.id) || this.fromOutside(each)))
  }

  // Who it answers to: the conversation that delegated to it, or its squad's leader.
  private above(conversation: Conversation): Conversation | null {
    const id = conversation.parentConversationId ?? (conversation.squadRunId ? this.deps.squadRun(conversation.squadRunId)?.leaderConversationId : null)
    if (!id || id === conversation.id) return null
    try { return this.deps.chats.get(id) } catch { return null }
  }

  private fromOutside(conversation: Conversation): boolean {
    if (conversation.source || conversation.autoInvestigationId) return true
    const taskId = conversation.taskId ?? (conversation.squadRunId ? this.deps.squadRun(conversation.squadRunId)?.taskId : null)
    return Boolean(taskId && this.deps.taskFromOutside(taskId))
  }

  private requireRoom(memories: readonly AgentMemory[], project: string | null, length: number, except?: string): void {
    const used = memoryUse(memories.filter((each) => each.id !== except), project)
    const capacity = memoryCapacity(project)
    if (used + length > capacity) {
      throw new Rejection('memory-full', `${project === null ? '处处适用的记忆' : '这个项目的记忆'}最多 ${capacity} 字，已用 ${used} 字，这条 ${length} 字放不下。先把相近的几条合并成一条，或删掉过时的，再保存`)
    }
  }

  // One write, checked against what is kept at this moment: nothing is awaited between the checks
  // and the row, so two agents writing at once cannot both take the last of the room. The same text
  // already kept in that scope is the entry returned, put to use if this write is. replacing: the
  // entry that becomes this one, unless the write waits for the user and that entry is in use,
  // which then stays as it reads until they accept the new one.
  private write(profileId: string, entry: Entry, replacing: AgentMemory | null): MemoryWrite {
    const all = this.store.list(profileId)
    const held = replacing !== null && entry.status === 'pending' && replacing.status === 'active'
    const target = held ? null : replacing
    const twin = all.find((each) => each.id !== target?.id && each.project === entry.project && each.text === entry.text)
    if (twin) {
      const promoted = twin.status === 'pending' && entry.status === 'active'
      if (promoted) this.requireRoom(all, entry.project, entry.text.length, target?.id)
      if (target) this.store.remove(target.id)
      const memory = promoted ? this.store.update(twin.id, { status: 'active', origin: entry.origin, source: entry.source }) : twin
      if (promoted || target) this.deps.changed(profileId)
      return { memory, outcome: 'folded' }
    }
    if (entry.status === 'active') this.requireRoom(all, entry.project, entry.text.length, target?.id)
    else if (all.filter((each) => each.status === 'pending' && each.id !== target?.id).length >= MAX_PENDING_MEMORIES) {
      throw new Rejection('memory-pending-full', `已有 ${MAX_PENDING_MEMORIES} 条记忆在等用户确认，先不要再记，等用户处理后再保存`)
    }
    const memory = target ? this.store.update(target.id, entry) : this.store.add({ profileId, ...entry })
    this.deps.changed(profileId)
    return { memory, outcome: target ? 'replaced' : held ? 'replace-held' : 'saved' }
  }
}
