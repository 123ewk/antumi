import { describe, expect, it } from 'vitest'
import { AgentMemory, MAX_EVERYWHERE_MEMORY_CHARS, MAX_PROJECT_MEMORY_CHARS, MemoryWrite, describeForgottenMemory, memoryCapacity, memoryToolKind, memoryToolName, memoryUse, parseForgottenMemory } from './agent-memory'
import { MOBILE_METHODS, MOBILE_NOTIFICATIONS } from './mobile-access'
import { CORE_FEATURES, isRpcMethod, rpcNotificationSchemas, rpcSchemas } from './rpc'

const memory = {
  id: '3fa9c21b', profileId: '11111111-1111-4111-8111-111111111111', project: null, text: '提交前先跑 pnpm typecheck',
  origin: 'agent', status: 'active', source: { conversationId: '22222222-2222-4222-8222-222222222222' }, createdAt: 1, updatedAt: 1
}

describe('an agent\'s memory', () => {
  it('reads an origin or a status a newer core added as the least trusted, and as not in use', () => {
    expect(AgentMemory.parse({ ...memory, origin: 'reviewer', status: 'archived' })).toMatchObject({ origin: 'agent', status: 'pending' })
    expect(MemoryWrite.parse({ memory, outcome: 'merged' }).outcome).toBe('saved')
  })

  it('says which entry a waiting one is to replace, and reads one that says nothing as replacing none', () => {
    expect(AgentMemory.parse({ ...memory, status: 'pending', replaces: '9b12ee07' }).replaces).toBe('9b12ee07')
    expect(AgentMemory.parse(memory)).not.toHaveProperty('replaces')
    expect(MemoryWrite.parse({ memory: { ...memory, status: 'pending', replaces: '9b12ee07' }, outcome: 'replace-held' })).toMatchObject({ outcome: 'replace-held', memory: { replaces: '9b12ee07' } })
  })

  it('counts only the entries in use of the scope asked about', () => {
    const entries = [
      { project: null, status: 'active', text: 'abcd' }, { project: null, status: 'pending', text: 'waiting' },
      { project: '/code/app', status: 'active', text: 'ab' }, { project: '/code/api', status: 'active', text: 'abcdefgh' }
    ] as const
    expect(memoryUse(entries, null)).toBe(4)
    expect(memoryUse(entries, '/code/app')).toBe(2)
    expect(memoryCapacity(null)).toBe(MAX_EVERYWHERE_MEMORY_CHARS)
    expect(memoryCapacity('/code/app')).toBe(MAX_PROJECT_MEMORY_CHARS)
  })

  it('names its tools as each agent calls them, and no other tool as one of them', () => {
    expect(memoryToolName('save')).toBe('memory_save')
    expect(memoryToolKind('mcp__antumi__memory_save')).toBe('save')
    expect(memoryToolKind('antumi.memory_forget')).toBe('forget')
    expect(memoryToolKind('mcp__other__memory_save')).toBeNull()
    expect(memoryToolKind('mcp__antumi__user_todo_add')).toBeNull()
  })

  it('tells an agent which words it dropped, for a client to read back', () => {
    const told = describeForgottenMemory('3fa9c21b', '提交信息用英文：不超过 72 个字符。')
    expect(told).toBe('已删掉 id 3fa9c21b 那条记忆：提交信息用英文：不超过 72 个字符。')
    expect(parseForgottenMemory(`${told}\n`)).toBe('提交信息用英文：不超过 72 个字符。')
    // A core that hands no words back says the id alone, as does every other result.
    expect(describeForgottenMemory('3fa9c21b')).toBe('已删掉 id 3fa9c21b 那条记忆。')
    expect(['已删掉 id 3fa9c21b 那条记忆。', '没能删掉：没有 id 为 3fa9c21b 的记忆，可能已经删掉了', ''].map(parseForgottenMemory)).toEqual([null, null, null])
  })
})

describe('agentMemories.*', () => {
  const methods = ['list', 'save', 'remove', 'accept', 'clear', 'configure', 'scope', 'remember', 'forget', 'note', 'readHistory'].map((name) => `agentMemories.${name}`)

  it('is a feature of its own, kept off phones', () => {
    expect(CORE_FEATURES).toContain('agent-memory')
    for (const method of methods) {
      expect(isRpcMethod(method), method).toBe(true)
      expect(Object.hasOwn(MOBILE_METHODS, method), method).toBe(false)
    }
    // Every one of them, so that one added later is not left out of this by its name.
    expect(Object.keys(rpcSchemas).filter((method) => method.startsWith('agentMemories.')).sort()).toEqual([...methods].sort())
    expect(MOBILE_NOTIFICATIONS.has('agentMemories.changed')).toBe(false)
    expect(rpcNotificationSchemas['agentMemories.changed'].parse({ profileId: memory.profileId })).toEqual({ profileId: memory.profileId })
  })

  it('takes the user\'s entry for everywhere or for a project, and an agent\'s for its conversation', () => {
    const { profileId } = memory
    const conversationId = memory.source.conversationId
    expect(rpcSchemas['agentMemories.save'].params.parse({ profileId, text: '  用中文回复  ', project: null })).toEqual({ profileId, text: '用中文回复', project: null })
    expect(rpcSchemas['agentMemories.save'].params.safeParse({ profileId, text: '用中文回复' }).success).toBe(false)
    expect(rpcSchemas['agentMemories.remember'].params.parse({ conversationId, text: 'x' })).toEqual({ conversationId, text: 'x' })
    // How fresh the memory it read was is not the caller's to say: core goes by its own record.
    expect(rpcSchemas['agentMemories.remember'].params.parse({ conversationId, text: 'x', scope: 'everywhere', replaces: '3fa9c21b', epoch: 2 }))
      .toEqual({ conversationId, text: 'x', scope: 'everywhere', replaces: '3fa9c21b' })
    expect(rpcSchemas['agentMemories.remember'].params.safeParse({ conversationId, text: 'x', scope: 'user' }).success).toBe(false)
    expect(rpcSchemas['agentMemories.note'].params.safeParse({ conversationId, text: 'x' }).success).toBe(false)
    expect(rpcSchemas['agentMemories.list'].result.parse({ memories: [memory], enabled: true }).memories[0]?.id).toBe('3fa9c21b')
    expect(rpcSchemas['agentMemories.remember'].result.parse({ memory, outcome: 'replaced-missing' }).outcome).toBe('replaced-missing')
    // What an agent dropped comes back by its words; an older core answers without them.
    expect(rpcSchemas['agentMemories.forget'].result.parse({ ok: true, text: memory.text })).toEqual({ ok: true, text: memory.text })
    expect(rpcSchemas['agentMemories.forget'].result.parse({ ok: true })).toEqual({ ok: true })
    // What the history tools handed a conversation's agent: whose words, never the words.
    expect(rpcSchemas['agentMemories.readHistory'].params.parse({ conversationId, tasks: ['task-1'] })).toEqual({ conversationId, tasks: ['task-1'] })
    expect(rpcSchemas['agentMemories.readHistory'].params.parse({ conversationId, conversations: [conversationId], text: 'x' })).toEqual({ conversationId, conversations: [conversationId] })
  })
})
