import { execFile } from 'node:child_process'
import { readdir, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import {
  WIKI_MAX_PAGES_DEFAULT,
  WIKI_MAX_SOURCES_PER_PAGE,
  buildWikiStartNote,
  deriveDecisionPageId,
  deriveModulePageId,
  isHelper,
  isLocked,
  normalizeWikiRelPath,
  normalizeWikiRepoKey,
  parseWikiSections,
  renderEmptyModuleTemplate,
  resolveTargetWikiPage,
  stripWikiForAgent,
  validateWikiBody,
  wikiTargetCharsFor,
  type ChatItem,
  type Conversation,
  type WikiAccess,
  type WikiAutoMaintain,
  type WikiAutoThresholds,
  type WikiDensity,
  type WikiDraft,
  type WikiGlobalSettings,
  type WikiIndexEntry,
  type WikiIndexResult,
  type WikiJobState,
  type WikiLintIssue,
  type WikiLintReport,
  type WikiModelChoice,
  type WikiPageId,
  type WikiPageMeta,
  type WikiProjectSettings,
  type WikiReadResult,
  type WikiScope,
  type WikiStats,
  type WikiWritePolicy
} from '@antumi/protocol'
import { redact } from '../channel-output'
import { projectGroupPath } from '../git-workspaces'
import { Rejection } from '../rejection'
import { WikiFileTracker, buildHeatCandidates, isTrackableSourceFile, moduleDirOf } from './wiki-file-tracker'
import { WikiMaintainer, type WikiModelRunner } from './wiki-maintainer'
import { ProjectWikiStore } from './wiki-store'

const execFileAsync = promisify(execFile)
const MAX_SKELETON_ENTRIES = 1_500
const MAX_SKELETON_MODULES = WIKI_MAX_PAGES_DEFAULT
const SKELETON_SYNC_COOLDOWN_MS = 10 * 60_000

const SKIP_SCAN_DIRS = new Set([
  'node_modules', '.git', 'dist', 'build', 'out', 'coverage', '.next', '.nuxt',
  '.cache', '__pycache__', 'target', 'vendor', '.idea', '.vscode', 'tmp',
  'assets', 'public', 'static'
])

// Empty skeletons and archived pages carry no content, so they count as absent for agents.
function isPopulatedWikiPage(page: WikiPageMeta): boolean {
  return page.status !== 'empty' && page.status !== 'archived'
}

async function defaultResolveProject(folder: string): Promise<string> {
  const grouped = await projectGroupPath(folder)
  if (grouped) return grouped
  return realpath(folder).catch(() => path.resolve(folder))
}

async function defaultGitHead(projectPath: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('git', ['--no-optional-locks', 'rev-parse', '--short=12', 'HEAD'], {
      cwd: projectPath,
      timeout: 5_000,
      windowsHide: true
    })
    const sha = stdout.trim()
    return sha || null
  } catch {
    return null
  }
}

async function defaultGitChangedFiles(projectPath: string, sinceCommit: string): Promise<string[] | null> {
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['-c', 'core.quotepath=false', '--no-optional-locks', 'diff', '--name-only', `${sinceCommit}..HEAD`],
      {
        cwd: projectPath,
        timeout: 5_000,
        maxBuffer: 512 * 1024,
        windowsHide: true
      }
    )
    return stdout
      .split(/\r?\n/)
      .map((line) => normalizeWikiRelPath(line))
      .filter((item): item is string => item !== null)
  } catch {
    return null
  }
}

// Scans repository source files asynchronously and groups them via moduleDirOf() so skeleton
// pages match runtime tracking granularity across root files, src/, and monorepos.
async function scanDirectoryModules(
  projectPath: string,
  maxModules = MAX_SKELETON_MODULES
): Promise<Array<{ dir: string; files: string[] }>> {
  const root = path.resolve(projectPath)
  const modules = new Map<string, string[]>()
  const visitedDirs = new Set<string>()
  let visitedSources = 0

  const addFile = (relFile: string) => {
    const modDir = moduleDirOf(relFile)
    if (!modules.has(modDir) && modules.size >= maxModules) return
    const list = modules.get(modDir) ?? []
    if (list.length < WIKI_MAX_SOURCES_PER_PAGE && !list.includes(relFile)) list.push(relFile)
    modules.set(modDir, list)
  }

  const scanDir = async (absDir: string, relDir: string, depthLeft: number) => {
    if (visitedSources >= MAX_SKELETON_ENTRIES) return
    const real = await realpath(absDir).catch(() => absDir)
    if (visitedDirs.has(real)) return
    visitedDirs.add(real)

    const entries = await readdir(absDir, { withFileTypes: true }).catch(() => [])
    // Visit regular files first so top-level/src entry files are always collected before deep subdirectories.
    const subDirs: Array<{ abs: string; rel: string }> = []
    for (const entry of entries) {
      if (visitedSources >= MAX_SKELETON_ENTRIES) break
      if (entry.name.startsWith('.') || SKIP_SCAN_DIRS.has(entry.name)) continue
      const nextAbs = path.join(absDir, entry.name)
      const nextRel = relDir ? `${relDir}/${entry.name}` : entry.name
      if (entry.isFile()) {
        if (isTrackableSourceFile(nextRel)) {
          visitedSources++
          addFile(nextRel)
        }
      } else if (entry.isDirectory()) {
        if (depthLeft > 0) subDirs.push({ abs: nextAbs, rel: nextRel })
      } else if (entry.isSymbolicLink() && depthLeft > 0) {
        const info = await stat(nextAbs).catch(() => null)
        if (info?.isFile() && isTrackableSourceFile(nextRel)) {
          visitedSources++
          addFile(nextRel)
        } else if (info?.isDirectory()) {
          subDirs.push({ abs: nextAbs, rel: nextRel })
        }
      }
    }
    for (const sub of subDirs) {
      if (visitedSources >= MAX_SKELETON_ENTRIES) break
      await scanDir(sub.abs, sub.rel, depthLeft - 1)
    }
  }

  // Depth 4 covers root -> packages -> <pkg> -> src -> <feature> -> files.
  await scanDir(root, '', 4)

  return [...modules.entries()]
    .filter(([, files]) => files.length > 0)
    .slice(0, maxModules)
    .map(([dir, files]) => ({ dir, files }))
}

export type ProjectWikiServiceDeps = {
  changed: (repoKey: string | null) => void
  draftsChanged: (repoKey: string) => void
  jobChanged: (state: WikiJobState) => void
  runModel: WikiModelRunner
  isConversationTainted?: (conversationId: string) => boolean
  conversationFor?: (conversationId: string) => Conversation | null
  conversationSummaryFor?: (conversationId: string) => { title: string; text: string; files: string[] } | null
  discussionSummaryFor?: (discussionId: string) => { title: string; text: string } | null
  resolveProject?: (folder: string) => Promise<string>
  gitHead?: (projectPath: string) => Promise<string | null>
  gitChangedFiles?: (projectPath: string, sinceCommit: string) => Promise<string[] | null>
  now?: () => number
}

// Pluggable zero-intrusion Project Wiki facade. Keeps 0 DB / 0 Git / 0 prompt overhead when off.
export class ProjectWikiService {
  private enabled = false
  private readonly tracker: WikiFileTracker
  private readonly maintainer: WikiMaintainer
  private readonly resolveProject: (folder: string) => Promise<string>
  private readonly gitHead: (projectPath: string) => Promise<string | null>
  private readonly gitChangedFiles: (projectPath: string, sinceCommit: string) => Promise<string[] | null>
  private readonly now: () => number
  // Caches `git diff --name-only <base>..HEAD` per (repoKey, head, base) so repeated reads cost 0 spawns.
  private readonly diffCache = new Map<string, string[]>()
  private readonly repoKeyCache = new Map<string, { repoKey: string; canonicalPath: string }>()
  private readonly stageNotes = new Map<string, string | null>()
  private readonly lastProposedAt = new Map<string, number>()
  private readonly lastSkeletonSync = new Map<string, { head: string | null; at: number }>()
  private readonly syncInFlight = new Map<string, Promise<{ addedPages: number; addedFiles: number }>>()
  private readonly repoEpochs = new Map<string, number>()
  private globalEpoch = 0
  private readonly pendingObservations = new Map<string, Set<Promise<void>>>()

