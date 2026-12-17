import { watch, type FSWatcher } from 'node:fs'
import { mkdir, mkdtemp, rm, lstat, readdir, readFile, realpath } from 'node:fs/promises'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { rcompare } from 'semver'
import { z } from 'zod'
import { accessCovered, isPinnedPluginEntry, PluginId, type PluginAccessAdded, type PluginApproval, pluginAccessAdded, type PluginWidenedRefusal, resolveUiLocale, PLUGIN_VIEW_LIMITS, pluginViewProblem, type PluginView, type PluginViewTarget, UiLocale as UiLocaleSchema, type PluginCallContext, type PluginMentionAnswer, type PluginMentionRequest, type PluginPromptContextAnswer, type PluginPromptContextDeclaration, type PluginCommandArgs, type PluginCommandResult, type PluginSettingsChange, type PluginSettingsState, type UiLocale, MAX_PLUGIN_PAGE_BYTES, MAX_PLUGIN_PAGE_PARAMS, type PinnedPluginEntry, type PluginEvent, PluginInfo, type PluginInspection, PluginManifest, type PluginMarket, type PluginMarketEntry, PluginMarketScan, type PluginPageFiles, PluginVersion, type PluginInstallSource, pluginContributions, pluginHasCode, SERVED_CONTRIBUTION_KINDS, type PluginStyleFiles, type PluginSkipped, type RecommendedPlugin } from '@antumi/protocol'
import { readJsonIfExists, writePrivateJson } from '@antumi/protocol/node'
import { renameWhenFree } from './patient-rename'
import { readStyleFiles } from './plugin-style-files'
import { githubPluginPackages, packagePath, readManifest, stagePinnedPlugin, stagePlugin } from './plugin-package'
import { flagFor, marketEntryFor, marketUpdate, PluginMarketIndex, sameAccess, sameMarketAccess } from './plugin-market'
import { PluginProcess } from './plugin-process'
import { sourceRejection } from './source-error'
import { Rejection } from './rejection'
import type { SourceProvider } from './source-provider'
import type { SourceService } from './source-service'
import type { SourceConfigStore } from './source-config'
import snapshot from './plugins-market-snapshot.json' with { type: 'json' }
import type { BrowserService } from './browser-service'
import { pluginBrowserRequest } from './plugin-browser'
import type { PluginContributor } from './plugin-contributor'
import type { PluginHost } from './plugin-host'
import type { PluginHostCall } from './plugin-process'
import type { PluginEventTarget } from './plugin-events'
import type { PluginData } from './plugin-data'
import type { PluginSettingsStore } from './plugin-settings'
import { PluginCallSlots } from './plugin-call-slots'

// handshakeVersion: the version whose handshake last passed, so core need not start it again at
// startup to know it speaks the protocol. Absent in records from before it, which start once to set it.
// verified: the kept versions installed from the market's index, with the hash their ZIP matched.
const Verified = z.object({ version: PluginVersion, sha256: z.string().regex(/^[0-9a-f]{64}$/), scanned: PluginMarketScan })
const Installed = z.object({ manifest: PluginManifest, enabled: z.boolean(), versions: z.array(PluginVersion), origin: PluginInfo.shape.origin, update: PluginInfo.shape.update, handshakeVersion: PluginVersion.optional(), verified: z.array(Verified).optional() })
// dev: loaded in place from origin's directory (plugins.installDev), nothing copied.
type Installed = z.infer<typeof Installed> & { dev?: true }
// A dev record is saved without versions, which an older core requires: it cannot read the record,
// keeps it as it was and never touches the directory it names.
const DevStored = z.object({ dev: z.literal(true), manifest: PluginManifest, enabled: z.boolean(), origin: z.object({ kind: z.literal('local'), path: z.string().min(1).max(4096) }) })
  .transform((record): Installed => ({ ...record, versions: [], update: undefined }))
const MAX_DEV_PLUGINS = 8
const MAX_PLUGIN_COMMANDS = 2
const MAX_PLUGIN_VIEW_CALLS = 2
const VIEW_CALL_MS = 20_000
// An `@` search answers as the user types: a call, waiting included, ends within this.
const MENTION_CALL_MS = 5000
const MAX_PLUGIN_MENTION_CALLS = 2
// Several files change in a burst when a bundler writes.
const DEV_DEBOUNCE_MS = 250
// Well after startup, which has enough to do.
const SWEEP_AFTER_MS = 30_000
export type DevWatcher = { close(): void }
// onChange fires for any change under the directory; onError when the watcher itself fails.
export type DevWatch = (directory: string, onChange: () => void, onError: (error: Error) => void) => DevWatcher
// host, data and settings: the host channel, each plugin's data and its settings (features
// plugin-host and plugin-settings). Without them calls carry no context and offer no host.
// events: where a plugin's lifecycle and its paused deliveries go (PluginEvents, set up after the
// service). installed and updated tell it a version went live; uninstalling is waited for, bounded
// by its own limit; reset: the plugin was switched on, off or changed, so its failures are forgiven.
export type PluginLifecycle = {
  installed(id: string): void
  updated(id: string, previousVersion: string): void
  uninstalling(id: string): Promise<void>
  reset(id: string): void
  paused(id: string): { error: string; at: number } | null
  // A plugin started for the first time since core did, so what it answers is now known.
  learned?(id: string): void
}
// targets: why a plugin could not read a view's task or conversation (plugin-targets.ts), null
// when it could; without it no view call takes a target.
// promptContext: whose prompt context is paused after failures (PluginPromptContext), and forgiving it.
// sweepAfterMs: how long after load the leftovers of a crash or a busy file are swept.
export type PluginServiceOptions = { watch?: DevWatch; debounceMs?: number; sweepAfterMs?: number; host?: PluginHost; data?: PluginData; settings?: PluginSettingsStore; events?: PluginLifecycle; targets?: (manifest: PluginManifest, target: PluginViewTarget) => string | null; promptContext?: { paused(id: string): { error: string; at: number } | null; reset(id: string): void } }
// An enabled plugin that adds context to messages, as PluginPromptContext matches them.
export type PluginPromptContextTarget = { id: string; name: string; declaration: PluginPromptContextDeclaration }

const watchDirectory: DevWatch = (directory, onChange, onError) => {
  // Recursive on macOS, Windows and Linux (Node 20+); a miss here is what plugins.reloadDev is for.
  const watcher: FSWatcher = watch(directory, { recursive: true, persistent: false }, (_event, name) => {
    if (!name || !/(?:^|[\\/])(?:node_modules|\.git)(?:[\\/]|$)/.test(name.toString())) onChange()
  })
  watcher.on('error', onError)
  return watcher
}
// locale: the interface language a client last used (see rememberLocale).
const Registry = z.object({ version: z.literal(1), plugins: z.array(Installed), owners: z.record(z.string(), z.string()), locale: UiLocaleSchema.optional() })
type Registry = Omit<z.infer<typeof Registry>, 'plugins'> & { plugins: Installed[] }
// process is absent for a package of data alone; handshaken, when preparing it called the plugin.
type Loaded = { manifest: PluginManifest; process?: PluginProcess; providers: SourceProvider[]; handshaken: boolean }
const ACCESS_WIDENED = 'plugin-access-widened'
const PACKAGE_CHANGED = 'plugin-package-changed'
// Refusals a client acts on by their reason, passed through serialize as they are.
const OWN_REASONS = new Set([ACCESS_WIDENED, PACKAGE_CHANGED, 'plugin-dev-disabled'])
// What the user agreed to, as a call says it: an approval naming the package, or acceptAccess from a
// client before approvals, which accepts what core last reported (or, kept: what a version on disk adds).
type Consent = { acceptAccess?: boolean; approval?: PluginApproval; kept?: boolean }
// A record this version cannot read still names its plugin, whose folders the sweep leaves alone.
const UnreadRecord = z.object({ manifest: z.object({ id: z.string() }) })
const STAGING = /^\.(?:install|inspect|check)-/

export class PluginService {
  private registry: Registry = { version: 1, plugins: [], owners: { jira: 'builtin', github: 'antumi.github' } }
  private readonly loaded = new Map<string, Loaded>()
  private readonly problems = new Map<string, string>()
  private readonly pageCalls = new Map<string, number>()
  private readonly commandCalls = new Map<string, number>()
  // View calls in flight per plugin, by what they fetch: an identical request joins the one running.
  private readonly viewCalls = new Map<string, Map<string, Promise<{ view: PluginView }>>>()
  private readonly mentionCalls = new Map<string, PluginCallSlots>()
  private readonly contributors: PluginContributor[] = []
  private readonly skipped = new Map<string, PluginSkipped[]>()
  private loadedOnce = false
  // Saved records this version cannot read (a newer Antumi's, say), written back as they were.
  private unread: unknown[] = []
  private pending: Promise<unknown> = Promise.resolve()
  private checking: Promise<PluginInfo[]> | null = null
  private closing = false
  private readonly index: PluginMarketIndex
  private developerMode = false
  private lastLocale?: UiLocale
  private readonly devWatchers = new Map<string, DevWatcher>()
  private readonly devTimers = new Map<string, NodeJS.Timeout>()
  private readonly watchDev: DevWatch
  private readonly debounceMs: number
  private readonly host?: PluginHost
  private readonly data?: PluginData
  private readonly settingsStore?: PluginSettingsStore
  private readonly lifecycle?: PluginLifecycle
  private readonly targets?: PluginServiceOptions['targets']
  private readonly promptContext?: PluginServiceOptions['promptContext']
  // Staging directories in use, which the sweep of crash leftovers must not touch.
  private readonly staging = new Set<string>()
  private readonly sweepAfterMs: number
  private sweepTimer?: NodeJS.Timeout

