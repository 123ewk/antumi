import { useEffect, useState } from 'react'
import type { AgentWork, Conversation } from '@antumi/protocol'
import { useCore } from './core-store'
import { t } from './i18n'

type WorkRun = AgentWork['runs'][number]

// Tasks change in bursts as one starts or is handed in; the list is asked for once they settle.
const SETTLE_MS = 300

export function useAgentWorkSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('agent-work') ?? false)
}

// What a saved agent has on its hands. core keeps nothing for it, so there is nothing to follow but
// what it is read from: asked once, each time the list comes into view, and as tasks change while
// it is `shown`. Null until core answers, and where core cannot say.
export function useAgentWork(profileId: string | null, shown: boolean): AgentWork | null {
  const rpc = useCore((s) => s.rpc)
  const supported = useAgentWorkSupported()
  const tasks = useCore((s) => (shown ? s.tasks : null))
  // Its open threads on chat platforms are conversations: asked again as one of them comes, goes,
  // or starts or stops working or waiting.
  const threads = useCore((s) => (shown ? openThreadsKey(s.conversations) : ''))
  const [work, setWork] = useState<{ profileId: string; work: AgentWork } | null>(null)
  useEffect(() => {
    if (!rpc || !supported || !profileId) return
    let current = true
    const timer = setTimeout(() => {
      rpc.call('agentProfiles.work', { id: profileId }).then((found) => { if (current) setWork({ profileId, work: found }) }, () => {})
    }, SETTLE_MS)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [rpc, supported, profileId, shown, tasks, threads])
  return work && work.profileId === profileId ? work.work : null
}

// What of the conversations would change an agent's open threads, as one string to compare.
export function openThreadsKey(conversations: Record<string, Conversation>): string {
  return Object.values(conversations).filter((conversation) => conversation.channel?.open)
    .map((conversation) => [conversation.id, conversation.chat?.turn ?? '', conversation.chat?.request ? 1 : 0, conversation.archivedAt ?? ''].join(':')).sort().join(',')
}

// Whether its work section has anything to list: its routines' runs are listed with its routines.
export function hasWork(work: AgentWork): boolean {
  return work.tasks.length + work.calls.length + (work.threads?.length ?? 0) > 0
}

// How many of them wait on the user or are under way: what the section says of itself.
export function openWork(work: AgentWork): number {
  return work.tasks.filter((task) => task.status === 'pending' || task.status === 'running' || task.status === 'review').length + work.calls.length
    + (work.threads ?? []).filter((thread) => thread.awaiting || thread.working).length
}

// Where a delegation to it stands, in a word.
export function workCallText(state: string): string {
  return state === 'queued' ? t('AgentWork.queued') : state === 'awaiting' ? t('AgentWork.awaiting') : t('AgentWork.running')
}

// How a routine's run of it went, in a word.
export function workRunText(run: Pick<WorkRun, 'status' | 'outcome'>): string {
  switch (run.status) {
    case 'waiting':
    case 'starting':
      return t('AgentWork.runWaiting')
    case 'failed':
      return t('AgentWork.runNotStarted')
    case 'cancelled':
      return t('AgentWork.runSkipped')
    case 'started':
      return run.outcome === 'completed' ? t('AgentWork.runCompleted') : run.outcome === 'failed' ? t('AgentWork.runFailed')
        : run.outcome === 'interrupted' ? t('AgentWork.runInterrupted') : run.outcome === 'awaiting' ? t('AgentWork.awaiting') : t('AgentWork.running')
  }
}