  constructor(
    private readonly store: ProjectWikiStore,
    private readonly deps: ProjectWikiServiceDeps
  ) {
    this.resolveProject = deps.resolveProject ?? defaultResolveProject
    this.gitHead = deps.gitHead ?? defaultGitHead
    this.gitChangedFiles = deps.gitChangedFiles ?? defaultGitChangedFiles
    this.now = deps.now ?? Date.now
    this.tracker = new WikiFileTracker(store)
    this.maintainer = new WikiMaintainer({
      store,
      runModel: deps.runModel,
      onJobChanged: deps.jobChanged,
      onChanged: (repoKey) => deps.changed(repoKey),
      onDraftsChanged: (repoKey) => deps.draftsChanged(repoKey),
      gitHead: this.gitHead,
      epochOf: (repoKey) => this.epochFor(repoKey),
      isStillActive: (repoKey, epoch) => this.isRepoStillActive(repoKey, epoch),
      now: this.now
    })
  }

  private epochFor(repoKey: string): number {
    return this.globalEpoch * 1_000_000 + (this.repoEpochs.get(repoKey) ?? 0)
  }

  private bumpRepoEpoch(repoKey: string): void {
    this.repoEpochs.set(repoKey, (this.repoEpochs.get(repoKey) ?? 0) + 1)
  }

  private isRepoStillActive(repoKey: string, epoch: number): boolean {
    if (!this.enabled) return false
    if (this.epochFor(repoKey) !== epoch) return false
    return Boolean(this.store.getProject(repoKey)?.enabled)
  }

  async whenIdle(projectPath: string): Promise<void> {
    const { repoKey } = await this.canonicalRepo(projectPath)
    await this.maintainer.whenIdle(repoKey)
  }

  isEnabled(): boolean {
    return this.enabled
  }

  setEnabled(next: boolean): void {
    this.enabled = next
    if (!next) {
      this.globalEpoch++
      this.tracker.flushNow()
      this.diffCache.clear()
      this.lastSkeletonSync.clear()
    }
  }

  close(): void {
    this.tracker.close()
    this.store.close()
  }

  private requireEnabled(): void {
    if (!this.enabled) throw new Rejection('wiki-disabled', '项目 Wiki 总开关尚未开启')
  }

  async canonicalRepo(projectPath: string): Promise<{ repoKey: string; canonicalPath: string }> {
    const cached = this.repoKeyCache.get(projectPath)
    if (cached) return cached
    const canonicalPath = await this.resolveProject(projectPath)
    const repoKey = normalizeWikiRepoKey(canonicalPath)
    if (this.repoKeyCache.size > 200) {
      const oldest = this.repoKeyCache.keys().next().value
      if (oldest) this.repoKeyCache.delete(oldest)
    }
    const entry = { repoKey, canonicalPath }
    this.repoKeyCache.set(projectPath, entry)
    return entry
  }

  globalSettings(): WikiGlobalSettings {
    return this.store.globalSettings()
  }

  updateGlobalSettings(
    patch: Omit<Partial<WikiGlobalSettings>, 'autoThresholds'> & { autoThresholds?: Partial<WikiAutoThresholds> }
  ): WikiGlobalSettings {
    const next = this.store.updateGlobalSettings(patch)
    this.deps.changed(null)
    return next
  }

  listProjects(): WikiProjectSettings[] {
    if (!this.enabled) return []
    return this.store.listProjects()
  }

  async setProject(input: {
    projectPath: string
    enabled?: boolean
    model?: WikiModelChoice | null
    density?: WikiDensity | null
    writePolicy?: WikiWritePolicy | null
    autoMaintain?: WikiAutoMaintain | null
    clearError?: boolean
  }): Promise<WikiProjectSettings> {
    this.requireEnabled()
    const { repoKey, canonicalPath } = await this.canonicalRepo(input.projectPath)
    const prev = this.store.getProject(repoKey)
    if (input.clearError) {
      this.maintainer.clearError(repoKey)
    }
    if (input.enabled === false) {
      this.bumpRepoEpoch(repoKey)
      this.lastSkeletonSync.delete(repoKey)
    }
    const saved = this.store.upsertProject({
      repoKey,
      projectPath: canonicalPath,
      ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
      ...(input.model !== undefined ? { model: input.model } : {}),
      ...(input.density !== undefined ? { density: input.density } : {}),
      ...(input.writePolicy !== undefined ? { writePolicy: input.writePolicy } : {}),
      ...(input.autoMaintain !== undefined ? { autoMaintain: input.autoMaintain } : {})
    })
    if (saved.enabled && (!prev?.enabled || this.store.listPages(repoKey).length === 0)) {
      await this.initSkeleton(repoKey, canonicalPath, saved.density ?? this.store.globalSettings().defaultDensity)
    }
    this.deps.changed(repoKey)
    return this.store.getProject(repoKey) ?? saved
  }

  // 0-token cold start: scans top-level module layout asynchronously and builds empty index.md skeleton.
  async initSkeleton(repoKey: string, projectPath: string, density: WikiDensity): Promise<void> {
    const existing = this.store.listPages(repoKey)
    if (existing.length > 0) return
    const head = await this.gitHead(projectPath)
    const maxModules = this.store.globalSettings().maxPagesPerProject
    const modules = await scanDirectoryModules(projectPath, maxModules)
    for (const mod of modules) {
      const pageId = deriveModulePageId(mod.dir)
      const body = renderEmptyModuleTemplate(mod.dir, mod.files, density)
      await this.store.savePage({
        repoKey,
        pageId,
        title: mod.dir,
        summary: `${mod.dir} 模块（尚未整理，包含 ${mod.files.length} 个核心文件）`,
        sources: mod.files,
        lastVerifiedCommit: head,
        density,
        status: 'empty',
        body
      })
    }
    await this.store.rebuildIndexFile(repoKey)
    await this.store.appendLog(repoKey, 'init-skeleton', `创建 ${modules.length} 个待整理模块骨架（0 Token）`)
    this.lastSkeletonSync.set(repoKey, { head, at: this.now() })
  }

  // Event-driven 0-token incremental skeleton resync: runs on index/lint when HEAD changed,
  // cooldown elapsed, or force=true. Additive only: never overwrites curated Markdown bodies.
  async syncSkeleton(
    repoKey: string,
    projectPath: string,
    options: { force?: boolean; headCommit?: string | null } = {}
  ): Promise<{ addedPages: number; addedFiles: number }> {
    const head = options.headCommit !== undefined ? options.headCommit : await this.gitHead(projectPath)
    if (!options.force) {
      const prev = this.lastSkeletonSync.get(repoKey)
      if (prev && prev.head === head && this.now() - prev.at < SKELETON_SYNC_COOLDOWN_MS) {
        return { addedPages: 0, addedFiles: 0 }
      }
    }
    const running = this.syncInFlight.get(repoKey)
    if (running) return running
    const task = this.runSyncSkeleton(repoKey, projectPath, head).finally(() => {
      if (this.syncInFlight.get(repoKey) === task) this.syncInFlight.delete(repoKey)
    })
    this.syncInFlight.set(repoKey, task)
    return task
  }