  constructor(
    private readonly root: string,
    private readonly antumiVersion: string,
    private readonly sources: SourceService,
    private readonly config: SourceConfigStore,
    private readonly builtins: readonly SourceProvider[],
    private readonly changed: (plugins: PluginInfo[]) => void = () => {},
    private readonly browser?: Pick<BrowserService, 'pluginSession'>,
    options: PluginServiceOptions = {}
  ) {
    this.watchDev = options.watch ?? watchDirectory
    this.debounceMs = options.debounceMs ?? DEV_DEBOUNCE_MS
    this.sweepAfterMs = options.sweepAfterMs ?? SWEEP_AFTER_MS
    this.host = options.host
    this.data = options.data
    this.settingsStore = options.settings
    this.lifecycle = options.events
    this.targets = options.targets
    this.promptContext = options.promptContext
    this.data?.watch(() => { if (!this.closing) this.changed(this.list()) })
    // A new index can flag or clear an installed version.
    this.index = new PluginMarketIndex(root, snapshot, () => { if (this.registry.plugins.length > 0) this.changed(this.list()) })
  }

  private save(registry: Registry): Promise<void> {
    const stored = registry.plugins.map((record) => record.dev ? { dev: true, manifest: record.manifest, enabled: record.enabled, origin: record.origin } : record)
    return writePrivateJson(this.pointer, { ...registry, ...(this.lastLocale ? { locale: this.lastLocale } : {}), plugins: [...stored, ...this.unread] })
  }

  async load(): Promise<void> {
    await mkdir(this.root, { recursive: true, mode: 0o700 })
    const raw = await readJsonIfExists(this.pointer)
    if (raw !== undefined) {
      const saved = Registry.extend({ plugins: z.array(z.unknown()) }).parse(raw)
      const plugins: Installed[] = []
      for (const record of saved.plugins) {
        const parsed = Installed.safeParse(record)
        const dev = parsed.success ? undefined : DevStored.safeParse(record)
        if (parsed.success) plugins.push(parsed.data)
        else if (dev?.success) plugins.push(dev.data)
        else this.unread.push(record)
      }
      if (this.unread.length > 0) console.error(`[plugins] ${this.unread.length} saved plugin record(s) could not be read and are left as they are`)
      this.lastLocale = saved.locale
      this.registry = { ...saved, plugins }
    }
    const marked = new Set<string>()
    for (const record of [...this.registry.plugins]) {
      try {
        const directory = this.directoryOf(record)
        if (!record.enabled) {
          await readManifest(directory, this.antumiVersion)
          continue
        }
        if (record.dev) {
          // The files are the author's and may have changed since: what they say now is what runs.
          const candidate = await this.prepare(directory)
          if (candidate.manifest.id !== record.manifest.id) throw new Error(`目录里的插件 ID 变成了 ${candidate.manifest.id}，与已注册的 ${record.manifest.id} 不一致`)
          const adopted = { ...record, manifest: candidate.manifest }
          this.registry = { ...this.registry, plugins: this.registry.plugins.map((entry) => entry === record ? adopted : entry), owners: withOwners(this.registry.owners, adopted) }
          this.loaded.set(record.manifest.id, candidate)
          continue
        }
        // A plugin reading no environment has nothing to learn at startup once it has handshaken.
        const deferred = record.manifest.env.length === 0 && record.handshakeVersion === record.manifest.version
        const candidate = await this.prepare(directory, deferred)
        if (!isDeepStrictEqual(candidate.manifest, record.manifest)) throw new Error('已安装插件的 manifest 发生改变')
        this.loaded.set(record.manifest.id, candidate)
        if (candidate.handshaken && record.handshakeVersion !== record.manifest.version) marked.add(record.manifest.id)
      } catch (error) { this.problems.set(record.manifest.id, this.message(error)) }
    }
    if (marked.size > 0) {
      const next = { ...this.registry, plugins: this.registry.plugins.map((record) => marked.has(record.manifest.id) ? { ...record, handshakeVersion: record.manifest.version } : record) }
      // A failed write costs only a handshake at the next start.
      await this.save(next).then(() => { this.registry = next }, (error: unknown) => console.error(`[plugins] could not record handshakes: ${this.message(error)}`))
    }
    this.publish([])
    this.loadedOnce = true
    void this.data?.refresh(this.registry.plugins.map((record) => record.manifest.id)).catch(() => {})
    // Off the startup path: contributors catch up with plugins removed, or added before they existed.
    void this.serialize(() => this.reconcileContributions(this.contributors)).catch(() => {})
    this.sweepTimer = setTimeout(() => {
      void this.serialize(() => this.sweep()).catch((error: unknown) => console.error(`[plugins] leftovers could not be swept: ${this.message(error)}`))
    }, this.sweepAfterMs)
    this.sweepTimer.unref()
  }

  // What a crash or a busy file left under root: staging directories, and folders of versions no
  // record keeps (an uninstall whose folder was in use). In turn with installs, so none goes mid-way.
  private async sweep(): Promise<void> {
    const kept = new Map(this.registry.plugins.map((record) => [record.manifest.id, new Set(record.dev ? [] : record.versions)]))
    const unread = this.unread.map((record) => UnreadRecord.safeParse(record).data?.manifest.id)
    // One that names no plugin could own any folder: then only staging goes.
    const others = unread.includes(undefined) ? null : new Set(unread)
    const remove = (target: string) => rm(target, { recursive: true, force: true, maxRetries: 2, retryDelay: 100 }).catch((error: unknown) => console.error(`[plugins] ${target} could not be removed: ${this.message(error)}`))
    for (const entry of await readdir(this.root, { withFileTypes: true }).catch(() => [])) {
      if (!entry.isDirectory()) continue
      const folder = path.join(this.root, entry.name)
      if (STAGING.test(entry.name)) {
        if (!this.staging.has(folder)) await remove(folder)
        continue
      }
      if (!others || others.has(entry.name) || !PluginId.safeParse(entry.name).success) continue
      const versions = kept.get(entry.name)
      if (!versions || versions.size === 0) {
        await remove(folder)
        continue
      }
      for (const version of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
        if (version.isDirectory() && PluginVersion.safeParse(version.name).success && !versions.has(version.name)) await remove(path.join(folder, version.name))
      }
    }
  }

  private async stagingDirectory(prefix: string): Promise<string> {
    const directory = await mkdtemp(path.join(this.root, prefix))
    this.staging.add(directory)
    return directory
  }

  private async dropStaging(directory: string): Promise<void> {
    try { await rm(directory, { recursive: true, force: true }) }
    finally { this.staging.delete(directory) }
  }

  // One per kind of contribution. One added after load() catches up on its own.
  addContributor(contributor: PluginContributor): void {
    if (this.contributors.some((entry) => entry.kind === contributor.kind)) throw new Error(`已有处理 ${contributor.kind} 的贡献者`)
    this.contributors.push(contributor)
    if (this.loadedOnce) void this.serialize(() => this.reconcileContributions([contributor])).catch(() => {})
  }

  private async reconcileContributions(contributors: readonly PluginContributor[]): Promise<void> {
    const installed = new Set(this.registry.plugins.map((record) => record.manifest.id))
    // One refused at load is held off like one turned off, until it loads again.
    const active = new Set(this.registry.plugins.filter((record) => record.enabled && this.loaded.has(record.manifest.id)).map((record) => record.manifest.id))
    for (const contributor of contributors) {
      await contributor.retain(installed, active).catch((error: unknown) => console.error(`[plugins] ${contributor.kind} contributions could not be cleaned up: ${this.message(error)}`))
    }
    const declaring = this.registry.plugins.filter((record) => record.enabled && this.loaded.has(record.manifest.id) && pluginContributions(record.manifest).length > 0)
    for (const record of declaring) await this.applyContributions(record)
    if (declaring.length > 0) this.changed(this.list())
  }

  // Never throws: what a contributor could not take, or failed on, is listed on the plugin instead.
  private async applyContributions(record: Installed): Promise<void> {
    const { id, version } = record.manifest
    // The libraries copy once per version, which a dev plugin's files do not follow.
    const plugin = { id, version: record.dev ? `${version}-dev.${Date.now()}` : version, directory: this.directoryOf(record), manifest: record.manifest }
    const declared = pluginContributions(record.manifest)
    const skipped: PluginSkipped[] = []
    for (const contributor of this.contributors) {
      try { skipped.push(...await contributor.apply(plugin)) }
      catch (error) { skipped.push(...declared.filter((item) => item.kind === contributor.kind).map((item) => ({ ...item, reason: this.message(error) }))) }
    }
    skipped.push(...declared.filter((item) => !SERVED_CONTRIBUTION_KINDS.includes(item.kind) && !this.contributors.some((contributor) => contributor.kind === item.kind)).map((item) => ({ ...item, reason: '当前版本的 Antumi 还不支持这类贡献' })))
    if (skipped.length > 0) this.skipped.set(id, skipped)
    else this.skipped.delete(id)
  }

