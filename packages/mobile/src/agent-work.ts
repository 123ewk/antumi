import type { AgentWork } from '@antumi/protocol'
import { strings } from './i18n'

type WorkRun = AgentWork['runs'][number]

// What a saved agent has on its hands, grouped as its page on the computer shows them: open
// tasks, threads on chat platforms, delegations under way, its routines' latest runs, then the
// tasks finished.
export function workGroups(work: AgentWork) {
  return {
    open: work.tasks.filter((task) => task.status !== 'done'),
    threads: work.threads ?? [],
    calls: work.calls,
    runs: work.runs,
    done: work.tasks.filter((task) => task.status === 'done')
  }
}

export function workEmpty(work: AgentWork): boolean {
  return work.tasks.length + work.calls.length + work.runs.length + (work.threads?.length ?? 0) === 0
}

// How a routine's run of it went, in a word, as the computer says it.
export function workRunText(run: Pick<WorkRun, 'status' | 'outcome'>): string {
  const words = strings.workRun
  switch (run.status) {
    case 'waiting':
    case 'starting':
      return words.waiting
    case 'failed':
      return words.notStarted
    case 'cancelled':
      return words.skipped
    case 'started':
      return run.outcome === 'completed' ? words.completed : run.outcome === 'failed' ? words.failed
        : run.outcome === 'interrupted' ? words.interrupted : run.outcome === 'awaiting' ? words.awaiting : words.running
  }
}

// Whether a run waits on the user, tinted so.
export function workRunWaits(run: Pick<WorkRun, 'status' | 'outcome'>): boolean {
  return run.status === 'started' && run.outcome === 'awaiting'
}
