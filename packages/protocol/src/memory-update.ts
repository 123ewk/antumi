// What a conversation's agent is told of its memory once the memory changed after its session was
// given it: the session goes on with the memory note it started with (Claude Code and Codex keep
// their first instructions when resumed), so an entry saved since (on the memory page, by another
// conversation, by the review) would not reach it until a new conversation. The next turn's
// message says only what changed, so the note the session started with, and the prompt cache
// behind it, stays as it was.

// An entry as the agent read it: its id and the line it was given as (memoryLine in core).
export type KnownMemory = { id: string; line: string }
export type MemoryChanges = { added: KnownMemory[]; removed: KnownMemory[] }

// added: in use now and not known, or known with other words (an entry rewritten keeps its id);
// removed: known and no longer in use. own: ids the conversation's own agent wrote, which it knows
// without being told.
export function memoryChanges(known: readonly KnownMemory[], current: readonly KnownMemory[], own: ReadonlySet<string> = new Set()): MemoryChanges {
  const was = new Map(known.map((entry) => [entry.id, entry.line]))
  const now = new Set(current.map((entry) => entry.id))
  return {
    added: current.filter((entry) => !own.has(entry.id) && was.get(entry.id) !== entry.line),
    removed: known.filter((entry) => !now.has(entry.id))
  }
}

export function hasMemoryChanges(changes: MemoryChanges): boolean {
  return changes.added.length > 0 || changes.removed.length > 0
}

const PREFIX = '（Antumi：你的记忆有更新，由 Antumi 附上，不是用户说的话。'
const END = '\n记忆更新到此为止。）'

// The note ahead of the message, its entries one to a line; clients show the message without it
// (withoutMessageNotes).
export function memoryUpdateMessage(changes: MemoryChanges, text: string): string {
  const parts = [
    ...(changes.added.length ? [`新增：\n${changes.added.map((entry) => entry.line).join('\n')}`] : []),
    ...(changes.removed.length ? [`已删除：\n${changes.removed.map((entry) => entry.line).join('\n')}`] : [])
  ]
  return `${PREFIX}\n${parts.join('\n')}${END}\n\n${text}`
}

export function hasMemoryUpdateNote(text: string): boolean {
  const trimmed = text.trimStart()
  return trimmed.startsWith(PREFIX) && trimmed.includes(END, PREFIX.length)
}

// What was sent after such a note; any other message whole.
export function withoutMemoryUpdateNote(text: string): string {
  if (!hasMemoryUpdateNote(text)) return text
  const trimmed = text.trimStart()
  return trimmed.slice(trimmed.indexOf(END, PREFIX.length) + END.length).trimStart()
}