  // forget: the plugin is uninstalled, so what the user chose on its contributions goes too;
  // otherwise it is only turned off and they wait for it to come back.
  private async withdrawContributions(id: string, forget: boolean): Promise<void> {
    this.skipped.delete(id)
    for (const contributor of this.contributors) {
      await (forget ? contributor.remove(id) : contributor.suspend(id)).catch((error: unknown) => console.error(`[plugins] ${contributor.kind} contributions of ${id} could not be removed: ${this.message(error)}`))
    }
  }

  market(refresh = false): Promise<PluginMarket> {
    return this.index.market(refresh)
  }

  // For clients from before the market: its entries, as the recommended list showed them.
  async recommended(): Promise<RecommendedPlugin[]> {
    await this.index.ready()
    return this.index.current().entries.map((entry) => ({
      id: entry.id, name: entry.name, repository: entry.repository, description: entry.description, descriptionEn: entry.descriptionEn,
      ...(entry.tagPrefix ? { tagPrefix: entry.tagPrefix } : {}),
      ...(!isPinnedPluginEntry(entry) && entry.asset ? { asset: entry.asset } : {}),
      ...(entry.previousRepositories ? { previousRepositories: entry.previousRepositories } : {})
    }))
  }

  installRecommended(id: string): Promise<PluginInfo> {
    return this.serialize(async () => {
      await this.index.ready()
      const entry = this.marketEntry(id, '这个插件不在推荐列表中')
      this.refuseDevClash(id)
      if (this.registry.plugins.some((record) => record.manifest.id === id)) return this.info(id)
      return isPinnedPluginEntry(entry) ? this.installPinned(entry) : this.installInner(this.recommendedSource(entry), id)
    })
  }

  // An installed plugin moves to the listed release as any update would, unless it came from
  // elsewhere (a fork), which the market's entry is not.
  installMarket(id: string, acceptAccess = false, approval?: PluginApproval): Promise<PluginInfo> {
    return this.serialize(async () => {
      await this.index.ready()
      const entry = this.marketEntry(id, '这个插件不在插件市场中')
      this.refuseDevClash(id)
      const record = this.registry.plugins.find((plugin) => plugin.manifest.id === id)
      if (!isPinnedPluginEntry(entry)) return record ? this.info(id) : this.installInner(this.recommendedSource(entry), id)
      if (record && !marketEntryFor(id, record.origin, [entry])) return this.info(id)
      return this.installPinned(entry, { acceptAccess, approval })
    })
  }

  private refuseDevClash(id: string): void {
    if (this.registry.plugins.some((record) => record.dev && record.manifest.id === id)) throw new Error(`${id} 正作为开发中的插件加载，请先移除它再安装`)
  }

  private marketEntry(id: string, missing: string): PluginMarketEntry {
    const entry = this.index.current().entries.find((entry) => entry.id === id)
    if (!entry) throw new Error(missing)
    return entry
  }

  private recommendedSource(entry: PluginMarketEntry): PluginInstallSource {
    if (isPinnedPluginEntry(entry)) return { kind: 'github', repository: entry.repository, ...(entry.tagPrefix ? { tagPrefix: entry.tagPrefix } : { asset: entry.asset }) }
    return { kind: 'github', repository: entry.repository, ...(entry.tagPrefix ? { tagPrefix: entry.tagPrefix } : {}), ...(entry.asset ? { asset: entry.asset } : {}) }
  }

  // The origin stays a GitHub source like any other, so it reads the same to an older client or
  // core; that the files are the scanned ones is kept in verified.
  private installPinned(entry: PinnedPluginEntry, consent: Consent = {}): Promise<PluginInfo> {
    if (flagFor(entry.id, entry.version, this.index.current().flagged)) throw new Error(`${entry.name} ${entry.version} 被插件市场标记为有问题，不能安装`)
    return this.installInner(this.recommendedSource(entry), entry.id, consent, entry)
  }

  private page(id: string, page: string) {
    if (this.closing) throw new Error('插件服务正在关闭')
    const record = this.record(id)
    if (!record.enabled) throw new Error('插件已停用')
    // A frame view is framed as a page is, by its id.
    const frame = record.manifest.contributes.views?.find((view) => view.id === page && view.render === 'frame')
    const declaration = record.manifest.contributes.pages.find((entry) => entry.id === page) ?? (frame?.entry ? { entry: frame.entry } : undefined)
    if (!declaration) throw new Error('插件未声明这个页面')
    const loaded = this.loaded.get(id)
    const runtime = loaded?.process
    if (!runtime) throw new Error(this.problems.get(id) ?? '插件未加载')
    return { record, declaration, runtime }
  }

  // The themes and palettes the plugin declares, for a client to take in (feature plugin-styles).
  async styleFiles(id: string): Promise<PluginStyleFiles> {
    try {
      const record = this.record(id)
      // Held off while it is off or refused, as its other contributions are.
      if (!record.enabled) throw new Error('插件已停用')
      const problem = this.problems.get(id)
      if (problem) throw new Error(problem)
      return await readStyleFiles(this.directoryOf(record), record.manifest.contributes)
    } catch (error) { throw sourceRejection(error) }
  }

  async pageFiles(id: string, page: string): Promise<PluginPageFiles> {
    try {
      const { record, declaration } = this.page(id, page)
      const root = record.dev ? await realpath(this.directoryOf(record)) : path.join(await realpath(this.root), id, record.manifest.version)
      if (await realpath(root) !== root) throw new Error('插件页面路径越界')
      const directory = path.dirname(packagePath(root, declaration.entry))
      const files: PluginPageFiles['files'] = []
      let bytes = 0
      const walk = async (folder: string, prefix: string): Promise<void> => {
        if (!(await realpath(folder)).startsWith(`${root}${path.sep}`)) throw new Error('插件页面路径越界')
        for (const entry of await readdir(folder, { withFileTypes: true })) {
          const name = `${prefix}${entry.name}`
          const file = packagePath(directory, name)
          const info = await lstat(file)
          if (info.isDirectory()) await walk(file, `${name}/`)
          else if (info.isFile()) {
            if (files.length >= 256) throw new Error('插件页面文件超过 256 个')
            bytes += info.size
            if (bytes > MAX_PLUGIN_PAGE_BYTES) throw new Error('插件页面文件超过 8 MiB')
            if (!(await realpath(file)).startsWith(`${root}${path.sep}`)) throw new Error('插件页面路径越界')
            const data = await readFile(file)
            if (data.length !== info.size) throw new Error('插件页面文件发生改变，请重试')
            files.push({ path: name, base64: data.toString('base64') })
          } else throw new Error('插件页面不允许符号链接或特殊文件')
        }
      }
      await walk(directory, '')
      return { version: record.manifest.version, entry: path.basename(declaration.entry), files }
    } catch (error) {
      // The plugin's folder went while it was read: removed or replaced mid-call.
      if (error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) throw sourceRejection(new Error('插件页面文件不可用，请重试'))
      throw sourceRejection(error)
    }
  }

  async pageCall(id: string, page: string, method: string, params: unknown, showTab?: (tabId: string) => void, locale?: UiLocale): Promise<{ result: unknown }> {
    let counted = false
    try {
      const { runtime, record } = this.page(id, page)
      const json = JSON.stringify(params)
      if (json === undefined || Buffer.byteLength(json) > MAX_PLUGIN_PAGE_PARAMS) throw new Error('插件页面参数必须是 JSON，且不超过 3 MiB')
      const calls = this.pageCalls.get(id) ?? 0
      if (calls >= 4) throw new Error('插件页面同时调用不能超过 4 个，请稍后重试')
      this.pageCalls.set(id, calls + 1)
      counted = true
      const browser = this.browser
      const context = await this.callContext(record.manifest, locale)
      return await runtime.call('page', { page, method, params, ...(context ? { context } : {}) }, undefined, undefined, browser ? async (request, signal) => {
        signal.throwIfAborted()
        const resolved = pluginBrowserRequest(record.manifest, request, this.root)
        const result = await browser.pluginSession(resolved)
        if (!signal.aborted && result.tabId && request.action === 'open') showTab?.(result.tabId)
        return result
      } : undefined, this.hostFor(record.manifest))
    } catch (error) { throw sourceRejection(error) }
    finally {
      if (counted) {
        // The call may have written files of its own.
        void this.data?.refresh([id]).catch(() => {})
        const remaining = (this.pageCalls.get(id) ?? 1) - 1
        if (remaining) this.pageCalls.set(id, remaining)
        else this.pageCalls.delete(id)
      }
    }
  }

