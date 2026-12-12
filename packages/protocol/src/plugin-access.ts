import { z } from 'zod'

// What a plugin may ask of Antumi's own data. Core enforces these; nothing outside the list is
// served (docs/PLUGIN-SYSTEM-PLAN.md, 访问清单).
export const PLUGIN_ACCESS_SCOPES = ['tasks:read', 'tasks:write', 'conversations:read', 'conversations:content', 'conversations:send', 'workspace:read', 'sources:read', 'agents:read', 'usage:read', 'routines:run', 'model:quick', 'notify'] as const
export const PluginAccessScope = z.enum(PLUGIN_ACCESS_SCOPES)
export type PluginAccessScope = z.infer<typeof PluginAccessScope>

const Why = z.string().max(200)
// An origin as the URL standard writes it, so two spellings of one site compare equal.
const HttpsOrigin = z.string().max(300).refine((value) => {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && url.origin === value
  } catch { return false }
})

export const PluginAccessGrant = z.object({ scope: PluginAccessScope, why: Why.optional(), translations: z.object({ en: z.object({ why: Why.optional() }) }).optional() })
export type PluginAccessGrant = z.infer<typeof PluginAccessGrant>
export const PluginFileAccess = z.object({ path: z.string().min(1).max(500), mode: z.enum(['read', 'write']) })
export type PluginFileAccess = z.infer<typeof PluginFileAccess>

// antumi is enforced; network, files and processes are the plugin's own word, which nothing can hold
// a Node process to. networkFromSettings: it also reaches the addresses the user enters in its
// settings (a self-hosted tracker), which no fixed list can name.
export const PluginAccess = z.object({
  antumi: z.array(PluginAccessGrant).max(16).refine((grants) => new Set(grants.map((grant) => grant.scope)).size === grants.length).default([]),
  network: z.array(HttpsOrigin).max(32).default([]),
  files: z.array(PluginFileAccess).max(16).default([]),
  processes: z.array(z.string().min(1).max(200)).max(16).default([]),
  networkFromSettings: z.literal(true).optional()
})
export type PluginAccess = z.infer<typeof PluginAccess>

// What `after` asks for that `before` did not, or null when nothing: a reason changing is not more
// access, and writing a path covers reading it. A plugin that never declared a list had undeclared
// access, not none: against it only the enforced antumi part counts, so a first list that merely
// names what it already reached needs no confirmation.
export function accessAdded(before: PluginAccess | undefined, after: PluginAccess | undefined): PluginAccess | null {
  const antumi = (after?.antumi ?? []).filter((grant) => !before?.antumi.some((old) => old.scope === grant.scope))
  if (!before) return antumi.length > 0 ? { antumi, network: [], files: [], processes: [] } : null
  const added: PluginAccess = {
    antumi,
    network: (after?.network ?? []).filter((origin) => !before.network.includes(origin)),
    files: (after?.files ?? []).filter((file) => !before.files.some((old) => old.path === file.path && (old.mode === file.mode || old.mode === 'write'))),
    processes: (after?.processes ?? []).filter((name) => !before.processes.includes(name)),
    ...(after?.networkFromSettings && !before.networkFromSettings ? { networkFromSettings: true } : {})
  }
  return added.antumi.length + added.network.length + added.files.length + added.processes.length > 0 || added.networkFromSettings ? added : null
}
