import { afterEach, describe, expect, it } from 'vitest'
import { describeForgottenMemory, type ChatItem } from '@antumi/protocol'
import { toolIconKind, toolLabel, toolTitle } from './chat-tools'
import { setLocale } from './i18n'
import { isMemoryTool, memoryNoteLabel, memoryNoteProfile, memoryToolLabel, memoryToolTitle } from './memory-tool-presentation'

type Tool = Extract<ChatItem, { kind: 'tool' }>
const call = (name: string, input: unknown, status: Tool['status'] = 'done', output: string | null = null) => ({ name, input: JSON.stringify(input), output, status, title: 'driver fallback' })
afterEach(() => setLocale('zh-CN'))

describe('memory tool presentation', () => {
  it('reads a kept entry as remembered, with its words, under both MCP spellings', () => {
    for (const name of ['mcp__antumi__memory_save', 'antumi.memory_save']) {
      const saved = call(name, { text: '提交信息用英文', scope: 'everywhere' })
      expect(toolLabel(saved.name, null, saved.status)).toBe('记住了')
      expect(toolTitle(saved)).toBe('提交信息用英文')
      expect(toolIconKind(name)).toBe('memory')
    }
    expect(toolLabel('antumi.memory_forget', null, 'done')).toBe('忘掉了')
    setLocale('en')
    expect(toolLabel('antumi.memory_save', null, 'done')).toBe('Remembered')
  })

  it('reads a dropped entry by its words, which only core\'s answer carries', () => {
    const answer = describeForgottenMemory('k3f9', '提交信息用英文')
    for (const name of ['mcp__antumi__memory_forget', 'antumi.memory_forget']) expect(toolTitle(call(name, { id: 'k3f9' }, 'done', answer))).toBe('提交信息用英文')
    // Its id while the call runs, where core refused it, and for a call answered without the words:
    // an older conversation, or an older core.
    expect(toolTitle(call('antumi.memory_forget', { id: 'k3f9' }, 'running'))).toBe('k3f9')
    expect(toolTitle(call('antumi.memory_forget', { id: 'k3f9' }, 'failed', '没能删掉：没有 id 为 k3f9 的记忆，可能已经删掉了'))).toBe('k3f9')
    expect(toolTitle(call('antumi.memory_forget', { id: 'k3f9' }, 'done', describeForgottenMemory('k3f9')))).toBe('k3f9')
    expect(toolTitle(call('antumi.memory_forget', { id: 'k3f9' }))).toBe('k3f9')
    // What saving answers is never read as the entry's words.
    expect(toolTitle(call('antumi.memory_save', { text: '回复用中文' }, 'done', answer))).toBe('回复用中文')
  })

  it('never reads as kept while the call runs or after core refused it', () => {
    expect(toolLabel('antumi.memory_save', null, 'running')).toBe('存入记忆')
    expect(toolLabel('antumi.memory_save')).toBe('存入记忆')
    expect((['failed', 'denied', 'interrupted'] as const).map((status) => memoryToolLabel('antumi.memory_save', status))).toEqual(['没记住', '没记住', '没记住'])
    expect(toolLabel('antumi.memory_forget', null, 'failed')).toBe('没忘掉')
  })

  it('reads a caller\'s entry for an agent it may call as a note left with that agent', () => {
    const PROFILE = '44444444-4444-4444-8444-444444444444'
    for (const name of ['mcp__antumi__antumi_agent_remember', 'antumi.antumi_agent_remember']) {
      const noted = call(name, { profileId: PROFILE, text: '审阅时先看测试', scope: 'project' })
      expect(isMemoryTool(name)).toBe(true)
      expect(toolLabel(name, null, 'done')).toBe('给智能体留了一条记忆')
      expect(toolTitle(noted)).toBe('审阅时先看测试')
      expect(memoryNoteProfile(noted)).toBe(PROFILE)
      expect(toolIconKind(name)).toBe('memory')
    }
    expect(memoryNoteLabel('done', '审查员')).toBe('给 审查员 留了一条记忆')
    // Unnamed while it is not kept, and for an agent since deleted.
    expect([memoryNoteLabel('running', '审查员'), memoryNoteLabel('failed', '审查员'), memoryNoteLabel('done', null)]).toEqual([null, null, null])
    expect(toolLabel('antumi.antumi_agent_remember', null, 'failed')).toBe('没留下记忆')
    expect(memoryNoteProfile(call('antumi.memory_save', { profileId: PROFILE, text: 'x' }))).toBeNull()
  })

  it('keeps the driver title when the arguments were cut off, and leaves other tools alone', () => {
    expect(memoryToolTitle({ ...call('antumi.memory_save', null), input: '{"text":"提交信' })).toBe('driver fallback')
    expect(memoryToolTitle({ ...call('antumi.memory_save', null), input: null })).toBe('driver fallback')
    for (const name of ['mcp__other__memory_save', 'antumi.memory_future', 'Read']) {
      expect(isMemoryTool(name)).toBe(false)
      expect(memoryToolLabel(name, 'done')).toBeNull()
      expect(memoryToolTitle(call(name, { text: 'x' }))).toBeNull()
    }
    expect(toolIconKind('mcp__other__memory_save')).toBe('tool')
    expect(toolTitle(call('Read', { text: 'x' }))).toBe('driver fallback')
  })
})