  private async mergeModuleFilesIntoPage(
    repoKey: string,
    existing: WikiPageMeta,
    moduleDir: string,
    newFiles: readonly string[],
    head: string | null
  ): Promise<number> {
    if (existing.status === 'empty') {
      const room = Math.max(0, WIKI_MAX_SOURCES_PER_PAGE - existing.sources.length)
      if (room === 0) return 0
      const additions = newFiles.slice(0, room)
      const mergedSources = [...existing.sources, ...additions]
      const body = renderEmptyModuleTemplate(moduleDir, mergedSources, existing.density)
      await this.store.savePage({
        repoKey,
        pageId: existing.pageId,
        title: existing.title,
        summary: `${existing.title} 模块（尚未整理，包含 ${mergedSources.length} 个核心文件）`,
        sources: mergedSources,
        lastVerifiedCommit: head ?? existing.lastVerifiedCommit,
        density: existing.density,
        status: 'empty',
        body
      })
      return additions.length
    }
    return this.store.mergePageSources(repoKey, existing.pageId, newFiles, true)
  }

  private async runSyncSkeleton(
    repoKey: string,
    projectPath: string,
    head: string | null
  ): Promise<{ addedPages: number; addedFiles: number }> {
    const epoch = this.epochFor(repoKey)
    const project = this.store.getProject(repoKey)
    if (!project?.enabled) return { addedPages: 0, addedFiles: 0 }
    const cfg = this.effectiveConfig(project)
    const modules = await scanDirectoryModules(projectPath, cfg.maxPages)
    if (!this.isRepoStillActive(repoKey, epoch)) return { addedPages: 0, addedFiles: 0 }

    const existingPages = this.store.listPages(repoKey)
    const byId = new Map<WikiPageId, WikiPageMeta>(existingPages.map((p) => [p.pageId, p]))
    const reverse = this.store.reverseIndex(repoKey)
    const root = path.resolve(projectPath)

    // Prune deleted files from unpopulated empty skeleton pages (and remove empty pages whose folder vanished).
    let removedOrUpdatedEmpty = false
    for (const page of existingPages) {
      if (page.status !== 'empty') continue
      const stillExists: string[] = []
      for (const src of page.sources) {
        const info = await stat(path.resolve(root, src)).catch(() => null)
        if (info?.isFile()) stillExists.push(src)
      }
      if (!this.isRepoStillActive(repoKey, epoch)) return { addedPages: 0, addedFiles: 0 }
      if (stillExists.length === 0) {
        await this.store.deletePage(repoKey, page.pageId)
        byId.delete(page.pageId)
        for (const src of page.sources) {
          if (reverse.get(src) === page.pageId) reverse.delete(src)
        }
        removedOrUpdatedEmpty = true
      } else if (stillExists.length < page.sources.length) {
        const body = renderEmptyModuleTemplate(page.title, stillExists, page.density)
        const updated = await this.store.savePage({
          repoKey,
          pageId: page.pageId,
          title: page.title,
          summary: `${page.title} 模块（尚未整理，包含 ${stillExists.length} 个核心文件）`,
          sources: stillExists,
          lastVerifiedCommit: head ?? page.lastVerifiedCommit,
          density: page.density,
          status: 'empty',
          body
        })
        byId.set(page.pageId, updated)
        for (const src of page.sources) {
          if (!stillExists.includes(src) && reverse.get(src) === page.pageId) reverse.delete(src)
        }
        removedOrUpdatedEmpty = true
      }
    }

    let activePageCount = [...byId.values()].filter((p) => p.status !== 'archived').length
    let addedPages = 0
    let addedFiles = 0

    for (const mod of modules) {
      if (!this.isRepoStillActive(repoKey, epoch)) return { addedPages: 0, addedFiles: 0 }
      const pageId = deriveModulePageId(mod.dir)
      const existing = byId.get(pageId)

      if (!existing || existing.status === 'archived') {
        if (activePageCount >= cfg.maxPages) continue
        const resolved = resolveTargetWikiPage(mod.files, reverse, mod.dir)
        if (resolved.action === 'update') {
          const owner = byId.get(resolved.pageId)
          if (owner && owner.status !== 'archived') {
            const unowned = mod.files.filter((rel) => !reverse.has(rel))
            if (unowned.length > 0) {
              const merged = await this.mergeModuleFilesIntoPage(repoKey, owner, mod.dir, unowned, head)
              if (merged > 0) {
                addedFiles += merged
                for (const rel of unowned.slice(0, merged)) reverse.set(rel, owner.pageId)
                const refreshed = this.store.getPage(repoKey, owner.pageId)
                if (refreshed) byId.set(owner.pageId, refreshed)
              }
            }
          }
          continue
        }
        const filesToTrack = mod.files.filter((rel) => !reverse.has(rel)).slice(0, WIKI_MAX_SOURCES_PER_PAGE)
        if (filesToTrack.length === 0) continue
        const body = renderEmptyModuleTemplate(mod.dir, filesToTrack, cfg.density)
        const created = await this.store.savePage({
          repoKey,
          pageId,
          title: mod.dir,
          summary: `${mod.dir} 模块（尚未整理，包含 ${filesToTrack.length} 个核心文件）`,
          sources: filesToTrack,
          lastVerifiedCommit: head,
          density: cfg.density,
          status: 'empty',
          body
        })
        byId.set(pageId, created)
        for (const rel of filesToTrack) reverse.set(rel, pageId)
        activePageCount++
        addedPages++
        addedFiles += filesToTrack.length
        continue
      }

      const existingSet = new Set(existing.sources)
      const newFiles = mod.files.filter((rel) => {
        if (existingSet.has(rel)) return false
        const owner = reverse.get(rel)
        return !owner || owner === existing.pageId
      })
      if (newFiles.length === 0) continue

      const merged = await this.mergeModuleFilesIntoPage(repoKey, existing, mod.dir, newFiles, head)
      if (merged > 0) {
        addedFiles += merged
        for (const rel of newFiles.slice(0, merged)) reverse.set(rel, existing.pageId)
        const refreshed = this.store.getPage(repoKey, existing.pageId)
        if (refreshed) byId.set(existing.pageId, refreshed)
      }
    }

    if (!this.isRepoStillActive(repoKey, epoch)) return { addedPages: 0, addedFiles: 0 }
    this.lastSkeletonSync.set(repoKey, { head, at: this.now() })

    if (addedPages > 0 || addedFiles > 0 || removedOrUpdatedEmpty) {
      await this.store.rebuildIndexFile(repoKey)
      if (addedPages > 0 || addedFiles > 0) {
        await this.store.appendLog(
          repoKey,
          'sync-skeleton',
          `0 Token 增量补扫：新增 ${addedPages} 个待整理模块，补充 ${addedFiles} 个源码文件`
        )
      }
      this.deps.changed(repoKey)
    }
    return { addedPages, addedFiles }
  }

  // Fail-closed multi-agent access matrix:
  // - off / project off / locked channel / helper -> none
  // - sub-delegation / squad member / group chat / read-only -> read
  // - ordinary dev conversation / coordinator -> propose (never direct overwrite)
  async scopeForConversation(conversation: Conversation): Promise<WikiScope> {
    if (!this.enabled) return { access: 'none', repoKey: null, projectPath: null, populatedPages: 0 }
    if (isLocked(conversation) || isHelper(conversation)) {
      return { access: 'none', repoKey: null, projectPath: null, populatedPages: 0 }
    }
    const primary = conversation.projectGroupPath ?? conversation.projectPaths[0]
    if (!primary) return { access: 'none', repoKey: null, projectPath: null, populatedPages: 0 }
    const { repoKey, canonicalPath } = await this.canonicalRepo(primary)
    const project = this.store.getProject(repoKey)
    if (!project?.enabled) {
      return { access: 'none', repoKey, projectPath: canonicalPath, populatedPages: 0 }
    }
    const populatedPages = this.store.listPages(repoKey).filter(isPopulatedWikiPage).length
    const readOnlySession = Boolean(
      conversation.discussionId ||
      conversation.agentCallId ||
      conversation.squadRunId ||
      conversation.parentConversationId ||
      conversation.workspaceReadOnly ||
      conversation.planOnly ||
      conversation.chatOptions?.permissionMode === 'plan' ||
      conversation.chatOptions?.permissionMode === 'readOnly' ||
      conversation.profile?.capability === 'readOnly'
    )
    const access: WikiAccess = readOnlySession ? 'read' : 'propose'
    return { access, repoKey, projectPath: canonicalPath, populatedPages }
  }