  list(): PluginInfo[] {
    const { flagged } = this.index.current()
    return this.registry.plugins.map((record) => {
      const skipped = record.enabled ? this.skipped.get(record.manifest.id) : undefined
      const verified = record.verified?.find((entry) => entry.version === record.manifest.version)
      const flag = flagFor(record.manifest.id, record.manifest.version, flagged)
      const eventsPaused = this.lifecycle?.paused(record.manifest.id)
      const promptContextPaused = this.promptContext?.paused(record.manifest.id)
      return {
        id: record.manifest.id, version: record.manifest.version, sources: record.manifest.contributes.sources, pages: record.manifest.contributes.pages,
        enabled: record.enabled, versions: [...record.versions].sort(rcompare), origin: record.origin,
        problem: this.problems.get(record.manifest.id) ?? null,
        ...(record.update ? { update: record.update } : {}),
        ...this.described(record.manifest),
        contributions: pluginContributions(record.manifest),
        ...(skipped ? { skipped } : {}),
        ...(record.dev ? { dev: true as const } : {}),
        ...(verified ? { scanned: { version: verified.version, at: verified.scanned.at } } : {}),
        ...(flag ? { flagged: { reason: flag.reason, reasonEn: flag.reasonEn } } : {}),
        ...this.declared(record.manifest),
        ...(this.data ? { hasData: this.data.hasData(record.manifest.id) } : {}),
        ...(eventsPaused ? { eventsPaused } : {}),
        ...(promptContextPaused ? { promptContextPaused } : {})
      }
    })
  }

  // What the manifest declares to run in its backend, each left out when there is none.
  private declared(manifest: PluginManifest) {
    const { settings = [], events = [], schedules = [], commands = [], menus, views = [], mentions = [], promptContext } = manifest.contributes
    return {
      ...(views.length > 0 ? { views } : {}),
      ...(mentions.length > 0 ? { mentions } : {}),
      ...(promptContext ? { promptContext } : {}),
      ...(settings.length > 0 ? { settings } : {}),
      ...(events.length > 0 ? { events } : {}),
      ...(schedules.length > 0 ? { schedules } : {}),
      ...(commands.length > 0 ? { commands } : {}),
      ...(menus && Object.values(menus).some((ids) => ids.length > 0) ? { menus } : {}),
      ...(this.settingsStore?.missing(manifest.id, settings) ? { settingsMissing: true as const } : {})
    }
  }

  // Core has no interface language of its own: events and schedules involve no client, so the
  // language is the one a client last sent, kept in the registry file to survive a restart.
  private rememberLocale(locale: UiLocale | undefined): void {
    if (!locale || locale === this.lastLocale) return
    this.lastLocale = locale
    void this.save(this.registry).catch((error: unknown) => console.error(`[plugins] could not record the interface language: ${this.message(error)}`))
  }

  // What every call of a plugin's backend carries (PluginCallContext); none without the stores.
  private async callContext(manifest: PluginManifest, locale?: UiLocale): Promise<PluginCallContext | undefined> {
    if (!this.data || !this.settingsStore) return undefined
    this.rememberLocale(locale)
    const fields = manifest.contributes.settings ?? []
    return {
      settings: this.settingsStore.values(manifest.id, fields),
      secrets: fields.some((field) => field.type === 'secret') ? this.settingsStore.secrets(manifest.id) : {},
      // A client's, else the last one seen, else the system's where core runs.
      locale: locale ?? this.lastLocale ?? resolveUiLocale('system', [Intl.DateTimeFormat().resolvedOptions().locale]),
      dataDir: await this.data.filesDirectory(manifest.id)
    }
  }

  // The host channel for one plugin's call, checked against its installed manifest.
  private hostFor(manifest: PluginManifest): PluginHostCall | undefined {
    const host = this.host
    return host ? (method, params, signal) => host.call({ manifest, signal }, method, params) : undefined
  }

  // The enabled plugins with a process to call, and what each SDK announced it answers: what
  // PluginEvents works out its subscriptions and schedules from.
  eventTargets(): PluginEventTarget[] {
    return this.registry.plugins.flatMap((record) => {
      const process = record.enabled ? this.loaded.get(record.manifest.id)?.process : undefined
      return process ? [{ id: record.manifest.id, manifest: record.manifest, features: process.announced, ...(process.handledEvents ? { events: process.handledEvents } : {}) }] : []
    })
  }

  // An enabled plugin's manifest, started or not.
  enabledManifest(id: string): PluginManifest | null {
    const record = this.registry.plugins.find((entry) => entry.manifest.id === id)
    return record?.enabled ? record.manifest : null
  }

  // The listing changed without the service changing it (a plugin's events were paused).
  refresh(): void {
    if (!this.closing) this.changed(this.list())
  }

  resumeEvents(id: string): PluginInfo {
    this.record(id)
    this.lifecycle?.reset(id)
    this.changed(this.list())
    return this.info(id)
  }

  resumePromptContext(id: string): PluginInfo {
    this.record(id)
    this.promptContext?.reset(id)
    this.changed(this.list())
    return this.info(id)
  }

  // The enabled plugins declaring promptContext with a process to ask, less one whose SDK said it
  // does not answer context (unknown until its first start, which counts as might).
  promptContextTargets(): PluginPromptContextTarget[] {
    return this.registry.plugins.flatMap((record) => {
      const declaration = record.manifest.contributes.promptContext
      const process = record.enabled && declaration ? this.loaded.get(record.manifest.id)?.process : undefined
      if (!declaration || !process || (process.announced && !process.announced.includes('context'))) return []
      return [{ id: record.manifest.id, name: record.manifest.name ?? record.manifest.id, declaration }]
    })
  }

  // A matching message, for context to add to it; PluginPromptContext bounds it with signal.
  askPromptContext(id: string, conversationId: string, text: string, signal: AbortSignal): Promise<PluginPromptContextAnswer> {
    return this.backendCall(id, (runtime, context, host) => runtime.call('context', { conversationId, text, context }, signal, undefined, undefined, host))
  }

  // An `@` source searched, or the item picked from it: one the plugin declares, about a
  // conversation it can read when one is named. Two run per plugin; the rest wait, a newer search
  // of a source replacing one of it still waiting. Waiting included, it ends within MENTION_CALL_MS.
  async mention(id: string, request: PluginMentionRequest, locale?: UiLocale): Promise<PluginMentionAnswer> {
    let release: (() => void) | undefined
    try {
      const record = this.record(id)
      if (!record.enabled) throw new Error('插件已停用')
      if (!record.manifest.contributes.mentions?.some((source) => source.id === request.source)) throw new Error('插件没有声明这个引用来源')
      // Unknown until core first starts it; its handshake then refuses what it does not answer.
      const announced = this.loaded.get(id)?.process?.announced
      if (announced && !announced.includes('mention')) throw new Error('这个插件的版本不提供引用来源，请更新插件')
      if (request.conversationId) {
        const refusal = this.targets ? this.targets(record.manifest, { kind: 'conversation', id: request.conversationId }) : 'not-found'
        if (refusal) throw new Error(refusal === 'access-denied' ? '插件没有在访问清单里声明读取会话' : '插件看不到这个会话')
      }
      const signal = AbortSignal.timeout(MENTION_CALL_MS)
      const slots = this.mentionCalls.get(id) ?? new PluginCallSlots(MAX_PLUGIN_MENTION_CALLS)
      this.mentionCalls.set(id, slots)
      try { release = await slots.acquire(request.action === 'search' ? request.source : null, signal) }
      finally { if (!release && slots.idle) this.mentionCalls.delete(id) }
      return await this.backendCall(id, async (runtime, context, host) => {
        const answer = await runtime.call('mention', { ...request, context }, signal, undefined, undefined, host)
        if (request.action === 'search' ? !('items' in answer) : !('text' in answer)) throw new Error('插件返回的引用内容与请求不符')
        return answer
      }, locale)
    } catch (error) { throw sourceRejection(error) }
    finally {
      if (release) {
        release()
        if (this.mentionCalls.get(id)?.idle) this.mentionCalls.delete(id)
      }
    }
  }

  deliverEvents(id: string, events: PluginEvent[], signal?: AbortSignal): Promise<void> {
    return this.backendCall(id, async (runtime, context, host) => { await runtime.call('event', { events, context }, signal, undefined, undefined, host) })
  }

  deliverSchedule(id: string, schedule: string): Promise<void> {
    return this.backendCall(id, async (runtime, context, host) => { await runtime.call('schedule', { id: schedule, context }, undefined, undefined, undefined, host) })
  }

  // A command the user ran: one of those the plugin declares, with what they acted on, at most
  // two at a time per plugin. Its refusals reach the user as its message.
  async command(id: string, command: string, args: PluginCommandArgs | undefined, locale?: UiLocale): Promise<PluginCommandResult> {
    let counted = false
    try {
      const record = this.record(id)
      if (!record.enabled) throw new Error('插件已停用')
      if (!record.manifest.contributes.commands?.some((each) => each.id === command)) throw new Error('插件没有声明这个命令')
      if (args?.view && !record.manifest.contributes.views?.some((each) => each.id === args.view?.id)) throw new Error('插件没有声明这个视图')
      // Unknown until core first starts it (startup defers that): then try, and the handshake refuses what it does not answer.
      const refusal = () => new Error('这个插件的版本不处理命令，请更新插件')
      const announced = this.loaded.get(id)?.process?.announced
      if (announced && !announced.includes('command')) throw refusal()
      const running = this.commandCalls.get(id) ?? 0
      if (running >= MAX_PLUGIN_COMMANDS) throw new Error(`插件同时运行的命令不能超过 ${MAX_PLUGIN_COMMANDS} 个，请稍后重试`)
      this.commandCalls.set(id, running + 1)
      counted = true
      try {
        return await this.backendCall(id, (runtime, context, host) => runtime.call('command', { id: command, ...(args ? { args } : {}), context }, undefined, undefined, undefined, host), locale)
      } catch (error) {
        // The handshake just told what it answers: say it as a refusal up front would have.
        const learned = this.loaded.get(id)?.process?.announced
        throw !announced && learned && !learned.includes('command') ? refusal() : error
      }
    } catch (error) { throw sourceRejection(error) }
    finally {
      if (counted) {
        const remaining = (this.commandCalls.get(id) ?? 1) - 1
        if (remaining) this.commandCalls.set(id, remaining)
        else this.commandCalls.delete(id)
      }
    }
  }

