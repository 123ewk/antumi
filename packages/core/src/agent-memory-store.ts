import { randomBytes } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { AgentMemory, AgentMemorySource, type MemoryOrigin, type MemoryStatus } from '@antumi/protocol'
import { Rejection } from './rejection'

const COLUMNS = 'id, profile_id AS profileId, project, text, origin, status, source, created_at AS createdAt, updated_at AS updatedAt'
const Row = AgentMemory.omit({ source: true }).extend({ source: z.string().nullable() })
const Settings = z.object({ enabled: z.number(), epoch: z.number() })

export type MemoryFields = { profileId: string; project: string | null; text: string; origin: MemoryOrigin; status: MemoryStatus; source: AgentMemorySource | null }
// enabled: whether the agent's conversations run with its memory. epoch: how many times the user
// cleared it, so a run that read it before then can be told from one that read it since.
export type MemorySettings = { enabled: boolean; epoch: number }
// The memory a conversation's agent was last given, as it was written into its instructions: kept
// so the same provider session is given the same text again. epoch: the one it was read at.
export const AgentMemoryNote = z.object({
  conversationId: z.string(), providerSessionId: z.string().nullable(), epoch: z.number(), builtAt: z.number(), note: z.string()
})
export type AgentMemoryNote = z.infer<typeof AgentMemoryNote>

function parse(row: unknown): AgentMemory {
  const { source, ...rest } = Row.parse(row)
  return { ...rest, source: source === null ? null : AgentMemorySource.parse(JSON.parse(source)) }
}

// Every saved agent's memory, in the tables TaskStore's migrations create. It holds no rule: what
// may be written, and by whom, is AgentMemoryService's.
export class AgentMemoryStore {
  private readonly db: DatabaseSync
  constructor(file: string, private readonly now: () => number = Date.now) {
    this.db = new DatabaseSync(file)
    this.db.exec('PRAGMA journal_mode = WAL')
  }

  close(): void {
    this.db.close()
  }

  // Oldest first, as they were written.
  list(profileId: string): AgentMemory[] {
    return this.db.prepare(`SELECT ${COLUMNS} FROM agent_memories WHERE profile_id = ? ORDER BY created_at, rowid`).all(profileId).map(parse)
  }

  find(id: string): AgentMemory | null {
    const row = this.db.prepare(`SELECT ${COLUMNS} FROM agent_memories WHERE id = ?`).get(id)
    return row ? parse(row) : null
  }

  get(id: string): AgentMemory {
    const memory = this.find(id)
    if (!memory) throw new Rejection('memory-not-found', '这条记忆已经不在了')
    return memory
  }

  add(fields: MemoryFields): AgentMemory {
    const at = this.now()
    // Eight hex digits an agent can quote back; one already taken is drawn again.
    let id = randomBytes(4).toString('hex')
    while (this.find(id)) id = randomBytes(4).toString('hex')
    this.db.prepare('INSERT INTO agent_memories (id, profile_id, project, text, origin, status, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, fields.profileId, fields.project, fields.text, fields.origin, fields.status, fields.source ? JSON.stringify(fields.source) : null, at, at)
    return this.get(id)
  }

  update(id: string, patch: Partial<Omit<MemoryFields, 'profileId'>>): AgentMemory {
    const next = { ...this.get(id), ...patch }
    this.db.prepare('UPDATE agent_memories SET project = ?, text = ?, origin = ?, status = ?, source = ?, updated_at = ? WHERE id = ?')
      .run(next.project, next.text, next.origin, next.status, next.source ? JSON.stringify(next.source) : null, this.now(), id)
    return this.get(id)
  }

  remove(id: string): void {
    this.db.prepare('DELETE FROM agent_memories WHERE id = ?').run(id)
  }

  settings(profileId: string): MemorySettings {
    const row = this.db.prepare('SELECT enabled, epoch FROM agent_memory_settings WHERE profile_id = ?').get(profileId)
    if (!row) return { enabled: true, epoch: 0 }
    const { enabled, epoch } = Settings.parse(row)
    return { enabled: enabled !== 0, epoch }
  }

  setEnabled(profileId: string, enabled: boolean): void {
    this.db.prepare('INSERT INTO agent_memory_settings (profile_id, enabled) VALUES (?, ?) ON CONFLICT(profile_id) DO UPDATE SET enabled = excluded.enabled')
      .run(profileId, enabled ? 1 : 0)
  }

  // Every entry goes and the epoch moves on, together: a run that read the memory before cannot
  // pass for one that read it after.
  clear(profileId: string): MemorySettings {
    this.db.exec('BEGIN')
    try {
      this.db.prepare('DELETE FROM agent_memories WHERE profile_id = ?').run(profileId)
      this.db.prepare('INSERT INTO agent_memory_settings (profile_id, epoch) VALUES (?, 1) ON CONFLICT(profile_id) DO UPDATE SET epoch = epoch + 1').run(profileId)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    return this.settings(profileId)
  }

  note(conversationId: string): AgentMemoryNote | null {
    const row = this.db.prepare('SELECT conversation_id AS conversationId, provider_session_id AS providerSessionId, epoch, built_at AS builtAt, note FROM agent_memory_notes WHERE conversation_id = ?').get(conversationId)
    return row ? AgentMemoryNote.parse(row) : null
  }

  saveNote(note: AgentMemoryNote): void {
    this.db.prepare(`INSERT INTO agent_memory_notes (conversation_id, provider_session_id, epoch, built_at, note) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(conversation_id) DO UPDATE SET provider_session_id = excluded.provider_session_id, epoch = excluded.epoch, built_at = excluded.built_at, note = excluded.note`)
      .run(note.conversationId, note.providerSessionId, note.epoch, note.builtAt, note.note)
  }

  // The conversation is gone; nothing reads its note again.
  dropNote(conversationId: string): void {
    this.db.prepare('DELETE FROM agent_memory_notes WHERE conversation_id = ?').run(conversationId)
  }

  // Outside content reached the conversation; said once, it stays said (AgentMemoryService.readOutside).
  markOutside(conversationId: string): void {
    this.db.prepare('INSERT INTO conversation_outside_content (conversation_id, at) VALUES (?, ?) ON CONFLICT(conversation_id) DO NOTHING').run(conversationId, this.now())
  }

  outside(conversationId: string): boolean {
    return this.db.prepare('SELECT 1 FROM conversation_outside_content WHERE conversation_id = ?').get(conversationId) !== undefined
  }

  dropOutside(conversationId: string): void {
    this.db.prepare('DELETE FROM conversation_outside_content WHERE conversation_id = ?').run(conversationId)
  }
}
