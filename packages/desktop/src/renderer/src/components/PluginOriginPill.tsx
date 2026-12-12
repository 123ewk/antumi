import { t } from '../i18n'
import { useCore } from '../core-store'

// Marks a record a plugin put there: the plugin's name if the list has one, else its id.
export function PluginOriginPill({ pluginId }: { pluginId: string }) {
  const name = useCore((s) => s.plugins?.find((plugin) => plugin.id === pluginId)?.name)
  return <span className="settings-state-pill">{t('PluginOriginPill.fromPlugin', { name: name ?? pluginId })}</span>
}
