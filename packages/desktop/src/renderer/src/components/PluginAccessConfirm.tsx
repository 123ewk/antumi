import { RpcError, accessAdded, isPinnedPluginEntry, type PluginInfo, type PluginMarketEntry, type PluginInstallSource, type RpcConnection } from '@antumi/protocol'
import { askConfirm } from '../confirm-dialog'
import { t } from '../i18n'
import { pluginName } from '../plugin-name'
import { PluginAccessList } from './PluginAccessList'

const WIDENED = 'plugin-access-widened'

// Installs a package the user picked after showing what it asks for. Core without plugin-access
// takes it as before. Null: the user declined, so nothing was installed.
export async function installAfterReview(rpc: RpcConnection, source: PluginInstallSource): Promise<PluginInfo | null> {
  if (!rpc.features.includes('plugin-access')) return rpc.call('plugins.install', { source })
  const inspection = await rpc.call('plugins.inspect', { source })
  const installed = (await rpc.call('plugins.list', {})).find((plugin) => plugin.id === inspection.id)
  const added = installed ? accessAdded(installed.access, inspection.access) : null
  const name = pluginName(inspection)
  const confirmed = await askConfirm(added
    ? { title: t('PluginAccess.installNewTitle', { name, version: inspection.version }), message: t('PluginAccess.installNewBody'), confirm: t('PluginAccess.installConfirmAccess'), content: <PluginAccessList access={added} added /> }
    : {
        title: t('PluginAccess.installTitle', { name }),
        message: t('PluginAccess.installBody', { version: inspection.version, code: inspection.code ? t('PluginAccess.hasCode') : t('PluginAccess.noCode') }),
        confirm: t('PluginAccess.installConfirm'),
        // A package with code and no list says so; one of data alone has nothing to declare.
        content: <PluginAccessList access={inspection.access ?? (inspection.code ? undefined : { antumi: [], network: [], files: [], processes: [] })} />
      })
  if (!confirmed) return null
  return rpc.call('plugins.install', { source, ...(added ? { acceptAccess: true } : {}) })
}

// Registers a directory the author picked, to run from where it is. The access list is shown as for
// any plugin; a later reload asks nothing, the manifest being the author's own. Null: declined.
export async function installDevAfterReview(rpc: RpcConnection, path: string): Promise<PluginInfo | null> {
  const inspection = await rpc.call('plugins.inspectDev', { path })
  const confirmed = await askConfirm({
    title: t('PluginDev.confirmTitle', { name: pluginName(inspection) }),
    message: t('PluginDev.confirmBody', { version: inspection.version, code: inspection.code ? t('PluginAccess.hasCode') : t('PluginAccess.noCode'), path }),
    confirm: t('PluginDev.confirm'),
    content: <PluginAccessList access={inspection.access ?? (inspection.code ? undefined : { antumi: [], network: [], files: [], processes: [] })} />
  })
  if (!confirmed) return null
  return rpc.call('plugins.installDev', { path })
}

// Installs what the market lists. A scanned release shows its pinned access list before anything is
// downloaded; an unscanned entry has none to show and says so. Null: the user declined.
export async function installFromMarket(rpc: RpcConnection, entry: PluginMarketEntry): Promise<PluginInfo | null> {
  const confirmed = await askConfirm(isPinnedPluginEntry(entry)
    ? {
        title: t('PluginAccess.installTitle', { name: entry.name }),
        message: t('PluginMarket.pinnedBody', { version: entry.version, code: entry.code ? t('PluginAccess.hasCode') : t('PluginAccess.noCode'), at: entry.scanned.at }),
        confirm: t('PluginAccess.installConfirm'),
        content: <PluginAccessList access={entry.access} />
      }
    : { title: t('PluginAccess.installTitle', { name: entry.name }), message: t('PluginMarket.unpinnedBody'), confirm: t('PluginAccess.installConfirm') })
  if (!confirmed) return null
  return rpc.call('plugins.installMarket', { id: entry.id })
}

// A version that asks for more than the one running is refused until the user allows it: ask, then
// repeat the call with acceptAccess. `added` is what is known of the difference, when it is.
async function allowingMoreAccess(plugin: PluginInfo, version: string, confirm: string, call: (acceptAccess: boolean) => Promise<PluginInfo>, added?: PluginInfo['access'], switching = false): Promise<PluginInfo | null> {
  const name = pluginName(plugin)
  const ask = () => askConfirm(added
    ? { title: t(switching ? 'PluginAccess.switchTitle' : 'PluginAccess.updateTitle', { name, version }), message: t(switching ? 'PluginAccess.switchBody' : 'PluginAccess.updateBody'), confirm, content: <PluginAccessList access={added} added /> }
    : { title: t('PluginAccess.widenedTitle', { version }), message: t('PluginAccess.widenedBody', { name }), confirm })
  if (added) return await ask() ? call(true) : null
  try {
    return await call(false)
  } catch (error) {
    if (!(error instanceof RpcError) || error.reason !== WIDENED) throw error
    return await ask() ? call(true) : null
  }
}

export function updateAfterReview(rpc: RpcConnection, plugin: PluginInfo): Promise<PluginInfo | null> {
  const update = (acceptAccess: boolean) => rpc.call('plugins.update', { id: plugin.id, ...(acceptAccess ? { acceptAccess } : {}) })
  const added = plugin.update?.accessAdded
  // Older core neither reports nor asks: the call goes as it always did.
  if (!rpc.features.includes('plugin-access')) return update(false)
  return allowingMoreAccess(plugin, plugin.update?.latestVersion ?? '', t('PluginAccess.updateConfirm'), update, added)
}

export async function rollbackAfterReview(rpc: RpcConnection, plugin: PluginInfo, version: string): Promise<PluginInfo | null> {
  const rollback = (acceptAccess: boolean) => rpc.call('plugins.rollback', { id: plugin.id, version, ...(acceptAccess ? { acceptAccess } : {}) })
  if (!rpc.features.includes('plugin-access')) return rollback(false)
  // The kept version's manifest is core's to read; without that, the dialog cannot say what is added.
  const added = rpc.features.includes('plugin-version-inspect')
    ? accessAdded(plugin.access, (await rpc.call('plugins.inspectVersion', { id: plugin.id, version })).access) ?? undefined
    : undefined
  return allowingMoreAccess(plugin, version, t('PluginAccess.widenedSwitch'), rollback, added, true)
}
