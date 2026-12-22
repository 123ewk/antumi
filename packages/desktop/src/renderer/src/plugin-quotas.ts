import { create } from 'zustand'
import type { PluginInfo, PluginQuota, ProviderPlanUsage } from '@antumi/protocol'
import { translation } from './i18n'
import { pluginOwnerName } from './plugin-owner-name'

export const PLUGIN_QUOTAS_FEATURE = 'plugin-quotas'

// The quotas plugins read, as core last sent them: it always sends them all.
export const usePluginQuotas = create<{ quotas: readonly PluginQuota[] }>()(() => ({ quotas: [] }))
export const receivePluginQuotas = (quotas: readonly PluginQuota[]): void => usePluginQuotas.setState({ quotas })

// key: what hiddenUsagePluginQuotas holds. icon: the quota's own mark, else its plugin's.
export type ShownPluginQuota = { key: string; name: string; icon: PluginInfo['icon']; pluginName: string; usage: ProviderPlanUsage }

// Those of the plugins that are on, in the order the plugins and their manifests list them.
export function shownPluginQuotas(quotas: readonly PluginQuota[], plugins: readonly PluginInfo[] | null): ShownPluginQuota[] {
  return (plugins ?? []).filter((plugin) => plugin.enabled && !plugin.problem).flatMap((plugin) => (plugin.quotas ?? []).flatMap((quota) => {
    const usage = quotas.find((each) => each.plugin === plugin.id && each.id === quota.id)?.usage
    return usage ? [{ key: `${plugin.id}/${quota.id}`, name: translation(quota.translations)?.title ?? quota.title, icon: quota.icon ?? plugin.icon, pluginName: pluginOwnerName(plugins, plugin.id), usage }] : []
  }))
}