  // Short progressive-disclosure hint plus the list of pages already written, so an agent can call
  // wiki_read directly instead of reading source files blind.
  // On cold-start (0 populated pages), skip read-only sessions (0 tokens) while still telling
  // propose-capable sessions they may call wiki_propose once meaningful edits are verified.
  async startNoteFor(conversation: Conversation): Promise<string | null> {
    if (!this.enabled) return null
    const scope = await this.scopeForConversation(conversation)
    if (scope.access === 'none') return null
    if (scope.populatedPages === 0 && scope.access !== 'propose') return null
    const pages = scope.repoKey ? this.store.listPages(scope.repoKey).filter(isPopulatedWikiPage) : []
    const sorted = [...pages].sort((a, b) => (a.pageId < b.pageId ? -1 : a.pageId > b.pageId ? 1 : 0))
    return buildWikiStartNote(
      scope.access === 'propose',
      scope.populatedPages > 0,
      sorted.map((page) => ({ pageId: page.pageId, title: page.title }))
    )
  }

  async prepareStartNote(conversation: Conversation, stageId: string): Promise<string | null> {
    const key = `${conversation.id}\0${stageId}`
    const note = await this.startNoteFor(conversation)
    this.stageNotes.set(key, note)
    return note
  }

  givenStartNote(conversationId: string, stageId?: string | null): string | null {
    if (!this.enabled || !stageId) return null
    return this.stageNotes.get(`${conversationId}\0${stageId}`) ?? null
  }

  observeToolItem(conversation: Conversation, item: Extract<ChatItem, { kind: 'tool' }>): void {
    if (!this.enabled) return
    const primary = conversation.projectGroupPath ?? conversation.projectPaths[0]
    if (!primary) return
    // Only bind the primary repo's own roots (workspace / primary project / canonical main repo) so
    // edits in secondary projects attached to a multi-project conversation never pollute this repo.
    const primaryRoots = (canonicalPath: string): string[] => {
      const set = new Set<string>()
      if (conversation.workspacePath) set.add(conversation.workspacePath)
      if (conversation.projectPaths[0]) set.add(conversation.projectPaths[0])
      set.add(canonicalPath)
      return [...set]
    }
    const cached = this.repoKeyCache.get(primary)
    if (!cached) {
      const pending = this.canonicalRepo(primary).then((resolved) => {
        if (!this.enabled) return
        if (!this.store.getProject(resolved.repoKey)?.enabled) return
        this.tracker.observeToolItem({
          repoKey: resolved.repoKey,
          conversationId: conversation.id,
          roots: primaryRoots(resolved.canonicalPath),
          item
        })
      }).catch(() => {})
      let set = this.pendingObservations.get(conversation.id)
      if (!set) {
        set = new Set<Promise<void>>()
        this.pendingObservations.set(conversation.id, set)
      }
      set.add(pending)
      void pending.finally(() => {
        set?.delete(pending)
        if (set?.size === 0) this.pendingObservations.delete(conversation.id)
      })
      return
    }
    if (!this.store.getProject(cached.repoKey)?.enabled) return
    this.tracker.observeToolItem({
      repoKey: cached.repoKey,
      conversationId: conversation.id,
      roots: primaryRoots(cached.canonicalPath),
      item
    })
  }

  dropConversation(conversationId: string): void {
    this.tracker.dropConversation(conversationId)
    this.lastProposedAt.delete(conversationId)
    this.pendingObservations.delete(conversationId)
    const prefix = `${conversationId}\0`
    for (const key of this.stageNotes.keys()) {
      if (key.startsWith(prefix)) this.stageNotes.delete(key)
    }
  }

  private async resolveTargetRepo(params: { projectPath?: string; conversationId?: string }): Promise<{ repoKey: string; projectPath: string; project: WikiProjectSettings }> {
    this.requireEnabled()
    let rawPath = params.projectPath
    if (!rawPath && params.conversationId) {
      const conversation = this.deps.conversationFor?.(params.conversationId)
      if (!conversation) throw new Rejection('conversation-not-found', '找不到对应的会话')
      const scope = await this.scopeForConversation(conversation)
      if (scope.access === 'none' || !scope.projectPath) throw new Rejection('wiki-disabled', '当前会话未启用项目 Wiki')
      rawPath = scope.projectPath
    }
    if (!rawPath) throw new Rejection('invalid-params', '需要指定项目路径或会话 ID')
    const { repoKey, canonicalPath } = await this.canonicalRepo(rawPath)
    const project = this.store.getProject(repoKey)
    if (!project || !project.enabled) throw new Rejection('wiki-project-disabled', '该项目尚未开启 Wiki')
    return { repoKey, projectPath: canonicalPath, project }
  }

  private async changedSourcesSince(repoKey: string, projectPath: string, headCommit: string | null, baseCommit: string | null, sources: readonly string[]): Promise<string[]> {
    if (!headCommit || !baseCommit || headCommit === baseCommit || sources.length === 0) return []
    const cacheKey = `${repoKey}\0${headCommit}\0${baseCommit}`
    let changed = this.diffCache.get(cacheKey)
    if (changed === undefined) {
      const fresh = await this.gitChangedFiles(projectPath, baseCommit)
      // Never cache null (transient git error like index.lock) so subsequent reads recover automatically.
      if (fresh === null) return []
      changed = fresh
      if (this.diffCache.size > 200) {
        const oldest = this.diffCache.keys().next().value
        if (oldest) this.diffCache.delete(oldest)
      }
      this.diffCache.set(cacheKey, changed)
    }
    if (changed.length === 0) return []
    const changedSet = new Set(changed)
    return sources.filter((src) => changedSet.has(src))
  }

  private async hydrateEntries(
    repoKey: string,
    projectPath: string,
    pages: readonly WikiPageMeta[],
    knownHeadCommit?: string | null
  ): Promise<{ headCommit: string | null; entries: WikiIndexEntry[] }> {
    const headCommit = knownHeadCommit !== undefined ? knownHeadCommit : await this.gitHead(projectPath)
    const root = path.resolve(projectPath)
    const entries: WikiIndexEntry[] = []
    for (const page of pages) {
      if (page.status === 'empty' || page.status === 'archived') {
        entries.push({ ...page, changedSources: [], unverifiedSources: [] })
        continue
      }
      const changedSources = await this.changedSourcesSince(repoKey, projectPath, headCommit, page.lastVerifiedCommit, page.sources)
      const recordedUnverified = this.store.unverifiedSources(repoKey, page.pageId)
      let unverifiedSources: string[] = []
      if (recordedUnverified.length > 0) {
        for (const rel of recordedUnverified) {
          const info = await stat(path.resolve(root, rel)).catch(() => null)
          if (info?.isFile()) unverifiedSources.push(rel)
        }
        if (unverifiedSources.length !== recordedUnverified.length) {
          this.store.setUnverifiedSources(repoKey, page.pageId, unverifiedSources)
        }
      }
      // Freshness is derived purely from real git diffs + still-existing unverified newly added files,
      // so switching back to the verified branch or deleting a temporary file recovers 'fresh' immediately.
      const status = changedSources.length > 0 || unverifiedSources.length > 0 ? 'stale' : 'fresh'
      if (status !== page.status) this.store.updatePageStatus(repoKey, page.pageId, status)
      entries.push({ ...page, status, changedSources, unverifiedSources })
    }
    return { headCommit, entries }
  }

