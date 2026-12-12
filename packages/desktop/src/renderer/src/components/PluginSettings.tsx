import { getLocale, t, tr } from '../i18n'
import { useEffect, useId, useRef, useState } from 'react'
import { githubRepository, type PetMetadata, type PluginContribution, type PluginInfo, type PluginInstallSource, type PluginMarket, type RecommendedPlugin } from '@antumi/protocol'
import { perform, receivePlugins, setChatSettings, showError, useCore } from '../core-store'
import { pluginDescription, pluginName } from '../plugin-name'
import { usePetLibrary } from '../pet-library'
import { checkMaintenanceUpdates, useMaintenanceUpdates } from '../maintenance-updates'
import { pickPlugin } from '../desktop-bridge'
import { flagReason, installedStatus, marketRows, showMarketSearch, statusText } from '../plugin-market-view'
import { Segmented, SettingsGroup, SettingsRow, Toggle } from './SettingsControls'
import { ChatPicker } from './ChatPicker'
import { DownloadIcon, PuzzleIcon, StarIcon } from './icons'
import { IntegrationHelp } from './IntegrationHelp'
import { PluginAccessDetails } from './PluginAccessList'
import { installAfterReview, installDevAfterReview, installFromMarket, rollbackAfterReview, updateAfterReview } from './PluginAccessConfirm'

// A plugin's GitHub repository, opened in the user's browser (main sends web links there).
function RepositoryLink({ repository }: { repository: string }) {
  return <a className="plugin-repository" href={`https://github.com/${repository}`} target="_blank" rel="noreferrer" data-tooltip={t('PluginSettings.openOnGitHub')}>{repository}</a>
}

// Scanned or not, and a warning when the market flags the running version. Nothing is switched off.
function PluginTrust({ plugin }: { plugin: PluginInfo }) {
  const status = installedStatus(plugin)
  const flag = flagReason(plugin)
  if (!status && !flag) return null
  return <>
    {status && <p className="settings-row-description"><span className="plugin-tag" data-scanned={status.kind === 'scanned' ? '' : undefined}>{statusText(status)}</span></p>}
    {flag && <p className="update-error" role="status">{t('PluginMarket.flagged', { reason: flag })}</p>}
  </>
}

// A pet shows under the name the library has for it; a skill needs none (its folder is its name).
function contributionName(plugin: PluginInfo, pets: readonly PetMetadata[]): (item: PluginContribution) => string | undefined {
  return (item) => {
    if (item.kind !== 'pet') return undefined
    const pet = pets.find((each) => each.plugin?.id === plugin.id && each.plugin.path === item.name)
    return pet ? pet.name[getLocale() === 'en' ? 'en' : 'zh'] : undefined
  }
}

type PluginActionTarget = 'top' | 'install' | { pluginId: string }

