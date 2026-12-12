import { z } from 'zod'
import type { PluginAccessScope } from './plugin-access'

// The events a plugin may subscribe to (contributes.events), each with the access scope it needs
// (docs/PLUGIN-SYSTEM-PLAN.md, 事件). A plugin's own lifecycle needs none.
export const PLUGIN_EVENTS = [
  'task.created', 'task.deleted', 'task.statusChanged',
  'conversation.created', 'conversation.archived', 'turn.ended', 'request.waiting',
  'pullRequest.changed', 'source.itemArrived', 'source.commentArrived', 'quota.alert',
  'plugin.installed', 'plugin.updated', 'plugin.uninstalling'
] as const
export const PluginEventName = z.enum(PLUGIN_EVENTS)
export type PluginEventName = z.infer<typeof PluginEventName>
export const PLUGIN_EVENT_SCOPES: Record<PluginEventName, PluginAccessScope | null> = {
  'task.created': 'tasks:read',
  'task.deleted': 'tasks:read',
  'task.statusChanged': 'tasks:read',
  'conversation.created': 'conversations:read',
  'conversation.archived': 'conversations:read',
  'turn.ended': 'conversations:read',
  'request.waiting': 'conversations:read',
  'pullRequest.changed': 'workspace:read',
  'source.itemArrived': 'sources:read',
  'source.commentArrived': 'sources:read',
  'quota.alert': 'usage:read',
  'plugin.installed': null,
  'plugin.updated': null,
  'plugin.uninstalling': null
}
export const MAX_PLUGIN_EVENT_BATCH = 20
// One event as the event method delivers it. data holds IDs and a few facts, never content: the
// plugin fetches that through the host, where access is checked.
export const PluginEvent = z.object({ name: PluginEventName, at: z.number(), data: z.record(z.string(), z.json()) })
export type PluginEvent = z.infer<typeof PluginEvent>
