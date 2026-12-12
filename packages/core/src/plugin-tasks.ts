import path from 'node:path'
import { type PluginSourceRef, type PluginTask, type PluginTaskStatus, type RpcParsedParams, type Task, type TaskSource, type TaskStatus } from '@antumi/protocol'
import type { PluginHostHandlers } from './plugin-host'
import type { PluginRateLimits } from './plugin-rate-limits'
import { notFound, refusal, refusing } from './plugin-refusal'
import { Rejection } from './rejection'
import { normalizeRepoPath } from './workspace'

// A new internal status fails to compile here rather than reaching a plugin unmapped.
const STATUS: Record<TaskStatus, PluginTaskStatus> = { pending: 'pending', running: 'running', review: 'review', done: 'done', abandoned: 'abandoned' }

export function pluginSource(source: TaskSource): PluginSourceRef {
  return { provider: source.provider, instance: source.instance, key: source.key, url: source.url, title: source.title ?? null }
}

// The one place a Task becomes what a plugin reads.
export function pluginTask(task: Task, profileName: (id: string) => string | null): PluginTask {
  return {
    id: task.id,
    title: task.title,
    details: task.details,
    status: STATUS[task.status],
    agent: task.agent,
    profileName: task.profileId ? profileName(task.profileId) : null,
    projects: task.repos.map((repo) => ({ path: repo.path, branch: repo.branch, worktreePath: repo.worktreePath, reference: Boolean(repo.reference) })),
    dependsOn: task.dependsOn,
    source: task.source ? pluginSource(task.source) : null,
    conversationId: task.conversationId,
    awaitingInput: task.awaitingInput,
    ...(task.plugin ? { plugin: task.plugin } : {}),
    createdAt: task.createdAt,
    updatedAt: task.updatedAt
  }
}

// A plugin works in folders the user already works in (their recent projects), as a phone does.
export function requireRecent(projects: readonly string[], recent: readonly string[]): void {
  const known = new Set(recent.map((folder) => path.normalize(folder)))
  if (!projects.every((project) => known.has(normalizeRepoPath(project)))) throw new Rejection('project-not-recent', '只能用你已经打开过的项目')
}

// What the tasks group reaches of core. start and complete are the user's own start and accept,
// which check checkStart, checkMove and the rest; a refusal there reaches the plugin as it is.
export type PluginTaskDeps = {
  list(): readonly Task[]
  // By its full id; null once deleted.
  find(id: string): Task | null
  profileName(id: string): string | null
  // The folders the user already works in: a plugin gives a task no other.
  recentProjects(): readonly string[]
  create(fields: RpcParsedParams<'tasks.create'>, plugin: string): Task | Promise<Task>
  start(id: string): Promise<Task>
  complete(id: string): Promise<Task>
  limits: Pick<PluginRateLimits, 'take'>
}

export function pluginTaskMethods(deps: PluginTaskDeps): PluginHostHandlers {
  const view = (task: Task) => pluginTask(task, deps.profileName)
  const known = (id: string) => {
    const task = deps.find(id)
    if (!task) throw notFound(`任务 ${id}`)
    return task
  }
  return {
    'tasks.list': async ({ status, limit = 50, offset = 0 }) => {
      const wanted = status && new Set<string>(status)
      const tasks = deps.list().filter((task) => !wanted || wanted.has(STATUS[task.status]))
      return { tasks: tasks.slice(offset, offset + limit).map(view), total: tasks.length }
    },
    'tasks.get': async ({ id }) => ({ task: view(known(id)) }),
    'tasks.create': async ({ title, details, projects = [], agent, profileId, dependsOn }, { manifest }) => {
      deps.limits.take(manifest.id, 'task')
      if (agent && profileId) return refusal('invalid-params', '任务交给一个智能体或一个已保存的智能体，不能两者都给')
      return refusing(async () => {
        requireRecent(projects, deps.recentProjects())
        return { ok: true as const, task: view(await deps.create({ title, details: details ?? '', repos: projects, dependsOn, agent, profileId }, manifest.id)) }
      })
    },
    'tasks.start': async ({ id }) => {
      known(id)
      return refusing(async () => ({ ok: true as const, task: view(await deps.start(id)) }))
    },
    'tasks.complete': async ({ id }) => {
      known(id)
      return refusing(async () => ({ ok: true as const, task: view(await deps.complete(id)) }))
    }
  }
}