  async index(params: { projectPath?: string; conversationId?: string }): Promise<WikiIndexResult> {
    const { repoKey, projectPath } = await this.resolveTargetRepo(params)
    // Only agents pass a conversationId; the panel reads the catalog by projectPath and must not count.
    if (params.conversationId) {
      this.store.recordIndexRead(repoKey)
      // Tell the panel, or it keeps showing the count it loaded earlier.
      this.deps.changed(repoKey)
    }
    const head = await this.gitHead(projectPath)
    await this.syncSkeleton(repoKey, projectPath, { headCommit: head })
    const pages = this.store.listPages(repoKey)
    const { headCommit, entries } = await this.hydrateEntries(repoKey, projectPath, pages, head)
    return {
      repoKey,
      projectPath,
      storageDir: this.store.repoDir(repoKey),
      headCommit,
      entries,
      ...this.store.indexReadStats(repoKey)
    }
  }

  async readPage(params: {
    projectPath?: string
    conversationId?: string
    pageId: WikiPageId
    includeIllustration?: boolean
    recordRead?: boolean
  }): Promise<WikiReadResult> {
    const { repoKey, projectPath } = await this.resolveTargetRepo(params)
    const page = this.store.getPage(repoKey, params.pageId)
    if (!page) throw new Rejection('wiki-page-not-found', `找不到 Wiki 页面：${params.pageId}`)
    const body = await this.store.readPageBody(repoKey, params.pageId)
    if (body === null) throw new Rejection('wiki-page-not-found', `Wiki 文件已丢失：${params.pageId}`)
    const { entries } = await this.hydrateEntries(repoKey, projectPath, [page])
    const hydrated: WikiIndexEntry = entries[0] ?? { ...page, changedSources: [], unverifiedSources: [] }

    // If every linked source file was deleted from disk, archive cleanly and refuse returning stale text to agents.
    if (hydrated.sources.length > 0 && hydrated.status !== 'empty' && hydrated.status !== 'archived') {
      const root = path.resolve(projectPath)
      let anyExists = false
      for (const src of hydrated.sources) {
        const info = await stat(path.resolve(root, src)).catch(() => null)
        if (info?.isFile()) { anyExists = true; break }
      }
      if (!anyExists) {
        await this.store.archivePage(repoKey, params.pageId)
        hydrated.status = 'archived'
        this.deps.changed(repoKey)
        if (params.recordRead) {
          throw new Rejection('wiki-page-archived', `页面 ${params.pageId} 关联的源码文件已全部删除，文档已作废，请直接阅读当前源码`)
        }
      }
    }

    const staleWarning = hydrated.changedSources.length > 0
      ? `注意：该页关联的 ${hydrated.changedSources.length} 个源码文件自上次核对后已有新提交（${hydrated.changedSources.slice(0, 6).join('、')}）。以下内容仅作参考，动手改代码前必须先读真实源码验证。`
      : hydrated.unverifiedSources.length > 0
      ? `注意：该页关联目录已纳入 ${hydrated.unverifiedSources.length} 个新增源码文件（${hydrated.unverifiedSources.slice(0, 6).join('、')}），文档尚未按最新代码重新整理。以下内容仅作参考，动手改代码前必须先读真实源码验证。`
      : null
    const agentMarkdown = stripWikiForAgent(body, hydrated.density, params.includeIllustration === true)
    if (params.recordRead) {
      this.store.recordPageRead(repoKey, params.pageId, params.conversationId ?? null, staleWarning !== null)
    }
    return {
      page: hydrated,
      markdown: body,
      agentMarkdown,
      staleWarning
    }
  }

  async savePageManual(params: {
    projectPath: string
    pageId: WikiPageId
    title: string
    summary: string
    sources: readonly string[]
    density?: WikiDensity
    markdown: string
  }): Promise<WikiReadResult> {
    const { repoKey, projectPath, project } = await this.resolveTargetRepo({ projectPath: params.projectPath })
    const density = params.density ?? project.density ?? this.store.globalSettings().defaultDensity
    if (redact(params.markdown).redacted) {
      throw new Rejection('wiki-secret-detected', '文档内容包含疑似密钥或令牌，禁止保存')
    }
    const validation = validateWikiBody({
      body: params.markdown,
      density,
      sources: params.sources,
      requireTemplate: false
    })
    if (!validation.ok) throw new Rejection('wiki-validation-failed', validation.errors.join('；'))
    const head = await this.gitHead(projectPath)
    await this.store.savePage({
      repoKey,
      pageId: params.pageId,
      title: params.title,
      summary: params.summary,
      sources: params.sources,
      lastVerifiedCommit: head,
      density,
      status: 'fresh',
      body: params.markdown,
      logAction: 'manual-edit'
    })
    this.deps.changed(repoKey)
    return this.readPage({ projectPath, pageId: params.pageId, includeIllustration: true, recordRead: false })
  }

  private effectiveConfig(project: WikiProjectSettings): {
    modelChoice: WikiModelChoice
    density: WikiDensity
    writePolicy: WikiWritePolicy
    autoMaintain: WikiAutoMaintain
    autoThresholds: WikiAutoThresholds
    maxPages: number
  } {
    const global = this.store.globalSettings()
    return {
      modelChoice: project.model ?? global.defaultModel,
      density: project.density ?? global.defaultDensity,
      writePolicy: project.writePolicy ?? global.defaultWritePolicy,
      autoMaintain: project.autoMaintain ?? global.defaultAutoMaintain,
      autoThresholds: global.autoThresholds,
      maxPages: global.maxPagesPerProject
    }
  }

  async proposeFromConversation(params: {
    conversationId: string
    targetPageId?: WikiPageId
    relatedFiles: readonly string[]
    summaryOfChanges: string
    notes?: string
  }): Promise<{ queued: true; targetPageId: WikiPageId; draftId: string | null }> {
    this.requireEnabled()
    const conversation = this.deps.conversationFor?.(params.conversationId)
    if (!conversation) throw new Rejection('conversation-not-found', '找不到对应的会话')
    const scope = await this.scopeForConversation(conversation)
    if (scope.access !== 'propose' || !scope.repoKey || !scope.projectPath) {
      throw new Rejection('wiki-write-forbidden', '当前会话仅允许只读查阅 Wiki，不允许提交更新')
    }
    const project = this.store.getProject(scope.repoKey)
    if (!project?.enabled) throw new Rejection('wiki-project-disabled', '该项目尚未开启 Wiki')
    const cfg = this.effectiveConfig(project)
    const tainted = this.deps.isConversationTainted?.(params.conversationId) ?? false
    const reverse = this.store.reverseIndex(scope.repoKey)
    const root = path.resolve(scope.projectPath)
    const normalizedFiles = [...new Set(params.relatedFiles.map((raw) => {
      const direct = normalizeWikiRelPath(raw)
      if (direct) return direct
      if (!path.isAbsolute(raw)) return null
      return normalizeWikiRelPath(path.relative(root, path.resolve(raw)))
    }).filter((item): item is string => item !== null))]
    const resolved = resolveTargetWikiPage(normalizedFiles, reverse)
    const targetPageId = params.targetPageId ?? (resolved.action === 'update' ? resolved.pageId : resolved.suggestedPageId)

    this.lastProposedAt.set(params.conversationId, this.now())
    // Enqueue asynchronously so MCP wiki_propose returns immediately instead of blocking the agent
    // turn for up to 120s and tripping client MCP tool timeouts.
    void this.maintainer.enqueue({
      repoKey: scope.repoKey,
      projectPath: scope.projectPath,
      targetPageId,
      files: normalizedFiles.length > 0 ? normalizedFiles : params.relatedFiles,
      origin: 'conversation',
      sourceConversationId: params.conversationId,
      tainted,
      contextNote: [params.summaryOfChanges, params.notes ?? ''].filter(Boolean).join('\n\n'),
      density: cfg.density,
      // Agent-initiated proposals always wait for review when tainted or draft mode.
      writePolicy: tainted ? 'draft' : cfg.writePolicy,
      modelChoice: cfg.modelChoice,
      maxPages: cfg.maxPages
    }).catch((error) => {
      console.warn('[antumi-core] wiki_propose background maintenance failed', {
        repoKey: scope.repoKey,
        targetPageId,
        error: error instanceof Error ? error.message : String(error)
      })
    })
    return { queued: true, targetPageId, draftId: null }
  }

