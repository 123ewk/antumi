import { useEffect } from 'react'
import { RpcError, memoryCapacity, memoryUse, type AgentMemory, type Conversation, type RpcConnection } from '@antumi/protocol'
import { changeAgentMemories, useAgentMemorySupported, useCore, watchAgentMemories, type AgentMemoryList } from './core-store'
import { getLocale, t } from './i18n'
import { reasonText } from './labels'

// A saved agent's memory as the app shows it: core keeps it and every rule of it (agent-memory.ts
// in protocol), and this only reads it into the groups a person looks through.

// An agent's memory, asked of core by the first thing to show it and kept current from then on.
// Null until core answers, where core keeps none, and for an agent that is not a saved one.
export function useAgentMemories(profileId: string | null): AgentMemoryList | null {
  const rpc = useCore((s) => s.rpc)
  const supported = useAgentMemorySupported()
  useEffect(() => {
    if (rpc && supported && profileId) watchAgentMemories(rpc, profileId)
  }, [rpc, supported, profileId])
  return useCore((s) => (supported && profileId ? s.agentMemories[profileId] ?? null : null))
}

// A project is named by its folder; its path is a hover away.
export function memoryProjectName(project: string): string {
  return project.split(/[\\/]/).filter(Boolean).at(-1) ?? project
}

export type MemoryGroup = { project: string | null; memories: AgentMemory[]; used: number; capacity: number }

// The entries in use by where they apply, in the order an agent is given them: what applies
// everywhere, then each project in the order it first got an entry.
export function memoryGroups(memories: readonly AgentMemory[]): MemoryGroup[] {
  const active = memories.filter((memory) => memory.status === 'active')
  const projects = [...new Set(active.flatMap((memory) => memory.project ?? []))]
  return [null, ...projects].flatMap((project) => {
    const own = active.filter((memory) => memory.project === project)
    return own.length > 0 ? [{ project, memories: own, used: memoryUse(memories, project), capacity: memoryCapacity(project) }] : []
  })
}

// Where a new entry may go: everywhere, or a project the agent already remembers something of,
// waiting ones included.
export function memoryScopes(memories: readonly AgentMemory[]): (string | null)[] {
  return [null, ...new Set(memories.flatMap((memory) => memory.project ?? []))]
}

// A scope this close to its limit has room for an entry or two at most.
const NEARLY_FULL = 0.9
export function memoryNearlyFull(group: Pick<MemoryGroup, 'used' | 'capacity'>): boolean {
  return group.used >= group.capacity * NEARLY_FULL
}

export function memoryCount(count: number): string {
  return count.toLocaleString(getLocale())
}

// What a delegation left in its agent's memory, in use and still waiting: null when nothing.
export function callMemories(memories: readonly AgentMemory[], callId: string): { kept: number; waiting: number } | null {
  const own = memories.filter((memory) => memory.source?.callId === callId)
  const waiting = own.filter((memory) => memory.status === 'pending').length
  return own.length > 0 ? { kept: own.length - waiting, waiting } : null
}

export function callMemoriesText({ kept, waiting }: { kept: number; waiting: number }): string {
  if (waiting === 0) return t('AgentMemories.callKept', { count: kept })
  return kept === 0 ? t('AgentMemories.callWaiting', { count: waiting }) : t('AgentMemories.callKeptAndWaiting', { kept, waiting })
}

// The project a conversation works in, to offer as where an entry applies: its first that is not
// only there to be read. core files the entry under that project's main checkout.
export function workedInProject(conversation: Pick<Conversation, 'projectPaths' | 'referencePaths'> | undefined): string | null {
  const paths = conversation?.projectPaths ?? []
  return paths.find((path) => !conversation?.referencePaths?.includes(path)) ?? paths[0] ?? null
}

// Why core refused, in words for the form the entry was typed in rather than a toast over the page.
export function memoryProblemText(error: unknown): string {
  if (error instanceof RpcError && error.reason) return reasonText(error.reason, error.message)
  return error instanceof Error ? error.message : String(error)
}

// The user's own entry, new or the one named rewritten, shown at once where it was kept; else why
// core refused it.
export async function saveAgentMemory(rpc: RpcConnection | null, entry: { profileId: string; id?: string; text: string; project: string | null }): Promise<{ problem: string | null }> {
  if (!rpc) return { problem: t('coreStore.notConnectedToAntumiCore') }
  try {
    const saved = await rpc.call('agentMemories.save', entry)
    changeAgentMemories(entry.profileId, (list) => ({ ...list, memories: list.memories.some((each) => each.id === saved.id) ? list.memories.map((each) => (each.id === saved.id ? saved : each)) : [...list.memories, saved] }))
    return { problem: null }
  } catch (error) {
    return { problem: memoryProblemText(error) }
  }
}
