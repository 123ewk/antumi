import { isLocked, type Conversation, type PluginManifest, type PluginViewTarget, type Task } from '@antumi/protocol'

export type PluginTargetDeps = {
  // By its full id; null once deleted.
  task(id: string): Pick<Task, 'id'> | null
  // Throws when there is none.
  conversation(id: string): Conversation
}

// Why a plugin could not read the task or conversation a view, a badge or a view call is about
// through the host, null when it could: its access list lacks the scope (access-denied), or the
// record is not there for it to see as tasks.get and conversations.get see it (not-found).
export function pluginTargetRefusal(deps: PluginTargetDeps, manifest: PluginManifest, target: PluginViewTarget): 'access-denied' | 'not-found' | null {
  const scope = target.kind === 'task' ? 'tasks:read' : 'conversations:read'
  if (!manifest.access?.antumi.some((grant) => grant.scope === scope)) return 'access-denied'
  if (target.kind === 'task') return deps.task(target.id) ? null : 'not-found'
  try { return isLocked(deps.conversation(target.id)) ? 'not-found' : null } catch { return 'not-found' }
}
