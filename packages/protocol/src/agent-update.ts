import { withoutBranchSwitchNote } from './branch-switch'
import { withoutDelegationWritingNote } from './delegation-writing'
import { withoutWorkNote } from './handed-out-work'

// A saved agent's home conversation goes on in the session it has while the user edits the agent,
// and a session taken up again may keep the instructions it began with (Claude Code restores the
// system prompt it first had). So the first message after an edit says who the agent is now and
// what it works by, in the message itself; clients show the message without that.
const PREFIX = '（用户修改了你的配置。从这条消息起，'
const END = '\n（配置说明到此为止。）'

// role: what it is told anew of how it works, where that changed (coming to coordinate, or no longer).
export function agentUpdateMessage(agent: { name: string; instructions?: string | null; role?: string | null }, text: string): string {
  const instructions = agent.instructions?.trim()
  const now = instructions
    ? `你是「${agent.name}」，按下面的工作指令工作，之前收到的工作指令作废：\n${instructions}`
    : `你是「${agent.name}」，之前收到的工作指令作废，现在没有另外的工作指令。`
  return `${PREFIX}${now}${agent.role ? `\n\n${agent.role}` : ''}${END}\n\n${text}`
}

export function hasAgentUpdateNote(text: string): boolean {
  const trimmed = text.trimStart()
  return trimmed.startsWith(PREFIX) && trimmed.includes(END)
}

// What was sent after such a note; any other message whole.
export function withoutAgentUpdateNote(text: string): string {
  if (!hasAgentUpdateNote(text)) return text
  const trimmed = text.trimStart()
  return trimmed.slice(trimmed.indexOf(END, PREFIX.length) + END.length).trimStart()
}

// A message as its sender wrote it, without the notes core put before it for its agent.
export function withoutMessageNotes(text: string): string {
  return withoutBranchSwitchNote(withoutAgentUpdateNote(withoutDelegationWritingNote(withoutWorkNote(text))))
}