  // Triggered asynchronously on settled turns (`state === 'completed'`). Respects per-project/global
  // autoMaintain mode, skips read-only/subagent sessions, deduplicates against manual wiki_propose
  // and existing pending drafts, and caps work to at most 2 edited modules (or 1 read-hot module).
  async onTurnDone(conversation: Conversation): Promise<{ triggered: number }> {
    if (!this.enabled) return { triggered: 0 }
    const pendingObs = this.pendingObservations.get(conversation.id)
    if (pendingObs && pendingObs.size > 0) {
      await Promise.all([...pendingObs])
    }
    this.tracker.flushNow()
    const activity = this.tracker.takeTurnActivity(conversation.id)
    if (!activity) return { triggered: 0 }

    const proposedAt = this.lastProposedAt.get(conversation.id)
    if (proposedAt !== undefined && this.now() - proposedAt < 120_000) {
      return { triggered: 0 }
    }

    const scope = await this.scopeForConversation(conversation)
    if (scope.access !== 'propose' || !scope.repoKey || !scope.projectPath) return { triggered: 0 }
    if (scope.repoKey !== activity.repoKey) return { triggered: 0 }

    const project = this.store.getProject(scope.repoKey)
    if (!project?.enabled) return { triggered: 0 }
    const cfg = this.effectiveConfig(project)
    if (cfg.autoMaintain === 'off') return { triggered: 0 }

    const targets: Array<{ moduleDir: string; files: string[]; origin: 'conversation' | 'heat' }> = []
    if (activity.edited.length > 0) {
      const grouped = new Map<string, string[]>()
      for (const rel of activity.edited) {
        const dir = moduleDirOf(rel)
        const list = grouped.get(dir) ?? []
        list.push(rel)
        grouped.set(dir, list)
      }
      const ranked = [...grouped.entries()]
        .filter(([, files]) => files.length >= cfg.autoThresholds.minEditedFiles)
        .sort((a, b) => b[1].length - a[1].length)
        .slice(0, 2)
      for (const [moduleDir, files] of ranked) {
        targets.push({ moduleDir, files, origin: 'conversation' })
      }
    }
    if (targets.length === 0 && cfg.autoMaintain === 'on-activity' && activity.read.length > 0) {
      const grouped = new Map<string, string[]>()
      for (const rel of activity.read) {
        const dir = moduleDirOf(rel)
        const list = grouped.get(dir) ?? []
        list.push(rel)
        grouped.set(dir, list)
      }
      const pages = this.store.listPages(scope.repoKey)
      const populated = new Set<WikiPageId>(pages.filter((p) => p.status !== 'empty' && p.status !== 'archived').map((p) => p.pageId))
      const reverse = this.store.reverseIndex(scope.repoKey)
      const heatDirs = new Set(
        buildHeatCandidates(this.store.listFileHits(scope.repoKey), reverse, populated, {
          minReadSessions: cfg.autoThresholds.minReadSessions,
          minHeatScore: cfg.autoThresholds.minHeatScore
        }).map((c) => c.moduleDir)
      )
      const ranked = [...grouped.entries()]
        .filter(([moduleDir, files]) => {
          const resolved = resolveTargetWikiPage(files, reverse, moduleDir)
          const pageId = resolved.action === 'update' ? resolved.pageId : resolved.suggestedPageId
          if (populated.has(pageId)) return false
          return files.length >= cfg.autoThresholds.minReadFilesPerTurn || heatDirs.has(moduleDir)
        })
        .sort((a, b) => b[1].length - a[1].length)
        .slice(0, 1)
      for (const [moduleDir, files] of ranked) {
        targets.push({ moduleDir, files, origin: 'heat' })
      }
    }

    if (targets.length === 0) return { triggered: 0 }

    const reverse = this.store.reverseIndex(scope.repoKey)
    const pendingPages = new Set(this.store.listDrafts(scope.repoKey, 'pending').map((d) => d.targetPageId))
    const tainted = this.deps.isConversationTainted?.(conversation.id) ?? false
    const summary = this.deps.conversationSummaryFor?.(conversation.id)
    const contextNote = summary
      ? `来自会话「${summary.title}」的自动整理：\n${summary.text.slice(0, 2_400)}`
      : `来自会话「${conversation.title}」的改动自动整理。`

    let triggered = 0
    for (const target of targets) {
      const resolved = resolveTargetWikiPage(target.files, reverse, target.moduleDir)
      const targetPageId = resolved.action === 'update' ? resolved.pageId : resolved.suggestedPageId
      const existing = this.store.getPage(scope.repoKey, targetPageId)
      const willDraft = tainted || cfg.writePolicy === 'draft' || !existing || existing.status === 'empty'
      if (willDraft && pendingPages.has(targetPageId)) continue
      try {
        const out = await this.maintainer.enqueue({
          repoKey: scope.repoKey,
          projectPath: scope.projectPath,
          targetPageId,
          files: target.files,
          origin: target.origin,
          sourceConversationId: conversation.id,
          tainted,
          titleHint: existing?.title ?? target.moduleDir,
          contextNote,
          density: cfg.density,
          writePolicy: tainted ? 'draft' : cfg.writePolicy,
          modelChoice: cfg.modelChoice,
          maxPages: cfg.maxPages,
          skipIfPendingDraft: true
        })
        if (out.draft || out.autoCommitted) {
          if (willDraft) pendingPages.add(targetPageId)
          triggered++
        }
      } catch (error) {
        console.warn('[antumi-core] wiki auto-maintain enqueue failed', {
          repoKey: scope.repoKey,
          targetPageId,
          error: error instanceof Error ? error.message : String(error)
        })
      }
    }
    return { triggered }
  }