export function PluginSettings() {
  const checking = useMaintenanceUpdates((s) => s.checking)
  const checkError = useMaintenanceUpdates((s) => s.error)
  const ids = useId()
  const [tab, setTab] = useState<'installed' | 'recommended' | null>(null)
  const [filter, setFilter] = useState('')
  const [installOpen, setInstallOpen] = useState(false)
  const rpc = useCore((state) => state.rpc)
  const [recommended, setRecommended] = useState<RecommendedPlugin[]>([])
  const marketOn = rpc?.features.includes('plugin-market') ?? false
  // Core keeps the switch: it loads the directory, so a remote core must refuse as well.
  const devSupported = rpc?.features.includes('plugin-dev') ?? false
  const devMode = useCore((state) => state.chatSettings?.pluginDeveloperMode ?? false) && devSupported
  const [market, setMarket] = useState<PluginMarket | null>(null)
  const [marketLoading, setMarketLoading] = useState(false)
  // Kept by the store, which loads them on connect and follows plugins.changed.
  const plugins = useCore((state) => state.plugins)
  // The market takes the recommended list's place; core without it keeps the list as it was.
  const hasListing = marketOn || recommended.length > 0
  const activeTab = !hasListing ? 'installed' : tab ?? (plugins?.length === 0 ? 'recommended' : 'installed')
  const pets = usePetLibrary().state.installed
  const query = filter.trim().toLocaleLowerCase()
  const installedIds = new Set(plugins?.map((plugin) => plugin.id))
  const marketVisible = marketRows(market?.entries ?? [], installedIds, filter)
  const visible = recommended.filter((entry) => [entry.name, entry.id, entry.description, entry.descriptionEn, entry.repository].some((text) => text.toLocaleLowerCase().includes(query)))
  const [pending, setPending] = useState<PluginActionTarget | null>(null)
  const busy = pending !== null
  const [kind, setKind] = useState<'local' | 'github'>('github')
  const [location, setLocation] = useState('')
  const [asset, setAsset] = useState('')
  // ZIP packages found on the latest release of the project currently typed.
  const [packages, setPackages] = useState<{ repository: string, tag: string, names: string[] } | null>(null)
  const [looking, setLooking] = useState(false)
  const [trusted, setTrusted] = useState(false)
  const [remove, setRemove] = useState<string | null>(null)
  const [status, setStatus] = useState<{ text: string, at: PluginActionTarget } | null>(null)

  useEffect(() => {
    setRecommended([])
    if (!rpc?.features.includes('plugin-recommendations') || rpc.features.includes('plugin-market')) return
    let active = true
    void perform((connection) => connection.call('plugins.recommended', {})).then((result) => {
      if (active && result) setRecommended(result)
    })
    return () => { active = false }
  }, [rpc])

  const loadMarket = async (refresh: boolean) => {
    setMarketLoading(true)
    try {
      const result = await perform((connection) => connection.call('plugins.market', refresh ? { refresh } : {}))
      if (result) setMarket(result)
    } finally { setMarketLoading(false) }
  }
  useEffect(() => {
    setMarket(null)
    if (rpc?.features.includes('plugin-market')) void loadMarket(false)
  }, [rpc])

  useEffect(() => { if (rpc?.features.includes('plugin-update-check')) void checkMaintenanceUpdates() }, [rpc])

  const run = async (action: Parameters<typeof perform>[0], message: string, at: PluginActionTarget = 'top', done?: () => void) => {
    if (busy) return
    setPending(at)
    setStatus(null)
    try {
      const result = await perform(action)
      if (result !== null) {
        setStatus({ text: message, at })
        done?.()
        const updated = await perform((connection) => connection.call('plugins.list', {}))
        if (updated) receivePlugins(updated)
      }
    } finally { setPending(null) }
  }

  const repository = kind === 'github' ? githubRepository(location) : null
  const choosePackages = rpc?.features.includes('plugin-packages') ?? false
  const lookup = useRef(0)
  useEffect(() => {
    setPackages(null)
    setAsset('')
    if (!repository || !choosePackages) return
    const current = ++lookup.current
    const timer = setTimeout(() => {
      if (lookup.current !== current) return
      setLooking(true)
      void perform((connection) => connection.call('plugins.githubPackages', { repository })).then((found) => {
        if (lookup.current !== current || !found) return
        setPackages({ repository, tag: found.tag, names: found.packages })
        setAsset(found.packages.length === 1 ? found.packages[0] ?? '' : '')
      }).finally(() => { if (lookup.current === current) setLooking(false) })
    }, 400)
    return () => { clearTimeout(timer); lookup.current += 1; setLooking(false) }
  }, [repository, choosePackages])

  const clearInstallStatus = () => setStatus((current) => current?.at === 'install' ? null : current)
  const resetInstall = () => { setLocation(''); setAsset(''); setPackages(null); setTrusted(false) }
  const install = () => {
    if (kind === 'local') {
      void run((connection) => installAfterReview(connection, { kind, path: location.trim() }), t('PluginSettings.pluginInstalled'), 'install', resetInstall)
      return
    }
    const project = githubRepository(location)
    if (!project) { showError(t('PluginSettings.notAGitHubProject')); return }
    const known = packages?.repository === project ? packages : null
    const chosen = known ? known.names.length === 1 ? known.names[0] ?? '' : known.names.includes(asset) ? asset : '' : ''
    const source = (name: string): PluginInstallSource => ({ kind: 'github', repository: project, ...(name ? { asset: name } : {}) })
    if (choosePackages && !chosen) {
      if (known && known.names.length > 1) return
      const current = ++lookup.current
      setLooking(true)
      void perform((connection) => connection.call('plugins.githubPackages', { repository: project })).then((found) => {
        if (lookup.current !== current || !found) return
        setPackages({ repository: project, tag: found.tag, names: found.packages })
        const only = found.packages.length === 1 ? found.packages[0] ?? '' : ''
        setAsset(only)
        if (only) void run((connection) => installAfterReview(connection, source(only)), t('PluginSettings.pluginInstalled'), 'install', resetInstall)
      }).finally(() => { if (lookup.current === current) setLooking(false) })
      return
    }
    void run((connection) => installAfterReview(connection, source(chosen)), t('PluginSettings.pluginInstalled'), 'install', resetInstall)
  }

  return (
    <div className="plugin-settings">
      <p className="settings-note">{t('PluginSettings.notAgentPlugins')}</p>
      <div className="plugin-settings-toolbar">
        <span id={`${ids}-tabs`} hidden>{t('SettingsPage.plugins')}</span>
        <Segmented<'installed' | 'recommended'> labelId={`${ids}-tabs`} value={activeTab} options={[
          { value: 'installed', label: plugins === null ? t('PluginSettings.installed') : t('PluginSettings.installedCount', { count: plugins.length }) },
          ...(hasListing ? [{ value: 'recommended' as const, label: marketOn ? t('PluginMarket.title') : t('PluginSettings.recommended') }] : [])
        ]} onChange={(next) => { setTab(next); setInstallOpen(false); clearInstallStatus() }} />
        {devMode && <button type="button" className="button" disabled={busy || looking} onClick={() => {
          void pickPlugin('directory').then((path) => { if (path) void run((connection) => installDevAfterReview(connection, path), t('PluginDev.loaded'), 'install') })
        }}>{t('PluginDev.load')}</button>}
        <button type="button" className="button" aria-expanded={installOpen} aria-controls={`${ids}-install`} disabled={busy || looking} onClick={() => { if (installOpen) clearInstallStatus(); setInstallOpen(!installOpen) }}><DownloadIcon />{t('PluginSettings.manualInstall')}</button>
      </div>
      {rpc?.features.includes('plugin-update-check') && <div className="update-actions"><button className="button ghost" disabled={checking || busy} onClick={() => { void checkMaintenanceUpdates(true); if (marketOn) void loadMarket(true) }}>{checking ? t('AppUpdate.checking') : t('AppUpdate.checkNow')}</button></div>}
      {checkError && <p className="update-error" role="status">{t('Updates.checkFailed')} · {checkError}</p>}
      {status?.at === 'top' && <p className="settings-status" role="status" data-ok>{status.text}</p>}
      <div id={`${ids}-install`} className="plugin-install-panel" hidden={!installOpen}>
        <SettingsGroup title={t('PluginSettings.installFromElsewhere')} icon={<DownloadIcon />}>
          <form className="plugin-install" onSubmit={(event) => { event.preventDefault(); install() }}>
            <div className="settings-field">
              <label className="settings-field-label" htmlFor={`${ids}-kind`}>{t('PluginSettings.installationSource')}</label>
              <select id={`${ids}-kind`} className="input" value={kind} disabled={busy} onChange={(event) => {
                setKind(event.target.value === 'github' ? 'github' : 'local'); setLocation(''); setPackages(null); setAsset(''); setTrusted(false); clearInstallStatus()
              }}>
                <option value="github">GitHub Release</option>
                <option value="local">{t('PluginSettings.localDirectoryOrZip')}</option>
              </select>
            </div>
            <div className="settings-field">
              <label className="settings-field-label" htmlFor={`${ids}-location`}>{kind === 'local' ? t('PluginSettings.pluginPath') : t('PluginSettings.githubRepository')}</label>
              <input id={`${ids}-location`} className="input mono" value={location} required disabled={busy} placeholder={kind === 'local' ? t('PluginSettings.fullPathToPluginDirectoryOrZip') : 'https://github.com/owner/repository'} onChange={(event) => { setLocation(event.target.value); setTrusted(false); clearInstallStatus() }} />
              {kind === 'local' && window.antumi?.pickPlugin && <div className="plugin-actions">
                <button className="button ghost" type="button" disabled={busy} onClick={() => { void pickPlugin('directory').then((path) => { if (path) { setLocation(path); setTrusted(false); clearInstallStatus() } }) }}>{t('PluginSettings.chooseDirectory')}</button>
                <button className="button ghost" type="button" disabled={busy} onClick={() => { void pickPlugin('zip').then((path) => { if (path) { setLocation(path); setTrusted(false); clearInstallStatus() } }) }}>{t('PluginSettings.chooseZip')}</button>
              </div>}
            </div>
            {kind === 'github' && <>
              {looking && <p className="settings-note">{t('PluginSettings.findingPackages')}</p>}
              {packages?.repository === repository && packages.names.length === 1 && <p className="settings-note">{t('PluginSettings.packageFound', { name: packages.names[0] ?? '', tag: packages.tag })}</p>}
              {packages?.repository === repository && packages.names.length > 1 && <div className="settings-field">
                <label className="settings-field-label" htmlFor={`${ids}-package`}>{t('PluginSettings.choosePackage')}</label>
                <select id={`${ids}-package`} className="input" value={packages.names.includes(asset) ? asset : ''} disabled={busy || looking} onChange={(event) => { setAsset(event.target.value); clearInstallStatus() }}>
                  <option value="">{t('PluginSettings.chooseOnePackage')}</option>
                  {packages.names.map((name) => <option key={name} value={name}>{name}</option>)}
                </select>
              </div>}
            </>}
            <p className="settings-note">{t('PluginSettings.pluginsRunLocalCodeAndReceiveCredentialsFor')}</p>
            <label className="plugin-trust">{tr('PluginSettings.iTrustThisPluginAndItsSource', { value1: <input type="checkbox" checked={trusted} disabled={busy} onChange={(event) => setTrusted(event.target.checked)} /> })}</label>
            <div className="plugin-actions">
              <button className="button primary" type="submit" disabled={busy || looking || !location.trim() || !trusted || (packages?.repository === repository && packages.names.length > 1 && !packages.names.includes(asset))}>{pending === 'install' || looking ? t('PluginSettings.processing') : t('PluginSettings.installPlugin')}</button>
              {status?.at === 'install' && <p className="settings-status" role="status" data-ok>{status.text}</p>}
            </div>
          </form>
        </SettingsGroup>
      </div>
      {activeTab === 'recommended' && marketOn && <>
        {showMarketSearch(market?.entries.length ?? 0) && <div className="settings-list-toolbar">
          <input className="input" type="search" value={filter} onChange={(event) => setFilter(event.target.value)} placeholder={t('PluginMarket.search')} aria-label={t('PluginMarket.search')} />
          <p className="settings-list-count" role="status">{t('PluginSettings.filteredCount', { count: marketVisible.length, total: market?.entries.length ?? 0 })}</p>
        </div>}
        <SettingsGroup title={t('PluginMarket.title')} icon={<PuzzleIcon />}>
          {market?.error && <p className={market.from === 'network' ? 'update-error' : 'update-hint'} role="status">{t('PluginMarket.failed', { error: market.error })}{market.from !== 'network' ? ` ${market.from === 'cache' ? t('PluginMarket.fromCache') : t('PluginMarket.fromSnapshot')}` : ''}</p>}
          <div className="plugin-actions"><button type="button" className="button ghost" disabled={marketLoading} onClick={() => void loadMarket(true)}>{marketLoading ? t('PluginMarket.refreshing') : t('PluginMarket.refresh')}</button></div>
          {market === null && <p className="muted">{t('PluginMarket.loading')}</p>}
          {market !== null && market.entries.length === 0 && <p className="muted">{t('PluginMarket.empty')}</p>}
          {marketVisible.map((row) => <div className="settings-row" key={row.id}>
            <div className="settings-row-text">
              <span className="settings-row-label">{row.name} <span className="plugin-tag" data-scanned={row.status.kind === 'scanned' ? '' : undefined}>{statusText(row.status)}</span></span>
              <p className="settings-row-description">{row.description}</p>
              <p className="settings-row-description">{t('PluginMarket.by', { author: row.author })}{row.kinds.length > 0 && ` · ${row.kinds.join(t('PluginAccess.listSeparator'))}`} · <RepositoryLink repository={row.entry.repository} /></p>
            </div>
            <div className="settings-row-control"><button className="button" aria-label={row.installed ? `${row.name} · ${t('PluginSettings.installed')}` : t('PluginSettings.installNamedPlugin', { name: row.name })} disabled={busy || plugins === null || row.installed} onClick={() => {
              setTab('recommended')
              void run((connection) => installFromMarket(connection, row.entry), t('PluginSettings.pluginInstalled'))
            }}>{row.installed ? t('PluginSettings.installed') : t('PluginSettings.installPlugin')}</button></div>
          </div>)}
          {market !== null && market.entries.length > 0 && marketVisible.length === 0 && <div className="settings-filter-empty"><p>{t('PluginSettings.noMatchingPlugins')}</p><button type="button" className="button ghost" onClick={() => setFilter('')}>{t('SidebarSearch.clear')}</button></div>}
        </SettingsGroup>
      </>}
      {activeTab === 'recommended' && !marketOn && <>
        <div className="settings-list-toolbar">
          <input className="input" type="search" value={filter} onChange={(event) => setFilter(event.target.value)} placeholder={t('PluginSettings.searchRecommended')} aria-label={t('PluginSettings.searchRecommended')} />
          <p className="settings-list-count" role="status">{t('PluginSettings.filteredCount', { count: visible.length, total: recommended.length })}</p>
        </div>
        <SettingsGroup title={t('PluginSettings.recommended')} icon={<StarIcon />}>
          {visible.map((entry) => {
            const installed = plugins?.find((plugin) => plugin.id === entry.id)
            return <div className="settings-row" key={entry.id}>
              <div className="settings-row-text">
                <span className="settings-row-label">{entry.name}</span>
                <p className="settings-row-description">{getLocale() === 'en' ? entry.descriptionEn : entry.description}</p>
                <p className="settings-row-description">GitHub · <RepositoryLink repository={entry.repository} /></p>
              </div>
              <div className="settings-row-control"><button className="button" aria-label={installed ? `${entry.name} · ${t('PluginSettings.installed')}` : t('PluginSettings.installNamedPlugin', { name: entry.name })} disabled={busy || plugins === null || Boolean(installed)} onClick={() => {
                setTab('recommended')
                void run((connection) => connection.call('plugins.installRecommended', { id: entry.id }), t('PluginSettings.pluginInstalled'))
              }}>{installed ? t('PluginSettings.installed') : t('PluginSettings.installPlugin')}</button></div>
            </div>
          })}
          {visible.length === 0 && <div className="settings-filter-empty"><p>{t('PluginSettings.noMatchingPlugins')}</p><button type="button" className="button ghost" onClick={() => setFilter('')}>{t('SidebarSearch.clear')}</button></div>}
        </SettingsGroup>
      </>}
      {activeTab === 'installed' && <SettingsGroup title={t('PluginSettings.installedPlugins')} icon={<PuzzleIcon />}>
        {plugins === null ? <p className="muted">{t('PluginSettings.loadingPlugins')}</p> : plugins.length === 0 ? <p className="muted">{t('PluginSettings.noPluginsInstalledYet')}</p> : plugins.map((plugin) => {
          const updating = typeof pending === 'object' && pending?.pluginId === plugin.id
          return <div key={plugin.id} className="plugin-row">
            <div className="settings-row">
              <div className="settings-row-text">
                <span id={`${ids}-${plugin.id}`} className="settings-row-label">{pluginName(plugin)}{plugin.dev && <> <span className="plugin-tag">{t('PluginDev.mark')}</span></>}</span>
                {pluginDescription(plugin) && <p className="settings-row-description">{pluginDescription(plugin)}</p>}
                <p className="settings-row-description">{plugin.id} · {plugin.version} · {plugin.enabled ? plugin.problem ? t('PluginSettings.failedToStart') : t('PluginSettings.enabled') : t('PluginSettings.disabled')}</p>
                <p className="settings-row-description">{plugin.origin.kind === 'bundled' ? t('PluginSettings.bundledWithAntumi') : plugin.origin.kind === 'github' ? <>GitHub · <RepositoryLink repository={plugin.origin.repository} /></> : plugin.origin.path}</p>
              </div>
              <Toggle labelId={`${ids}-${plugin.id}`} checked={plugin.enabled} disabled={busy} onChange={(enabled) => { void run((connection) => connection.call('plugins.setEnabled', { id: plugin.id, enabled }), enabled ? t('PluginSettings.pluginEnabled') : t('PluginSettings.pluginDisabled')) }} />
            </div>
            {marketOn && <PluginTrust plugin={plugin} />}
            <PluginAccessDetails access={plugin.access ?? (plugin.code === false ? { antumi: [], network: [], files: [], processes: [] } : undefined)} contributions={plugin.contributions} skipped={plugin.skipped} summarize={Boolean(rpc?.features.includes('plugin-access'))} noCode={plugin.code === false} known={contributionName(plugin, pets)} />
            {plugin.update?.availability === 'available' && <p className="settings-status" role="status">{t('Updates.pluginVersion', { version: plugin.update.latestVersion ?? '' })}</p>}
            {plugin.update?.error && <p className="update-error" role="status">{t('Updates.checkFailed')} · {plugin.update.error}</p>}
            {plugin.problem && <p className="settings-status" role="status">{plugin.problem}</p>}
            <div className="plugin-actions">
              {plugin.dev && devMode && <button className="button" disabled={busy} onClick={() => { void run((connection) => connection.call('plugins.reloadDev', { id: plugin.id }), t('PluginDev.reloaded'), { pluginId: plugin.id }) }}>{t('PluginDev.reload')}</button>}
              {!plugin.dev && (plugin.origin.kind !== 'bundled' || recommended.some((entry) => entry.id === plugin.id)) && <button className="button plugin-update" disabled={busy} aria-busy={updating} onClick={() => { void run((connection) => updateAfterReview(connection, plugin), t('PluginSettings.checkedAndAppliedAvailableUpdates'), { pluginId: plugin.id }) }}>{updating && <span className="chat-spinner" aria-hidden="true" />}{updating ? t('PluginSettings.checkingAndUpdating') : t('PluginSettings.checkAndUpdate')}</button>}
              {plugin.problem && !plugin.dev && <button className="button" disabled={busy} onClick={() => { void run((connection) => connection.call('plugins.setEnabled', { id: plugin.id, enabled: true }), t('PluginSettings.pluginReloaded')) }}>{t('PluginSettings.retryLoading')}</button>}
              {!plugin.dev && plugin.versions.length > 1 && <ChatPicker label={t('PluginSettings.switchVersion', { value1: plugin.id })} value={plugin.version} placeholder={t('PluginSettings.chooseVersion')} size="large" placement="below" disabled={busy}
                options={plugin.versions.map((version) => ({ value: version, label: `${version}${version === plugin.version ? t('PluginSettings.current') : ''}` }))}
                onChange={(version) => { void run((connection) => rollbackAfterReview(connection, plugin, version), t('PluginSettings.pluginVersionSwitched')) }} />}
              <button className="button ghost" disabled={busy} onClick={() => setRemove(plugin.id)}>{plugin.dev ? t('PluginDev.remove') : t('PluginSettings.uninstall')}</button>
            </div>
            {typeof status?.at === 'object' && status.at.pluginId === plugin.id && <p className="settings-status plugin-update-status" role="status" data-ok>{status.text}</p>}
            {remove === plugin.id && <div className="plugin-actions">
              {plugin.sources.length > 0 && <span className="settings-note">{t('PluginSettings.sourceSettingsCredentialsAndImportedTasksAreKept')}</span>}
              <button className="button" disabled={busy} onClick={() => { void run((connection) => connection.call('plugins.uninstall', { id: plugin.id }), plugin.dev ? t('PluginDev.removed') : t('PluginSettings.pluginUninstalled')); setRemove(null) }}>{t('PluginSettings.confirmUninstall')}</button>
              <button className="button ghost" disabled={busy} onClick={() => setRemove(null)}>{t('ChatCommandSettings.cancel')}</button>
            </div>}
          </div>
        })}
      </SettingsGroup>}
      <IntegrationHelp kind="source" />
      {devSupported && <SettingsGroup>
        <SettingsRow label={t('PluginDev.switch')} description={t('PluginDev.switchDescription')} control={(labelId) => <Toggle labelId={labelId} checked={devMode} disabled={busy} onChange={(on) => { void setChatSettings({ pluginDeveloperMode: on }) }} />} />
      </SettingsGroup>}
    </div>
  )
}