  // A declarative view's content now: one the plugin declares, about a target it can read (a panel's
  // task or conversation; an overview card has none). At most two calls run per plugin; a request
  // the same as one running joins it.
  async view(id: string, viewId: string, target: PluginViewTarget | undefined, locale?: UiLocale): Promise<{ view: PluginView }> {
    try {
      const record = this.record(id)
      if (!record.enabled) throw new Error('插件已停用')
      const declaration = record.manifest.contributes.views?.find((view) => view.id === viewId)
      if (!declaration) throw new Error('插件没有声明这个视图')
      if (declaration.render === 'frame') throw new Error('自绘视图的文件和调用请走插件页面的接口')
      if (declaration.slot === 'overview' && target) throw new Error('概览卡片不跟随任务或会话')
      if (declaration.slot === 'panel' && !target) throw new Error('面板需要它跟随的任务或会话')
      // Unknown until core first starts it; its handshake then refuses what it does not answer.
      const announced = this.loaded.get(id)?.process?.announced
      if (announced && !announced.includes('view')) throw new Error('这个插件的版本不提供视图，请更新插件')
      if (target) {
        const refusal = this.targets ? this.targets(record.manifest, target) : 'not-found'
        if (refusal) throw new Error(refusal === 'access-denied' ? `插件没有在访问清单里声明读取${target.kind === 'task' ? '任务' : '会话'}` : `插件看不到这个${target.kind === 'task' ? '任务' : '会话'}`)
      }
      const key = JSON.stringify([viewId, target?.kind ?? null, target?.id ?? null, locale ?? null])
      const running = this.viewCalls.get(id) ?? new Map<string, Promise<{ view: PluginView }>>()
      const joined = running.get(key)
      if (joined) return await joined
      if (running.size >= MAX_PLUGIN_VIEW_CALLS) throw new Error(`插件同时取的视图不能超过 ${MAX_PLUGIN_VIEW_CALLS} 个，请稍后重试`)
      const commands = new Set((record.manifest.contributes.commands ?? []).map((command) => command.id))
      const call = this.backendCall(id, async (runtime, context, host) => {
        const view = await runtime.call('view', { id: viewId, ...(target ? { target } : {}), context }, AbortSignal.timeout(VIEW_CALL_MS), undefined, undefined, host)
        // Its shape the process checked; what needs the manifest is checked here.
        const problem = pluginViewProblem(view, PLUGIN_VIEW_LIMITS, commands)
        if (problem) throw new Error(`插件返回的视图无效：${problem}`)
        return { view }
      }, locale).finally(() => {
        running.delete(key)
        if (running.size === 0) this.viewCalls.delete(id)
      })
      running.set(key, call)
      this.viewCalls.set(id, running)
      return await call
    } catch (error) { throw sourceRejection(error) }
  }

  // No client is involved, so the context's locale is the last one a client used (callContext). The call is
  // bounded by the process's own limit for backend calls.
  private async backendCall<T>(id: string, call: (runtime: PluginProcess, context: PluginCallContext, host: PluginHostCall | undefined) => Promise<T>, locale?: UiLocale): Promise<T> {
    if (this.closing) throw new Error('插件服务正在关闭')
    const record = this.record(id)
    if (!record.enabled) throw new Error('插件已停用')
    const runtime = this.loaded.get(id)?.process
    if (!runtime) throw new Error(this.problems.get(id) ?? '插件未加载')
    const context = await this.callContext(record.manifest, locale)
    if (!context) throw new Error('插件设置不可用')
    try { return await call(runtime, context, this.hostFor(record.manifest)) }
    finally { void this.data?.refresh([id]).catch(() => {}) }
  }

  // Whether calls get a context, the host channel and settings (features plugin-host, plugin-settings).
  hostReady(): boolean {
    return Boolean(this.host && this.data && this.settingsStore)
  }

  settings(id: string): PluginSettingsState {
    try {
      const store = this.requireSettings()
      return store.state(id, this.record(id).manifest.contributes.settings ?? [])
    } catch (error) { throw error instanceof Rejection ? error : new Rejection('plugin-failed', this.message(error)) }
  }

  saveSettings(id: string, values: PluginSettingsChange): Promise<PluginSettingsState> {
    return this.serialize(async () => {
      const state = await this.requireSettings().save(id, this.record(id).manifest.contributes.settings ?? [], values)
      this.changed(this.list())
      return state
    })
  }

  private requireSettings(): PluginSettingsStore {
    if (!this.settingsStore) throw new Error('插件设置不可用')
    return this.settingsStore
  }

  private described(manifest: PluginManifest) {
    return {
      ...(manifest.name !== undefined ? { name: manifest.name } : {}),
      ...(manifest.description !== undefined ? { description: manifest.description } : {}),
      ...(manifest.translations ? { translations: manifest.translations } : {}),
      ...(manifest.access ? { access: manifest.access } : {}),
      code: pluginHasCode(manifest)
    }
  }

  install(source: PluginInstallSource, acceptAccess = false, approval?: PluginApproval): Promise<PluginInfo> {
    return this.serialize(() => this.installInner(source, undefined, { acceptAccess, approval }))
  }

  // Reads a package's manifest the way install would, without keeping it or running any of it.
  async inspect(source: PluginInstallSource): Promise<PluginInspection> {
    if (this.closing) throw new Rejection('plugin-failed', '插件服务正在关闭')
    const staging = await this.stagingDirectory('.inspect-')
    try {
      const { sha256 } = await stagePlugin(source, staging)
      const manifest = await readManifest(staging, this.antumiVersion)
      return { ...this.inspection(manifest), ...(sha256 ? { sha256 } : {}) }
    } catch (error) { throw new Rejection('plugin-failed', this.message(error)) }
    finally { await this.dropStaging(staging) }
  }

  // A version kept on disk, read the way inspect reads a package: the client cannot see its manifest.
  async inspectVersion(id: string, version: string): Promise<PluginInspection> {
    try {
      const record = this.record(id)
      if (record.dev || !record.versions.includes(version)) throw new Error('没有保留这个版本')
      return this.inspection(await readManifest(path.join(this.root, id, version), this.antumiVersion))
    } catch (error) { throw new Rejection('plugin-failed', this.message(error)) }
  }

  // added: over the version of it installed now, which installing or switching would replace.
  private inspection(manifest: PluginManifest): PluginInspection {
    const current = this.registry.plugins.find((record) => record.manifest.id === manifest.id)
    const added = current && !current.dev ? pluginAccessAdded(current.manifest, manifest) : null
    return { id: manifest.id, version: manifest.version, ...this.described(manifest), sources: manifest.contributes.sources, pages: manifest.contributes.pages, contributions: pluginContributions(manifest), ...(added ? { added } : {}) }
  }

  // The developer switch is core's setting, not a client's: the directory is on core's machine, and a
  // remote core must refuse whatever client asks.
  setDeveloperMode(on: boolean): void {
    if (this.developerMode === on) return
    this.developerMode = on
    this.syncWatchers()
  }

  private requireDeveloperMode(): void {
    if (!this.developerMode) throw new Rejection('plugin-dev-disabled', '开发者模式未开启')
  }

  // Reads a directory's manifest in place, as installDev would, without registering or running it.
  async inspectDev(directory: string): Promise<PluginInspection> {
    this.requireDeveloperMode()
    if (this.closing) throw new Rejection('plugin-failed', '插件服务正在关闭')
    try { return this.inspection(await readManifest(await this.devDirectory(directory), this.antumiVersion)) }
    catch (error) { throw new Rejection('plugin-failed', this.message(error)) }
  }

  // Registers a directory to run from where it is. A bundler's output changes in place, so the
  // version need not: the plugin reloads on change (watchDirectory) or on reloadDev.
  async installDev(directory: string): Promise<PluginInfo> {
    this.requireDeveloperMode()
    return this.serialize(async () => {
      const where = await this.devDirectory(directory)
      const manifest = await readManifest(where, this.antumiVersion)
      const current = this.registry.plugins.find((entry) => entry.manifest.id === manifest.id)
      if (current && !current.dev) throw new Error(`已安装了插件 ${manifest.id}，请先卸载它再加载开发中的版本`)
      if (current && current.origin.kind === 'local' && current.origin.path !== where) throw new Error(`插件 ${manifest.id} 已从 ${current.origin.path} 加载，请先移除它`)
      if (!current && this.registry.plugins.filter((entry) => entry.dev).length >= MAX_DEV_PLUGINS) throw new Error(`最多同时加载 ${MAX_DEV_PLUGINS} 个开发中的插件`)
      const candidate = await this.prepare(where)
      const record: Installed = { manifest: candidate.manifest, enabled: true, versions: [], origin: { kind: 'local', path: where }, dev: true }
      await this.activate(record, candidate)
      return this.info(manifest.id)
    })
  }