  async refresh(params: {
    projectPath: string
    pageId?: WikiPageId
    draftId?: string
    condense?: boolean
    currentMarkdown?: string
    moduleDir?: string
    files?: readonly string[]
  }): Promise<{ draftIds: string[]; updatedPageIds: WikiPageId[] }> {
    const { repoKey, projectPath, project } = await this.resolveTargetRepo({ projectPath: params.projectPath })
    const cfg = this.effectiveConfig(project)
    const draftIds: string[] = []
    const updatedPageIds: WikiPageId[] = []

    if (params.draftId) {
      const draft = this.store.getDraft(params.draftId)
      if (!draft || draft.repoKey !== repoKey) throw new Rejection('wiki-draft-not-found', '找不到该 Wiki 草稿')
      if (draft.status !== 'pending') throw new Rejection('wiki-draft-settled', '该草稿已处理')
      const out = await this.maintainer.enqueue({
        repoKey,
        projectPath,
        targetPageId: draft.targetPageId,
        files: draft.sources,
        origin: 'manual',
        sourceConversationId: draft.sourceConversationId,
        tainted: draft.tainted,
        titleHint: draft.title,
        density: draft.density,
        writePolicy: 'draft',
        modelChoice: cfg.modelChoice,
        maxPages: cfg.maxPages,
        condense: params.condense ?? true,
        replaceDraftId: draft.id,
        overrideBody: params.currentMarkdown ?? draft.proposedMarkdown
      })
      if (out.draft) draftIds.push(out.draft.id)
      return { draftIds, updatedPageIds }
    }

    if (params.pageId) {
      const existing = this.store.getPage(repoKey, params.pageId)
      const files = params.files?.length ? params.files : (existing?.sources ?? [])
      const out = await this.maintainer.enqueue({
        repoKey,
        projectPath,
        targetPageId: params.pageId,
        files,
        origin: 'manual',
        sourceConversationId: null,
        tainted: false,
        titleHint: existing?.title,
        // Condensing a published page preserves its own density and always routes through draft review.
        density: params.condense ? (existing?.density ?? cfg.density) : cfg.density,
        writePolicy: params.condense ? 'draft' : cfg.writePolicy,
        modelChoice: cfg.modelChoice,
        maxPages: cfg.maxPages,
        condense: params.condense,
        overrideBody: params.currentMarkdown
      })
      if (out.draft) draftIds.push(out.draft.id)
      if (out.autoCommitted) updatedPageIds.push(out.targetPageId)
      return { draftIds, updatedPageIds }
    }

    if (params.moduleDir || (params.files && params.files.length > 0)) {
      const targetFiles = params.files ?? []
      const reverse = this.store.reverseIndex(repoKey)
      const resolved = resolveTargetWikiPage(targetFiles, reverse, params.moduleDir ?? 'root')
      const out = await this.maintainer.enqueue({
        repoKey,
        projectPath,
        targetPageId: resolved.action === 'update' ? resolved.pageId : resolved.suggestedPageId,
        files: targetFiles,
        origin: 'heat',
        sourceConversationId: null,
        tainted: false,
        titleHint: params.moduleDir,
        density: cfg.density,
        writePolicy: cfg.writePolicy,
        modelChoice: cfg.modelChoice,
        maxPages: cfg.maxPages
      })
      if (out.draft) draftIds.push(out.draft.id)
      if (out.autoCommitted) updatedPageIds.push(out.targetPageId)
      return { draftIds, updatedPageIds }
    }

    // Refresh all stale pages in this project (capped at 5 per run to bound cost).
    const head = await this.gitHead(projectPath)
    await this.syncSkeleton(repoKey, projectPath, { headCommit: head })
    const { entries } = await this.hydrateEntries(repoKey, projectPath, this.store.listPages(repoKey), head)
    const stale = entries.filter((entry) => entry.status === 'stale').slice(0, 5)
    for (const entry of stale) {
      const out = await this.maintainer.enqueue({
        repoKey,
        projectPath,
        targetPageId: entry.pageId,
        files: entry.sources,
        origin: 'git-diff',
        sourceConversationId: null,
        tainted: false,
        titleHint: entry.title,
        density: cfg.density,
        writePolicy: cfg.writePolicy,
        modelChoice: cfg.modelChoice,
        maxPages: cfg.maxPages
      })
      if (out.draft) draftIds.push(out.draft.id)
      if (out.autoCommitted) updatedPageIds.push(out.targetPageId)
    }
    return { draftIds, updatedPageIds }
  }

  async captureConversation(params: {
    projectPath: string
    conversationId?: string
    discussionId?: string
    title?: string
  }): Promise<{ draftId: string | null; targetPageId: WikiPageId }> {
    const { repoKey, projectPath, project } = await this.resolveTargetRepo({ projectPath: params.projectPath })
    const cfg = this.effectiveConfig(project)
    if (params.discussionId) {
      const disc = this.deps.discussionSummaryFor?.(params.discussionId)
      if (!disc) throw new Rejection('discussion-not-found', '找不到对应的群聊结论')
      const targetPageId = deriveDecisionPageId(params.title ?? disc.title, `discussion-${params.discussionId.slice(0, 8)}`)
      const out = await this.maintainer.enqueue({
        repoKey,
        projectPath,
        targetPageId,
        files: [],
        origin: 'discussion',
        sourceConversationId: null,
        tainted: false,
        titleHint: params.title ?? disc.title,
        contextNote: disc.text,
        density: cfg.density,
        writePolicy: 'draft',
        modelChoice: cfg.modelChoice,
        maxPages: cfg.maxPages
      })
      return { draftId: out.draft?.id ?? null, targetPageId: out.targetPageId }
    }
    if (params.conversationId) {
      const summary = this.deps.conversationSummaryFor?.(params.conversationId)
      if (!summary) throw new Rejection('conversation-not-found', '找不到对应的会话记录')
      const tainted = this.deps.isConversationTainted?.(params.conversationId) ?? false
      const root = path.resolve(projectPath)
      const repoFiles: string[] = []
      for (const raw of summary.files) {
        const rel = normalizeWikiRelPath(raw) ?? (path.isAbsolute(raw) ? normalizeWikiRelPath(path.relative(root, path.resolve(raw))) : null)
        if (!rel) continue
        const info = await stat(path.resolve(root, rel)).catch(() => null)
        if (info?.isFile() && !repoFiles.includes(rel)) repoFiles.push(rel)
      }
      // Pure discussion conversations without edited files capture as an ADR decision page.
      const fallbackDecisionId = repoFiles.length === 0
        ? deriveDecisionPageId(params.title ?? summary.title, `conversation-${params.conversationId.slice(0, 8)}`)
        : undefined
      const out = await this.maintainer.enqueue({
        repoKey,
        projectPath,
        ...(fallbackDecisionId ? { targetPageId: fallbackDecisionId } : {}),
        files: repoFiles,
        origin: 'conversation',
        sourceConversationId: params.conversationId,
        tainted,
        titleHint: params.title ?? summary.title,
        contextNote: summary.text,
        density: cfg.density,
        writePolicy: 'draft',
        modelChoice: cfg.modelChoice,
        maxPages: cfg.maxPages
      })
      return { draftId: out.draft?.id ?? null, targetPageId: out.targetPageId }
    }
    throw new Rejection('invalid-params', '请指定 conversationId 或 discussionId')
  }

  async listDrafts(params: { projectPath?: string; status?: 'pending' | 'accepted' | 'rejected' }): Promise<WikiDraft[]> {
    if (!this.enabled) return []
    const repoKey = params.projectPath ? (await this.canonicalRepo(params.projectPath)).repoKey : undefined
    return this.store.listDrafts(repoKey, params.status)
  }

