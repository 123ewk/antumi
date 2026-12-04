import type { AgentCall } from './agent-profile'
import { AGENT_CALL_TOOLS } from './agent-profile'
import { openQuestion } from './caller-question'
import type { SquadCall } from './squad-call'
import type { TaskCall } from './task-call'

// What a conversation handed out, each by where it stands for the caller (feature agent-work-tools):
// owner, waiting on the user (an approval or a question only the user may answer); caller, on the
// caller's answer to its question; running, queued or at work; review, handed back and not
// accepted; ended, nothing more to come.
export type HandedOutWaits = 'owner' | 'caller' | 'running' | 'review' | 'ended'
export type HandedOutKind = 'agent' | 'team' | 'task'
export type HandedOutItem = { kind: HandedOutKind; id: string; name: string; title: string; state: string; waits: HandedOutWaits; updatedAt: number }

const titleOf = (text: string) => {
  const line = text.trim().split('\n')[0] ?? ''
  return line.length > 80 ? `${line.slice(0, 80)}…` : line
}

export function handedOutItems({ calls = [], teams = [], tasks = [] }: { calls?: readonly AgentCall[]; teams?: readonly SquadCall[]; tasks?: readonly TaskCall[] }): HandedOutItem[] {
  return [
    ...calls.map((call): HandedOutItem => ({ kind: 'agent', id: call.id, name: call.profile.name, title: titleOf(call.instruction), state: call.state, updatedAt: call.updatedAt,
      waits: call.state === 'awaiting' ? (openQuestion(call) ? 'caller' : 'owner') : ['queued', 'starting', 'running'].includes(call.state) ? 'running' : 'ended' })),
    ...teams.map((call): HandedOutItem => ({ kind: 'team', id: call.id, name: call.squad.name, title: titleOf(call.instruction), state: call.state, updatedAt: call.updatedAt,
      waits: call.state === 'awaiting' || call.state === 'paused' ? 'owner' : call.state === 'review' ? 'review' : ['queued', 'starting', 'running'].includes(call.state) ? 'running' : 'ended' })),
    ...tasks.map((call): HandedOutItem => ({ kind: 'task', id: call.id, name: call.name, title: titleOf(call.title), state: call.state, updatedAt: call.updatedAt,
      waits: call.state === 'awaiting' ? (openQuestion(call) ? 'caller' : 'owner') : call.state === 'review' ? 'review' : ['queued', 'starting', 'running'].includes(call.state) ? 'running' : 'ended' }))
  ]
}

// The note a caller's next message carries when what it handed out stands otherwise than it was
// last told (told: the signature then, null for never): nothing when it stands as it did. What
// waits on the user comes first, then what waits on the caller, what runs, and what came back.
export function workNote(items: readonly HandedOutItem[], told: string | null): { text: string; signature: string } | null {
  const open = items.filter((item) => item.waits !== 'ended')
  const signature = JSON.stringify(open.map((item) => [item.kind, item.id, item.waits]).sort((a, b) => `${a[0]}${a[1]}`.localeCompare(`${b[0]}${b[1]}`)))
  if (signature === (told ?? '[]')) return null
  if (!open.length) return { signature, text: '派出的活都已经结束，没有还在进行的。' }
  const label = (item: HandedOutItem) => item.kind === 'task' ? `任务「${item.title}」（交给 ${item.name}，callId ${item.id}）`
    : item.kind === 'team' ? `团队 ${item.name}：${item.title}（callId ${item.id}）` : `${item.name}：${item.title}（callId ${item.id}）`
  const sections: [HandedOutWaits, string, (item: HandedOutItem) => string][] = [
    ['owner', '在等用户处理（要用户确认的操作或只有用户能答的问题，你答不了，可以提醒用户去处理）：', label],
    ['caller', `在等你回答（用 ${AGENT_CALL_TOOLS.reply} 回答）：`, label],
    ['running', '在进行：', label],
    ['review', '交回了、等用户验收：', label]
  ]
  const lines = sections.flatMap(([waits, heading, line]) => {
    const listed = open.filter((item) => item.waits === waits)
    return listed.length ? [heading, ...listed.map((item) => `- ${line(item)}`)] : []
  })
  return { signature, text: lines.join('\n') }
}

const PREFIX = '（派出的活现在的情况，由 Antumi 附上，不是用户说的话：\n'
const END = '\n对还开着的活的后续要求，发给原来的成员或任务；情况说明到此为止。）'

// The note ahead of the message; clients show the message without it (withoutMessageNotes).
export function workNoteMessage(note: string, text: string): string {
  return `${PREFIX}${note}${END}\n\n${text}`
}

export function hasWorkNote(text: string): boolean {
  const trimmed = text.trimStart()
  return trimmed.startsWith(PREFIX) && trimmed.includes(END)
}

// What was sent after such a note; any other message whole.
export function withoutWorkNote(text: string): string {
  if (!hasWorkNote(text)) return text
  const trimmed = text.trimStart()
  return trimmed.slice(trimmed.indexOf(END, PREFIX.length) + END.length).trimStart()
}
