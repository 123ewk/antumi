import { describe, expect, it } from 'vitest'
import { agentUpdateMessage, hasAgentUpdateNote, withoutAgentUpdateNote, withoutMessageNotes } from './agent-update'
import { branchSwitchMessage } from './branch-switch'
import { delegationWritingMessage } from './delegation-writing'

describe('the note that tells an agent it was edited', () => {
  it('says who it is now and what it works by, ahead of the message, and comes off again', () => {
    const message = agentUpdateMessage({ name: '夜班', instructions: '先看失败的检查。\n\n再看日志。' }, '看一圈')
    expect(message).toContain('你是「夜班」')
    expect(message).toContain('先看失败的检查。\n\n再看日志。')
    expect(message.endsWith('\n\n看一圈')).toBe(true)
    expect(hasAgentUpdateNote(message)).toBe(true)
    expect(withoutAgentUpdateNote(message)).toBe('看一圈')
  })

  it('says how it works now where that changed, inside the note', () => {
    const message = agentUpdateMessage({ name: '夜班', instructions: '先看检查。', role: '你只协调。' }, '看一圈')
    expect(message).toContain('先看检查。\n\n你只协调。')
    expect(withoutAgentUpdateNote(message)).toBe('看一圈')
  })

  it('says so when the agent is left with no instructions of its own', () => {
    const message = agentUpdateMessage({ name: '夜班', instructions: ' ' }, '看一圈')
    expect(message).toContain('现在没有另外的工作指令')
    expect(withoutAgentUpdateNote(message)).toBe('看一圈')
  })

  it('leaves any other message whole, one that quotes the note included', () => {
    expect(withoutAgentUpdateNote('看一圈')).toBe('看一圈')
    const quoted = `它收到了这个：${agentUpdateMessage({ name: '夜班' }, '看一圈')}`
    expect(hasAgentUpdateNote(quoted)).toBe(false)
    expect(withoutAgentUpdateNote(quoted)).toBe(quoted)
  })

  it('comes off with the other notes core puts before a message', () => {
    const sent = delegationWritingMessage(['Developer 在 /work/app'], agentUpdateMessage({ name: '夜班', instructions: '先看检查。' }, branchSwitchMessage(['app 现在在分支 main'], '看一圈')))
    expect(withoutMessageNotes(sent)).toBe('看一圈')
    expect(withoutMessageNotes('看一圈')).toBe('看一圈')
  })
})