  async acceptDraft(params: {
    draftId: string
    editedMarkdown?: string
    editedTitle?: string
    editedSummary?: string
  }): Promise<WikiReadResult> {
    this.requireEnabled()
    const draft = this.store.getDraft(params.draftId)
    if (!draft) throw new Rejection('wiki-draft-not-found', '找不到该 Wiki 草稿')
    if (draft.status !== 'pending') throw new Rejection('wiki-draft-settled', '该草稿已处理')
    const markdown = params.editedMarkdown ?? draft.proposedMarkdown
    if (!markdown.trim()) {
      throw new Rejection('wiki-validation-failed', '草稿正文不能为空')
    }
    if (redact(markdown).redacted) {
      throw new Rejection('wiki-secret-detected', '草稿包含疑似密钥或令牌，禁止入库')
    }
    const title = params.editedTitle ?? draft.title
    const summary = params.editedSummary ?? draft.summary
    const head = await this.gitHead(draft.projectPath)
    const userEditedBody = params.editedMarkdown !== undefined && params.editedMarkdown.trim() !== draft.proposedMarkdown.trim()

    // Merge newly synced sources from the existing page so accepting an older draft never drops them.
    const existing = this.store.getPage(draft.repoKey, draft.targetPageId)
    const root = path.resolve(draft.projectPath)
    const mergedSources: string[] = [...draft.sources]
    const extraSynced: string[] = []
    if (existing) {
      for (const src of existing.sources) {
        if (mergedSources.includes(src) || mergedSources.length >= WIKI_MAX_SOURCES_PER_PAGE) continue
        const info = await stat(path.resolve(root, src)).catch(() => null)
        if (info?.isFile()) {
          mergedSources.push(src)
          if (!userEditedBody) extraSynced.push(src)
        }
      }
    }

    // Keep draft.baseCommit when accepting an unedited draft so newer commits after draft creation
    // still surface truthfully as stale rather than being stamped fresh against a newer HEAD.
    const verifiedCommit = userEditedBody ? (head ?? draft.baseCommit) : (draft.baseCommit ?? head)
    await this.store.savePage({
      repoKey: draft.repoKey,
      pageId: draft.targetPageId,
      title,
      summary,
      sources: mergedSources,
      lastVerifiedCommit: verifiedCommit,
      density: draft.density,
      status: extraSynced.length > 0 ? 'stale' : 'fresh',
      body: markdown,
      logAction: `accept-draft(${draft.origin})`
    })
    if (extraSynced.length > 0) {
      this.store.setUnverifiedSources(draft.repoKey, draft.targetPageId, extraSynced)
    }
    this.store.setDraftStatus(draft.id, 'accepted')
    this.deps.draftsChanged(draft.repoKey)
    this.deps.changed(draft.repoKey)
    return this.readPage({ projectPath: draft.projectPath, pageId: draft.targetPageId, includeIllustration: true, recordRead: false })
  }

  rejectDraft(draftId: string): void {
    this.requireEnabled()
    const draft = this.store.getDraft(draftId)
    if (!draft) return
    if (this.store.setDraftStatus(draftId, 'rejected')) {
      this.deps.draftsChanged(draft.repoKey)
    }
  }

  async lint(projectPath: string): Promise<WikiLintReport> {
    const { repoKey, projectPath: canonical } = await this.resolveTargetRepo({ projectPath })
    const head = await this.gitHead(canonical)
    const synced = await this.syncSkeleton(repoKey, canonical, { force: true, headCommit: head })
    const pages = this.store.listPages(repoKey)
    const { entries } = await this.hydrateEntries(repoKey, canonical, pages, head)
    const issues: WikiLintIssue[] = []
    const root = path.resolve(canonical)
    for (const entry of entries) {
      if (entry.status === 'empty') continue
      if (entry.status === 'stale') {
        issues.push({
          pageId: entry.pageId,
          kind: 'stale',
          detail: entry.changedSources.length > 0
            ? `关联源码有新提交：${entry.changedSources.slice(0, 5).join('、')}`
            : entry.unverifiedSources.length > 0
            ? `关联目录新增源码文件（${entry.unverifiedSources.slice(0, 5).join('、')}），建议刷新本页以纳入最新内容`
            : '关联目录有新增源码文件，建议刷新本页以纳入最新内容'
        })
      }
      if (entry.sources.length > 0) {
        const missing: string[] = []
        for (const src of entry.sources) {
          const info = await stat(path.resolve(root, src)).catch(() => null)
          if (!info?.isFile()) missing.push(src)
        }
        if (missing.length === entry.sources.length) {
          issues.push({ pageId: entry.pageId, kind: 'all-sources-missing', detail: '关联源码文件已全部不存在，建议归档或删除' })
        } else if (missing.length > 0) {
          issues.push({ pageId: entry.pageId, kind: 'missing-source', detail: `以下关联源码已不存在：${missing.join('、')}` })
        }
      }
      const limit = wikiTargetCharsFor(entry.density)
      if (entry.charCount > limit) {
        issues.push({ pageId: entry.pageId, kind: 'over-limit', detail: `篇幅偏长：当前 ${entry.charCount} 字，超过 ${entry.density} 档建议篇幅 ${limit} 字（可使用 AI 精简优化）` })
      }
      const body = await this.store.readPageBody(repoKey, entry.pageId)
      if (body !== null) {
        const keys = new Set(parseWikiSections(body).sections.map((each) => each.key))
        for (const req of ['1', '2', '3', '4']) {
          if (!keys.has(req)) issues.push({ pageId: entry.pageId, kind: 'missing-section', detail: `缺少必填章节 ## ${req}.` })
        }
      }
    }
    const syncSuffix = synced.addedPages > 0 || synced.addedFiles > 0
      ? `；0 Token 补扫新增 ${synced.addedPages} 个待整理模块、补充 ${synced.addedFiles} 个源码文件`
      : ''
    await this.store.appendLog(repoKey, 'lint', `检查 ${entries.length} 页，发现 ${issues.length} 个问题${syncSuffix}`)
    return {
      repoKey,
      checkedPages: entries.length,
      issues,
      addedPages: synced.addedPages,
      addedFiles: synced.addedFiles,
      checkedAt: this.now()
    }
  }

  async stats(projectPath: string): Promise<WikiStats> {
    const { repoKey, projectPath: canonical } = await this.resolveTargetRepo({ projectPath })
    this.tracker.flushNow()
    const pages = this.store.listPages(repoKey)
    const { entries } = await this.hydrateEntries(repoKey, canonical, pages)
    const tel = this.store.telemetrySummary(repoKey)
    const populatedSet = new Set(entries.filter((each) => each.status !== 'empty' && each.status !== 'archived').map((each) => each.pageId))
    const thresholds = this.store.globalSettings().autoThresholds
    const heatCandidates = buildHeatCandidates(this.store.listFileHits(repoKey), this.store.reverseIndex(repoKey), populatedSet, {
      minReadSessions: thresholds.minReadSessions,
      minHeatScore: thresholds.minHeatScore
    })
    return {
      repoKey,
      totalPages: entries.length,
      populatedPages: populatedSet.size,
      stalePages: entries.filter((each) => each.status === 'stale').length,
      pendingDrafts: tel.pendingDrafts,
      acceptedDrafts: tel.acceptedDrafts,
      rejectedDrafts: tel.rejectedDrafts,
      totalReads: tel.totalReads,
      staleReads: tel.staleReads,
      sessionsWithReads: tel.sessionsWithReads,
      heatCandidates
    }
  }

  async jobState(projectPath: string): Promise<WikiJobState> {
    const { repoKey } = await this.canonicalRepo(projectPath)
    return this.maintainer.jobState(repoKey)
  }

  async exportProject(projectPath: string, destinationDir?: string): Promise<{ exportedTo: string | null; files: Array<{ relativePath: string; content: string }> }> {
    const { repoKey } = await this.resolveTargetRepo({ projectPath })
    if (destinationDir) {
      const files = await this.store.exportToDirectory(repoKey, destinationDir)
      await this.store.appendLog(repoKey, 'export', `导出 ${files.length} 个 Markdown 文件到 ${destinationDir}`)
      return { exportedTo: path.resolve(destinationDir), files }
    }
    const files = await this.store.collectExportFiles(repoKey)
    return { exportedTo: null, files }
  }

  async clearProject(projectPath: string): Promise<void> {
    this.requireEnabled()
    const { repoKey } = await this.canonicalRepo(projectPath)
    this.bumpRepoEpoch(repoKey)
    await this.store.clearProject(repoKey)
    this.maintainer.clearError(repoKey)
    this.diffCache.clear()
    this.lastSkeletonSync.delete(repoKey)
    this.deps.draftsChanged(repoKey)
    this.deps.changed(repoKey)
  }
}