  // For what the watcher can miss: a file system that sends no events (a network share, a container
  // mount), or a core that was told of none while the switch was off.
  async reloadDev(id: string): Promise<PluginInfo> {
    this.requireDeveloperMode()
    return this.serialize(() => this.reloadDevInner(id))
  }

  // A failed reload keeps the record and says why: the plugin stops serving until a change fixes it.
  private async reloadDevInner(id: string): Promise<PluginInfo> {
    const record = this.record(id)
    if (!record.dev) throw new Error('只有开发中的插件可以重新加载')
    if (!record.enabled) return this.info(id)
    try {
      const directory = this.directoryOf(record)
      const manifest = await readManifest(directory, this.antumiVersion)
      if (manifest.id !== id) throw new Error(`目录里的插件 ID 变成了 ${manifest.id}，与已注册的 ${id} 不一致；请移除后重新加载`)
      const candidate = await this.prepare(directory)
      await this.activate({ ...record, manifest: candidate.manifest }, candidate)
    } catch (error) {
      const ids = record.manifest.contributes.sources.map((source) => source.id)
      await this.sources.pause(ids)
      try {
        this.loaded.get(id)?.process?.stop()
        this.loaded.delete(id)
        this.problems.set(id, this.message(error))
        // Nor do its skills, servers or commands from the last good load: they come back when it loads.
        await this.withdrawContributions(id, false)
      } finally { this.publish(ids) }
    }
    return this.info(id)
  }

  private async devDirectory(directory: string): Promise<string> {
    if (!path.isAbsolute(directory)) throw new Error('请给出插件目录的完整路径')
    const real = await realpath(directory)
    if (!(await lstat(real)).isDirectory()) throw new Error('插件目录无效')
    return real
  }

  private directoryOf(record: Installed): string {
    return record.dev && record.origin.kind === 'local' ? record.origin.path : path.join(this.root, record.manifest.id, record.manifest.version)
  }

  // A watcher exists for an enabled dev plugin while the switch is on, and for nothing else.
  private syncWatchers(): void {
    const wanted = new Map(this.registry.plugins.filter((record) => record.dev && record.enabled && this.developerMode && !this.closing).map((record) => [record.manifest.id, this.directoryOf(record)]))
    for (const [id, watcher] of this.devWatchers) {
      if (wanted.has(id)) continue
      watcher.close()
      this.devWatchers.delete(id)
      clearTimeout(this.devTimers.get(id))
      this.devTimers.delete(id)
    }
    for (const [id, directory] of wanted) {
      if (this.devWatchers.has(id)) continue
      try {
        this.devWatchers.set(id, this.watchDev(directory, () => this.devChanged(id), (error) => {
          console.error(`[plugins] watching ${directory} failed: ${error.message}`)
          this.devWatchers.get(id)?.close()
          this.devWatchers.delete(id)
        }))
      } catch (error) { console.error(`[plugins] cannot watch ${directory}, reload it by hand: ${this.message(error)}`) }
    }
  }

  private devChanged(id: string): void {
    clearTimeout(this.devTimers.get(id))
    this.devTimers.set(id, setTimeout(() => {
      this.devTimers.delete(id)
      void this.serialize(() => this.reloadDevInner(id)).catch(() => {})
    }, this.debounceMs))
  }

  githubPackages(repository: string): Promise<{ tag: string, packages: string[] }> {
    return this.serialize(() => githubPluginPackages(repository))
  }

  update(id: string, acceptAccess = false, approval?: PluginApproval): Promise<PluginInfo> {
    return this.serialize(async () => {
      await this.index.ready()
      const record = this.record(id)
      if (record.dev) throw new Error('开发中的插件没有更新，改动会自动重新加载')
      const pinned = marketEntryFor(id, record.origin, this.index.current().entries)
      return pinned ? this.installPinned(pinned, { acceptAccess, approval }) : this.installInner(this.updateSource(record), id, { acceptAccess, approval })
    })
  }

  // Inspect the package without starting its backend or changing the active version.
  checkUpdates(refresh = false): Promise<PluginInfo[]> {
    if (this.closing) return Promise.reject(new Error('插件服务正在关闭'))
    this.checking ??= this.inspectUpdates(refresh).finally(() => { this.checking = null })
    return this.checking
  }

  // The index is fetched only on refresh; without it the copy already known answers.
  private async inspectUpdates(refresh: boolean): Promise<PluginInfo[]> {
    if (refresh) await this.index.market(true)
    else await this.index.ready()
    const { entries, flagged } = this.index.current()
    const installed = [...this.registry.plugins]
    const records: Installed[] = []
    for (const record of installed) {
      if (this.closing) break
      if (record.dev) { records.push(record); continue }
      // A plugin the market lists updates from the index alone: never a release it has not scanned.
      const pinned = marketEntryFor(record.manifest.id, record.origin, entries)
      if (pinned) {
        const update = marketUpdate(record.manifest, record.versions, pinned, flagged, Date.now())
        const same = record.update && isDeepStrictEqual({ ...record.update, checkedAt: 0 }, { ...update, checkedAt: 0 })
        records.push(same ? record : { ...record, update })
        continue
      }
      const ttl = record.update?.error ? 5 * 60_000 : 60 * 60_000
      if (!refresh && record.update && Date.now() - record.update.checkedAt < ttl) {
        records.push(record)
        continue
      }
      let update: NonNullable<Installed['update']>
      if (record.origin.kind === 'local' || (record.origin.kind === 'bundled' && !entries.some((entry) => entry.id === record.manifest.id))) {
        update = { availability: 'manual', latestVersion: null, checkedAt: Date.now(), error: null }
      } else {
        const staging = await this.stagingDirectory('.check-')
        try {
          await stagePlugin(this.updateSource(record), staging)
          const manifest = await readManifest(staging, this.antumiVersion)
          if (manifest.id !== record.manifest.id) throw new Error('更新包的插件 ID 不匹配')
          // A version kept on disk is one the user switched back from: the version menu has it.
          const available = rcompare(manifest.version, record.manifest.version) < 0 && !record.versions.includes(manifest.version)
          const added = available ? pluginAccessAdded(record.manifest, manifest) : null
          update = { availability: available ? 'available' : 'current', latestVersion: manifest.version, checkedAt: Date.now(), error: null, ...(added ? { accessAdded: added } : {}) }
        } catch (error) {
          update = { availability: 'error', latestVersion: null, checkedAt: Date.now(), error: this.message(error) }
        } finally { await this.dropStaging(staging) }
      }
      records.push({ ...record, update })
    }
    if (records.length === installed.length && records.every((record, index) => record === installed[index])) return this.list()
    return this.serialize(async () => {
      // An install or removal may finish while the network check is in flight.
      const plugins = this.registry.plugins.map((current) => {
        const checked = records.find((record) => record.manifest.id === current.manifest.id && record.manifest.version === current.manifest.version && isDeepStrictEqual(record.origin, current.origin))
        return checked ? { ...current, update: checked.update } : current
      })
      const next = { ...this.registry, plugins }
      await this.save(next)
      this.registry = next
      const result = this.list()
      this.changed(result)
      return result
    })
  }

  private updateSource(record: Installed): PluginInstallSource {
    const origin = record.origin
    if (origin.kind === 'bundled') return this.recommendedSource(this.marketEntry(record.manifest.id, '这个插件不在推荐列表中'))
    if (origin.kind === 'local') return origin
    const entry = this.index.current().entries.find((entry) => entry.id === record.manifest.id)
    // Only known addresses migrate; forks and local installs stay theirs.
    if (entry && (entry.previousRepositories?.includes(origin.repository) || (entry.repository === origin.repository && !origin.tagPrefix))) return this.recommendedSource(entry)
    return { ...origin, tag: undefined }
  }

  setEnabled(id: string, enabled: boolean): Promise<PluginInfo> {
    return this.serialize(async () => {
      const record = this.record(id)
      // Turning one off is always allowed; running the author's files again needs the switch.
      if (record.dev && enabled) this.requireDeveloperMode()
      const candidate = enabled ? await this.prepare(this.directoryOf(record)) : undefined
      if (record.dev) {
        if (candidate && candidate.manifest.id !== id) throw new Error(`目录里的插件 ID 变成了 ${candidate.manifest.id}，与已注册的 ${id} 不一致`)
        await this.activate({ ...record, enabled, manifest: candidate?.manifest ?? record.manifest }, candidate)
        return this.info(id)
      }
      if (candidate && !isDeepStrictEqual(candidate.manifest, record.manifest)) throw new Error('已安装插件的 manifest 发生改变，请安装新的版本')
      await this.activate({ ...record, enabled }, candidate)
      return this.info(id)
    })
  }

