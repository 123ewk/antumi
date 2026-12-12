import type { PluginSkipped } from '@antumi/protocol'
import type { ChatCommandStore } from './chat-commands'
import type { ActivePlugin, PluginContributor } from './plugin-contributor'

// Takes a plugin's slash commands in as the user's own would be, marked as the plugin's and
// read-only. The store does the work and writes nothing when nothing changed.
export class PluginChatCommands implements PluginContributor {
  readonly kind = 'chatCommand' as const

  constructor(private readonly store: ChatCommandStore) {}

  async apply(plugin: ActivePlugin): Promise<PluginSkipped[]> {
    const skipped = this.store.applyPlugin(plugin.id, plugin.manifest.contributes.chatCommands ?? [])
    return skipped.map(({ name, reason }) => ({ kind: this.kind, name, reason }))
  }

  async remove(pluginId: string): Promise<void> {
    this.store.applyPlugin(pluginId, [])
  }

  async retain(enabledPluginIds: ReadonlySet<string>): Promise<void> {
    this.store.retainPlugins(enabledPluginIds)
  }
}
