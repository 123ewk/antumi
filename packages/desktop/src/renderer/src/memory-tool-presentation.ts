import { MEMORY_NOTE_TOOL, antumiToolName, memoryToolKind, parseForgottenMemory, type ChatItem, type ChatToolStatus, type MemoryToolKind } from '@antumi/protocol'
import { localized, t } from './i18n'

type ToolItem = Extract<ChatItem, { kind: 'tool' }>

// An agent writing to its own memory (memory_save, memory_forget), or leaving an entry with an
// agent it may call (antumi_agent_remember), reads in the conversation as what came of it,
// 「记住了」 or 「忘掉了」 with the entry's words, not as a tool and its arguments. A call that has not
// come back, or one core refused (the memory is full, the text looks like a secret), must not read
// as kept.
type MemoryAct = MemoryToolKind | 'note'
const DOING: Record<MemoryAct, string> = localized(() => ({ save: t('memoryTools.save'), forget: t('memoryTools.forget'), note: t('memoryTools.note') }))
const DONE: Record<MemoryAct, string> = localized(() => ({ save: t('memoryTools.saved'), forget: t('memoryTools.forgotten'), note: t('memoryTools.noted') }))
const REFUSED: Record<MemoryAct, string> = localized(() => ({ save: t('memoryTools.notSaved'), forget: t('memoryTools.notForgotten'), note: t('memoryTools.notNoted') }))

function memoryAct(name: string): MemoryAct | null {
  return memoryToolKind(name) ?? (antumiToolName(name) === MEMORY_NOTE_TOOL ? 'note' : null)
}

export function isMemoryTool(name: string): boolean {
  return memoryAct(name) !== null
}

// status: absent where the call is only named, before it has run.
export function memoryToolLabel(name: string, status?: ChatToolStatus): string | null {
  const act = memoryAct(name)
  if (!act) return null
  return status === 'done' ? DONE[act] : status === undefined || status === 'running' ? DOING[act] : REFUSED[act]
}

function argument(input: string | null, key: string): string {
  try {
    const value: unknown = JSON.parse(input ?? 'null')
    const found: unknown = value !== null && typeof value === 'object' ? Reflect.get(value, key) : null
    return typeof found === 'string' ? found.trim() : ''
  } catch {
    return ''
  }
}

// What the row says after the label: the words kept, or the words dropped. A call to drop an entry
// carries only its id, so its words are read from what core answered; the id stands in while it
// runs, where it was refused, and for a call answered before core said them. Arguments cut off
// mid-way leave the driver's own title.
export function memoryToolTitle(tool: Pick<ToolItem, 'name' | 'title' | 'input' | 'output' | 'status'>): string | null {
  const act = memoryAct(tool.name)
  if (!act) return null
  const forgotten = act === 'forget' && tool.status === 'done' && tool.output ? parseForgottenMemory(tool.output) : null
  return forgotten ?? (argument(tool.input, act === 'forget' ? 'id' : 'text') || tool.title)
}

// The saved agent a caller's entry was left with, by its id, for whoever knows its name.
export function memoryNoteProfile(tool: Pick<ToolItem, 'name' | 'input'>): string | null {
  return memoryAct(tool.name) === 'note' ? argument(tool.input, 'profileId') || null : null
}

// A caller's entry kept, naming the agent it was left with; null where the call reads as any other
// memory call does (still running, refused, or for an agent since deleted).
export function memoryNoteLabel(status: ChatToolStatus, agent: string | null): string | null {
  return status === 'done' && agent ? t('memoryTools.notedFor', { name: agent }) : null
}