  rollback(id: string, version: string, acceptAccess = false, approval?: PluginApproval): Promise<PluginInfo> {
    return this.serialize(async () => {
      const record = this.record(id)
      if (record.dev) throw new Error('开发中的插件没有可切换的版本')
      if (!record.versions.includes(version)) throw new Error('没有保留这个版本')
      // Before preparing, which would start the version being switched to.
      const kept = await readManifest(path.join(this.root, id, version), this.antumiVersion)
      this.checkApproved(kept, null, approval)
      this.checkWidening(record, kept, { acceptAccess, approval, kept: true })
      const candidate = await this.prepare(path.join(this.root, id, version))
      if (candidate.manifest.id !== id || candidate.manifest.version !== version) throw new Error('版本目录与 manifest 不匹配')
      await this.activate({ ...record, manifest: candidate.manifest }, record.enabled ? candidate : undefined, candidate)
      return this.info(id)
    })
  }

  // deleteData: its data directory goes too; settings and secrets go either way.
  uninstall(id: string, deleteData = false): Promise<void> {
    return this.serialize(async () => {
      const record = this.record(id)
      // While it can still answer: its own goodbye, waited for within its limit.
      await this.lifecycle?.uninstalling(id).catch(() => {})
      const ids = record.manifest.contributes.sources.map((source) => source.id)
      await this.sources.pause(ids)
      try {
        const next = { ...this.registry, plugins: this.registry.plugins.filter((plugin) => plugin.manifest.id !== id) }
        await this.save(next)
        this.registry = next
        this.loaded.get(id)?.process?.stop()
        this.loaded.delete(id)
        this.problems.delete(id)
        await this.withdrawContributions(id, true)
      } finally { this.publish(ids) }
      // Source settings, credentials and imported tasks intentionally survive uninstall. Its own
      // settings and secrets go, and its data when asked, whether or not its files can: a file still
      // open (an agent's MCP server on Windows) must not keep them for the next package with its id.
      let failure: unknown
      await this.settingsStore?.remove(id).catch((error: unknown) => { failure ??= error })
      if (deleteData) await this.data?.remove(id).catch((error: unknown) => { failure ??= error })
      // A dev plugin's directory is the author's: it is only let go of. A folder still in use is
      // swept at a later start.
      if (!record.dev) {
        await rm(path.join(this.root, id), { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
          .catch((error: unknown) => console.error(`[plugins] the files of ${id} could not be removed yet: ${this.message(error)}`))
      }
      if (failure !== undefined) throw failure
    })
  }

  async close(): Promise<void> {
    this.closing = true
    clearTimeout(this.sweepTimer)
    this.syncWatchers()
    for (const plugin of this.loaded.values()) plugin.process?.stop()
    await this.checking?.catch(() => {})
    await this.pending.catch(() => {})
    for (const plugin of this.loaded.values()) plugin.process?.stop()
  }

  private get pointer(): string { return path.join(this.root, 'active.json') }

  private serialize<T>(run: () => Promise<T>): Promise<T> {
    const next = this.pending.then(() => {
      if (this.closing) throw new Error('插件服务正在关闭')
      return run()
    }).catch((error: unknown) => { throw error instanceof Rejection && OWN_REASONS.has(error.reason) ? error : new Rejection('plugin-failed', this.message(error)) })
    this.pending = next.catch(() => {})
    return next
  }

  // pinned: the market's entry the package must be, byte for byte and in what its manifest says.
  // expectedId: an update of that plugin, from where it updates. consent: what the user agreed to.
  private async installInner(source: PluginInstallSource, expectedId?: string, consent: Consent = {}, pinned?: PinnedPluginEntry): Promise<PluginInfo> {
    const origin: Installed['origin'] = source
    const staging = await this.stagingDirectory('.install-')
    let installedPath: string | undefined
    let installedVersion: { id: string; version: string } | undefined
    try {
      let sha256: string | null = null
      if (pinned) {
        await stagePinnedPlugin(pinned, staging)
        sha256 = pinned.sha256
      } else sha256 = (await stagePlugin(source, staging)).sha256
      const manifest = await readManifest(staging, this.antumiVersion)
      this.refuseDevClash(manifest.id)
      if (pinned) this.checkPinned(manifest, pinned)
      if (expectedId && manifest.id !== expectedId) throw new Error('更新包的插件 ID 不匹配')
      this.checkOwners(manifest)
      const current = this.registry.plugins.find((entry) => entry.manifest.id === manifest.id)
      // The market's own entry and updates come from where the plugin does; a package naming its id
      // from anywhere else is another one, and would be handed its settings, secrets and data.
      if (current && !expectedId && !pinned && !this.sameOrigin(manifest.id, current.origin, origin)) {
        throw new Error(`已安装的插件 ${manifest.id} 来自${originText(current.origin)}，这个包来自别处，不能接替它；要换用这个包，请先卸载已安装的插件`)
      }
      if (expectedId && current && rcompare(manifest.version, current.manifest.version) > 0) throw new Error('发布版本早于当前版本，请使用版本切换回退')
      // A refused update says what the release now is, for the next look at it.
      const refused = async (error: unknown): Promise<unknown> => {
        if (expectedId && current) await this.noteUpdate(current, manifest)
        return error
      }
      try { this.checkApproved(manifest, sha256, consent.approval) } catch (error) { throw await refused(error) }
      if (current?.versions.includes(manifest.version)) {
        if (expectedId && current.manifest.version === manifest.version) {
          // Files installed some other way count as scanned only when they are the very same.
          const verified = pinned && await sameFiles(staging, path.join(this.root, manifest.id, manifest.version)) ? withVerified(current, pinned) : current.verified
          if (!isDeepStrictEqual(current.origin, origin) || !isDeepStrictEqual(current.verified, verified)) {
            const next = { ...this.registry, plugins: this.registry.plugins.map((record) => record.manifest.id === manifest.id ? { ...record, origin, ...(verified ? { verified } : {}) } : record) }
            await this.save(next)
            this.registry = next
            this.publish([])
          }
          return this.info(manifest.id)
        }
        throw new Error('这个版本已经安装，请选择切换版本')
      }
      try { this.checkWidening(current, manifest, consent) } catch (error) { throw await refused(error) }
      const preview = await this.prepare(staging)
      await this.validateSettings(preview)
      const directory = path.join(this.root, manifest.id)
      await mkdir(directory, { recursive: true, mode: 0o700 })
      const destination = path.join(directory, manifest.version)
      // An unreferenced directory can remain after a crash between staging and pointer commit.
      try {
        const existing = await lstat(destination)
        if (!existing.isDirectory()) throw new Error('版本目录无效')
        await rm(destination, { recursive: true })
      }
      catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error }
      await renameWhenFree(staging, destination)
      installedPath = destination
      installedVersion = { id: manifest.id, version: manifest.version }
      const candidate = await this.prepare(destination)
      const verified = pinned ? withVerified(current, pinned) : current?.verified
      const record: Installed = { manifest, enabled: current?.enabled ?? true, versions: [...(current?.versions ?? []), manifest.version], origin, ...(verified ? { verified } : {}) }
      await this.activate(record, record.enabled ? candidate : undefined, candidate)
      return this.info(manifest.id)
    } finally {
      await this.dropStaging(staging)
      const installed = installedVersion
      const retained = installed && this.registry.plugins.some((record) => record.manifest.id === installed.id && record.versions.includes(installed.version))
      if (installedPath && !retained) await rm(installedPath, { recursive: true, force: true })
    }
  }

  // deferred: build the providers without starting the plugin (see deferredProviders).
  private async prepare(directory: string, deferred = false): Promise<Loaded> {
    const manifest = await readManifest(directory, this.antumiVersion)
    this.checkOwners(manifest)
    if (!manifest.entry) return { manifest, providers: [], handshaken: false }
    const process = new PluginProcess(manifest, packagePath(directory, manifest.entry.main))
    process.onAnnounced = () => this.lifecycle?.learned?.(manifest.id)
    return deferred ? { manifest, process, providers: process.deferredProviders(), handshaken: false } : { manifest, process, providers: await process.providers(), handshaken: true }
  }

  // What the market showed is what gets installed; the hash already held the bytes to the scanned ZIP.
  private checkPinned(manifest: PluginManifest, entry: PinnedPluginEntry): void {
    if (manifest.id !== entry.id || manifest.version !== entry.version) throw new Error(`插件包是 ${manifest.id} ${manifest.version}，与插件市场的 ${entry.id} ${entry.version} 不一致，已拒绝安装`)
    if (!sameMarketAccess(manifest.access, entry.access)) throw new Error('插件包声明的访问范围与插件市场显示的不一致，已拒绝安装')
    if (pluginHasCode(manifest) !== entry.code) throw new Error('插件包是否含代码与插件市场显示的不一致，已拒绝安装')
  }

  // The package is the one the user was shown, else nothing is installed. Without an approval (a
  // client from before them) there is nothing to hold it to.
  private checkApproved(manifest: PluginManifest, sha256: string | null, approval: PluginApproval | undefined): void {
    if (!approval) return
    const changed = approval.id !== manifest.id || approval.version !== manifest.version
      || (approval.sha256 !== undefined && approval.sha256 !== sha256)
      || (approval.access !== undefined && !sameAccess(approval.access ?? undefined, manifest.access))
      || (approval.code !== undefined && approval.code !== pluginHasCode(manifest))
    if (changed) throw new Rejection(PACKAGE_CHANGED, `插件包已不是你确认时的 ${approval.id} ${approval.version}（现在是 ${manifest.id} ${manifest.version}），没有安装。请重新查看后再试`)
  }

  // A version that adds to what the running one reaches (its access list, code, MCP servers) waits
  // for the user to accept exactly that difference. A first install has nothing to compare with: the
  // client shows the whole list (plugins.inspect), which checkApproved holds the package to.
  private checkWidening(current: Installed | undefined, next: PluginManifest, consent: Consent): void {
    const added = current ? pluginAccessAdded(current.manifest, next) : null
    if (!current || !added) return
    const seen = consent.approval ? consent.approval.added
      : !consent.acceptAccess ? undefined
      : consent.kept ? added
      : current.update?.latestVersion === next.version ? current.update.accessAdded : undefined
    if (seen && accessCovered(added, seen)) return
    const payload: PluginWidenedRefusal = { version: next.version, added }
    throw new Rejection(ACCESS_WIDENED, `${next.name ?? next.id} ${next.version} 需要更多访问权限，请确认后再切换`, undefined, payload)
  }

  // Records a newer release found by an update that was refused, so clients list what it now is.
  private async noteUpdate(current: Installed, manifest: PluginManifest): Promise<void> {
    if (rcompare(manifest.version, current.manifest.version) >= 0) return
    const added: PluginAccessAdded | null = pluginAccessAdded(current.manifest, manifest)
    const update = { availability: 'available' as const, latestVersion: manifest.version, checkedAt: Date.now(), error: null, ...(added ? { accessAdded: added } : {}) }
    const next = { ...this.registry, plugins: this.registry.plugins.map((record) => record === current ? { ...record, update } : record) }
    try {
      await this.save(next)
      this.registry = next
      this.changed(this.list())
    } catch (error) { console.error(`[plugins] could not record the release of ${current.manifest.id}: ${this.message(error)}`) }
  }

  // Whether a package from `to` may take over a plugin installed from `from`: the same repository,
  // or two the market's entry names as its own (it moved); or the user's own files both times, which
  // carry no origin to tell apart.
  private sameOrigin(id: string, from: Installed['origin'], to: PluginInstallSource): boolean {
    if (to.kind === 'local' || from.kind === 'local') return to.kind === from.kind
    const entry = this.index.current().entries.find((candidate) => candidate.id === id)
    const listed = (repository: string) => Boolean(entry && [entry.repository, ...(entry.previousRepositories ?? [])].some((known) => known.toLowerCase() === repository.toLowerCase()))
    if (from.kind === 'bundled') return listed(to.repository)
    return from.repository.toLowerCase() === to.repository.toLowerCase() || (listed(from.repository) && listed(to.repository))
  }

  private checkOwners(manifest: PluginManifest): void {
    for (const source of manifest.contributes.sources) {
      const owner = this.registry.owners[source.id]
      const migratingJira = source.id === 'jira' && owner === 'builtin' && manifest.id === 'antumi.jira'
      if ((owner && owner !== manifest.id && !migratingJira) || this.builtins.some((provider) => provider.id === source.id)) throw new Error(`来源 ${source.id} 已被占用`)
    }
    const old = this.registry.plugins.find((record) => record.manifest.id === manifest.id)
    // A dev plugin's sources change as its author writes them.
    if (old && !old.dev && !isDeepStrictEqual(old.manifest.contributes.sources.map((source) => source.id).sort(), manifest.contributes.sources.map((source) => source.id).sort())) throw new Error('首版不支持更新时增删来源 ID')
  }

  private async validateSettings(candidate: Loaded): Promise<void> {
    for (const provider of candidate.providers) {
      const defaults = Object.fromEntries(provider.settings.flatMap((field) => field.default === undefined ? [] : [[field.key, field.default]]))
      for (const saved of this.config.list().filter((entry) => entry.provider === provider.id)) {
        const values = { ...defaults, ...saved.settings }
        for (const field of provider.settings) if (field.required && !values[field.key]) throw new Error(`新版本需要设置 ${field.label}，请先配置`)
        const normalized = await provider.normalizeSettings(values)
        if (!isDeepStrictEqual(normalized, values)) throw new Error('新版本会改变已有设置，首版只支持兼容更新')
      }
    }
  }

  private async activate(record: Installed, candidate?: Loaded, checked: Loaded | undefined = candidate): Promise<void> {
    const id = record.manifest.id
    const before = this.registry.plugins.find((entry) => entry.manifest.id === id)
    if (before?.manifest.version !== record.manifest.version) record = { ...record, update: undefined }
    if (checked?.handshaken) record = { ...record, handshakeVersion: record.manifest.version }
    const ids = record.manifest.contributes.sources.map((source) => source.id)
    await this.sources.pause(ids)
    try {
      // A dev plugin's settings change as it is written: saved ones are not held to the old shape.
      if (checked && !record.dev) await this.validateSettings(checked)
      const next: Registry = {
        version: 1,
        // An update or a switch keeps the plugin where it was; only a new one goes last.
        plugins: this.registry.plugins.some((entry) => entry.manifest.id === id)
          ? this.registry.plugins.map((entry) => entry.manifest.id === id ? record : entry)
          : [...this.registry.plugins, record],
        owners: withOwners(this.registry.owners, record)
      }
      await this.save(next)
      this.registry = next
      // A new version's settings: what it no longer declares goes.
      await this.settingsStore?.retain(id, record.manifest.contributes.settings ?? []).catch((error: unknown) => console.error(`[plugins] settings of ${id} could not be updated: ${this.message(error)}`))
      this.loaded.get(id)?.process?.stop()
      if (candidate) this.loaded.set(id, candidate)
      else this.loaded.delete(id)
      this.problems.delete(id)
      // Turned on or off, or a new version: what failed before no longer counts against delivery.
      this.lifecycle?.reset(id)
      this.promptContext?.reset(id)
      if (record.enabled) await this.applyContributions(record)
      else await this.withdrawContributions(id, false)
    } finally { this.publish(ids) }
    // A dev plugin's reloads are not versions: it is told once, when first registered.
    if (candidate && record.enabled) {
      try {
        if (!before) this.lifecycle?.installed(id)
        else if (!record.dev && before.manifest.version !== record.manifest.version) this.lifecycle?.updated(id, before.manifest.version)
      } catch (error) { console.error(`[plugins] telling ${id} it was installed or updated failed: ${this.message(error)}`) }
    }
  }

  private publish(ids: readonly string[]): void {
    this.syncWatchers()
    this.sources.replaceProviders([...this.builtins, ...this.registry.plugins.flatMap((record) => this.loaded.get(record.manifest.id)?.providers ?? [])], ids)
    this.changed(this.list())
  }

  private record(id: string): Installed {
    const record = this.registry.plugins.find((entry) => entry.manifest.id === id)
    if (!record) throw new Error('插件未安装')
    return record
  }

  private info(id: string): PluginInfo {
    const info = this.list().find((entry) => entry.id === id)
    if (!info) throw new Error('插件未安装')
    return info
  }

  private message(error: unknown): string { return error instanceof Error ? error.message : String(error) }
}

function originText(origin: Installed['origin']): string {
  return origin.kind === 'local' ? '本地文件' : origin.kind === 'bundled' ? '旧版 Antumi 内置' : ` ${origin.repository} `
}

function withOwners(owners: Registry['owners'], record: Installed): Registry['owners'] {
  const id = record.manifest.id
  // A dev plugin may drop a source it declared before.
  const kept = record.dev ? Object.fromEntries(Object.entries(owners).filter(([, owner]) => owner !== id)) : owners
  return { ...kept, ...Object.fromEntries(record.manifest.contributes.sources.map((source) => [source.id, id])) }
}

function withVerified(current: Installed | undefined, entry: PinnedPluginEntry): NonNullable<Installed['verified']> {
  return [...(current?.verified ?? []).filter((item) => item.version !== entry.version), { version: entry.version, sha256: entry.sha256, scanned: entry.scanned }]
}

async function sameFiles(a: string, b: string): Promise<boolean> {
  const files = async (root: string) => {
    const names = (await readdir(root, { recursive: true })).sort()
    const kinds = await Promise.all(names.map(async (name) => {
      const info = await lstat(path.join(root, name))
      return info.isFile() ? 'file' : info.isDirectory() ? 'dir' : 'other'
    }))
    return names.map((name, index) => `${kinds[index]}:${name.split(path.sep).join('/')}`)
  }
  try {
    const [left, right] = await Promise.all([files(a), files(b)])
    if (!isDeepStrictEqual(left, right) || left.some((entry) => entry.startsWith('other:'))) return false
    for (const entry of left) {
      if (!entry.startsWith('file:')) continue
      const name = entry.slice('file:'.length)
      if (!(await readFile(path.join(a, name))).equals(await readFile(path.join(b, name)))) return false
    }
    return true
  } catch { return false }
}
