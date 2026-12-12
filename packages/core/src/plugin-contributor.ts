import type { PluginContributionKind, PluginManifest, PluginSkipped } from '@antumi/protocol'

// An installed version of a plugin as a contributor reads it: its manifest and where its files are.
export type ActivePlugin = { id: string; version: string; directory: string; manifest: PluginManifest }

// Takes one kind of a plugin's data contributions (chat commands, MCP servers, skills, pets) into
// Antumi's own records, each marked as the plugin's. PluginService calls it; it never runs plugin code.
export interface PluginContributor {
  readonly kind: PluginContributionKind
  // Makes the plugin's records exactly what this version declares, dropping what an earlier one had.
  // Called again with the same version it changes nothing. Returns what it did not take, and why.
  apply(plugin: ActivePlugin): Promise<PluginSkipped[]>
  remove(pluginId: string): Promise<void>
  // Drops the records of every plugin not in the set: one removed while core was not running, say.
  retain(enabledPluginIds: ReadonlySet<string>): Promise<void>
}
