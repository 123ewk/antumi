import { z } from 'zod'
import { antumiToolName } from './chat'

// What a saved agent (AgentProfile) keeps from one run to the next, held by core rather than in a
// file its CLI edits: agents run in a dozen CLIs, some read-only, and core may be on another
// machine. Few and short on purpose: everything active reaches the agent each time it starts, so
// the limits are enforced when an entry is written, not when it is read.

// One entry: a single line.
export const MAX_MEMORY_CHARS = 400
// The active entries of one agent, by where they apply: everywhere, and in each project.
export const MAX_EVERYWHERE_MEMORY_CHARS = 2_000
export const MAX_PROJECT_MEMORY_CHARS = 3_000
// Entries of one agent waiting for the user to accept them.
export const MAX_PENDING_MEMORIES = 20

// Who wrote it: the agent itself, the user, or another agent that calls it leaving it a note.
export const MEMORY_ORIGINS = ['agent', 'user', 'caller'] as const
export const MemoryOrigin = z.enum(MEMORY_ORIGINS)
export type MemoryOrigin = z.infer<typeof MemoryOrigin>

// pending: written where nobody watched or outside text was read, so it reaches no agent until the
// user accepts it.
export const MEMORY_STATUSES = ['active', 'pending'] as const
export const MemoryStatus = z.enum(MEMORY_STATUSES)
export type MemoryStatus = z.infer<typeof MemoryStatus>

// Where an agent's write applies: the project its conversation works in, or wherever it runs.
export const MemoryScope = z.enum(['project', 'everywhere'])
export type MemoryScope = z.infer<typeof MemoryScope>

// Short enough for an agent to quote back (memory_forget, replaces); not a UUID.
export const MemoryId = z.string().trim().min(1).max(64)
// As sent; core makes it one line and holds it to MAX_MEMORY_CHARS, refusing with a reason an
// agent can act on rather than as invalid params.
export const MemoryInput = z.string().trim().min(1).max(4_000)

export const AgentMemorySource = z.object({
  conversationId: z.string(),
  // The delegation the conversation ran, when it was one.
  callId: z.string().optional()
})
export type AgentMemorySource = z.infer<typeof AgentMemorySource>

export const AgentMemory = z.object({
  id: z.string(),
  profileId: z.string(),
  // null: applies everywhere. Else the main checkout of the project it applies in, as an absolute
  // path on core's machine: a worktree's entries are its repository's.
  project: z.string().nullable(),
  text: z.string(),
  // A value a newer core adds reads as the least trusted, and as not yet in use.
  origin: MemoryOrigin.catch('agent'),
  status: MemoryStatus.catch('pending'),
  // The conversation it was written in; null for what the user typed.
  source: AgentMemorySource.nullable(),
  // The entry in use it was written to take the place of, while it waits: accepted by the user
  // (agentMemories.accept), it does, and that entry goes in the same step. Put to use any other
  // way, it replaces nothing. Absent on every other entry, and from an older core.
  replaces: z.string().optional(),
  createdAt: z.number(),
  updatedAt: z.number()
})
export type AgentMemory = z.infer<typeof AgentMemory>

// What became of an agent's write. folded: the same text was already kept there, and that entry is
// the one returned. replaced: the entry it named now reads as this text. replaced-missing: that
// entry was gone, so this is a new one. replace-held: the write waits for the user, and the entry
// it named stays as it was until they accept it, when this one takes its place (AgentMemory.replaces).
// replace-refused: the write waits, and the entry it named is not its to replace even then, the
// user's own, or one named with words another conversation already keeps: that entry stays, and
// the one returned, new or already kept, holds the words without its name.
export const MemoryWriteOutcome = z.enum(['saved', 'folded', 'replaced', 'replaced-missing', 'replace-held', 'replace-refused'])
export type MemoryWriteOutcome = z.infer<typeof MemoryWriteOutcome>
export const MemoryWrite = z.object({ memory: AgentMemory, outcome: MemoryWriteOutcome.catch('saved') })
export type MemoryWrite = z.infer<typeof MemoryWrite>

// The memory a conversation runs with, as core works it out. project: where its project entries
// are kept, the main checkout of its first project, or null when it has none and only what applies
// everywhere reaches it. defaultScope: where its agent's write goes unless it says. epoch: the
// agent's, now.
export const ConversationMemory = z.object({ profileId: z.string(), project: z.string().nullable(), defaultScope: MemoryScope, epoch: z.number() })
export type ConversationMemory = z.infer<typeof ConversationMemory>

// The cap on the active entries of one scope.
export function memoryCapacity(project: string | null): number {
  return project === null ? MAX_EVERYWHERE_MEMORY_CHARS : MAX_PROJECT_MEMORY_CHARS
}

// How much of that cap a scope's active entries take.
export function memoryUse(memories: readonly Pick<AgentMemory, 'project' | 'status' | 'text'>[], project: string | null): number {
  return memories.reduce((sum, memory) => sum + (memory.status === 'active' && memory.project === project ? memory.text.length : 0), 0)
}

// The agent's own tools for it, through Antumi's MCP server.
export const MEMORY_TOOLS = ['save', 'forget'] as const
export type MemoryToolKind = (typeof MEMORY_TOOLS)[number]
export function memoryToolName(kind: MemoryToolKind): string {
  return `memory_${kind}`
}
export function memoryToolKind(name: string): MemoryToolKind | null {
  const own = antumiToolName(name)
  return MEMORY_TOOLS.find((kind) => own === memoryToolName(kind)) ?? null
}

// What dropping an entry tells its agent, with the words that went: the call names only an id. A
// client reads them back with parseForgottenMemory for the call's row. text: absent where core
// handed none back.
export function describeForgottenMemory(id: string, text?: string): string {
  return text ? `已删掉 id ${id} 那条记忆：${text}` : `已删掉 id ${id} 那条记忆。`
}

const FORGOTTEN = /^已删掉 id \S+ 那条记忆：(.+)$/
export function parseForgottenMemory(output: string): string | null {
  return FORGOTTEN.exec(output.trim())?.[1] ?? null
}

// A caller's tool for leaving an entry with an agent it may call, beside the tools it delegates with.
export const MEMORY_NOTE_TOOL = 'antumi_agent_remember'
