import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { mkdir, readFile, rename, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import path from 'node:path'
import { z } from 'zod'
import {
  DEFAULT_WIKI_GLOBAL_SETTINGS,
  WIKI_MAX_SOURCES_PER_PAGE,
  WikiAutoMaintain,
  WikiCategory,
  WikiDensity,
  WikiDraft,
  WikiDraftOrigin,
  WikiDraftStatus,
  WikiGlobalSettings,
  WikiLastError,
  WikiModelChoice,
  WikiPageId,
  WikiPageMeta,
  WikiPageStatus,
  WikiProjectSettings,
  WikiWritePolicy,
  normalizeWikiRelPath,
  parseWikiFrontmatter,
  renderWikiMarkdown,
  type WikiAutoMaintain as WikiAutoMaintainType,
  type WikiAutoThresholds as WikiAutoThresholdsType,
  type WikiCategory as WikiCategoryType,
  type WikiDensity as WikiDensityType,
  type WikiDraft as WikiDraftType,
  type WikiGlobalSettings as WikiGlobalSettingsType,
  type WikiLastError as WikiLastErrorType,
  type WikiModelChoice as WikiModelChoiceType,
  type WikiPageId as WikiPageIdType,
  type WikiPageMeta as WikiPageMetaType,
  type WikiProjectSettings as WikiProjectSettingsType,
  type WikiWritePolicy as WikiWritePolicyType
} from '@antumi/protocol'

const PAGE_ROW_SELECT = `SELECT repo_key AS repoKey, page_id AS pageId, category, title, summary,
  sources_json AS sourcesJson, last_verified_commit AS lastVerifiedCommit, density, status,
  char_count AS charCount, read_count AS readCount, last_read_at AS lastReadAt, updated_at AS updatedAt`

const WIKI_MIGRATIONS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS wiki_global_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    settings_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS wiki_projects (
    repo_key TEXT PRIMARY KEY,
    project_path TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 0,
    model_json TEXT,
    density TEXT,
    write_policy TEXT,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS wiki_pages (
    repo_key TEXT NOT NULL,
    page_id TEXT NOT NULL,
    category TEXT NOT NULL,
    title TEXT NOT NULL,
    summary TEXT NOT NULL,
    sources_json TEXT NOT NULL,
    last_verified_commit TEXT,
    density TEXT NOT NULL,
    status TEXT NOT NULL,
    char_count INTEGER NOT NULL DEFAULT 0,
    read_count INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (repo_key, page_id)
  );
  CREATE TABLE IF NOT EXISTS wiki_page_sources (
    repo_key TEXT NOT NULL,
    rel_path TEXT NOT NULL,
    page_id TEXT NOT NULL,
    PRIMARY KEY (repo_key, rel_path, page_id)
  );
  CREATE INDEX IF NOT EXISTS idx_wiki_page_sources_lookup ON wiki_page_sources (repo_key, rel_path);
  CREATE TABLE IF NOT EXISTS wiki_drafts (
    id TEXT PRIMARY KEY,
    repo_key TEXT NOT NULL,
    project_path TEXT NOT NULL,
    target_page_id TEXT NOT NULL,
    action TEXT NOT NULL,
    origin TEXT NOT NULL,
    source_conversation_id TEXT,
    tainted INTEGER NOT NULL DEFAULT 0,
    model_used TEXT,
    density TEXT NOT NULL,
    title TEXT NOT NULL,
    summary TEXT NOT NULL,
    sources_json TEXT NOT NULL,
    base_commit TEXT,
    previous_markdown TEXT,
    proposed_markdown TEXT NOT NULL,
    changed_sections_json TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_wiki_drafts_repo_status ON wiki_drafts (repo_key, status, created_at);
  CREATE TABLE IF NOT EXISTS wiki_file_hits (
    repo_key TEXT NOT NULL,
    rel_path TEXT NOT NULL,
    read_sessions INTEGER NOT NULL DEFAULT 0,
    edit_sessions INTEGER NOT NULL DEFAULT 0,
    score INTEGER NOT NULL DEFAULT 0,
    last_hit_at INTEGER NOT NULL,
    PRIMARY KEY (repo_key, rel_path)
  );
  CREATE TABLE IF NOT EXISTS wiki_telemetry (
    id TEXT PRIMARY KEY,
    repo_key TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    reads INTEGER NOT NULL DEFAULT 0,
    stale_reads INTEGER NOT NULL DEFAULT 0,
    at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_wiki_telemetry_repo ON wiki_telemetry (repo_key, at);`,
  `ALTER TABLE wiki_projects ADD COLUMN auto_maintain TEXT;`,
  `ALTER TABLE wiki_projects ADD COLUMN last_error_json TEXT;`,
  `ALTER TABLE wiki_pages ADD COLUMN unverified_sources_json TEXT;`,
  `ALTER TABLE wiki_pages ADD COLUMN last_read_at INTEGER;`,
  `ALTER TABLE wiki_projects ADD COLUMN index_read_count INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE wiki_projects ADD COLUMN last_index_read_at INTEGER;`
]

const ProjectRow = z.object({
  repoKey: z.string(),
  projectPath: z.string(),
  enabled: z.number(),
  modelJson: z.string().nullable(),
  density: z.string().nullable(),
  writePolicy: z.string().nullable(),
  autoMaintain: z.string().nullable().optional(),
  lastErrorJson: z.string().nullable().optional(),
  updatedAt: z.number()
})

const PageRow = z.object({
  repoKey: z.string(),
  pageId: z.string(),
  category: z.string(),
  title: z.string(),
  summary: z.string(),
  sourcesJson: z.string(),
  lastVerifiedCommit: z.string().nullable(),
  density: z.string(),
  status: z.string(),
  charCount: z.number(),
  readCount: z.number(),
  lastReadAt: z.number().nullable().default(null),
  updatedAt: z.number()
})

const DraftRow = z.object({
  id: z.string(),
  repoKey: z.string(),
  projectPath: z.string(),
  targetPageId: z.string(),
  action: z.string(),
  origin: z.string(),
  sourceConversationId: z.string().nullable(),
  tainted: z.number(),
  modelUsed: z.string().nullable(),
  density: z.string(),
  title: z.string(),
  summary: z.string(),
  sourcesJson: z.string(),
  baseCommit: z.string().nullable(),
  previousMarkdown: z.string().nullable(),
  proposedMarkdown: z.string(),
  changedSectionsJson: z.string(),
  status: z.string(),
  createdAt: z.number()
})

const HitRow = z.object({
  relPath: z.string(),
  readSessions: z.number(),
  editSessions: z.number(),
  score: z.number(),
  lastHitAt: z.number()
})

function parseJsonSafe<T>(raw: string | null, schema: z.ZodType<T>, fallback: T): T {
  if (!raw) return fallback
  try {
    const parsed = schema.safeParse(JSON.parse(raw))
    return parsed.success ? parsed.data : fallback
  } catch {
    return fallback
  }
}

function isRetryableFsError(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  const code = 'code' in error ? String(error.code) : ''
  return code === 'EBUSY' || code === 'EPERM' || code === 'EACCES'
}

// Windows antivirus / search indexer may hold a transient handle on freshly written files.
async function writeAtomicText(filePath: string, content: string): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true })
  const tempPath = `${filePath}.tmp.${process.pid}.${Date.now()}`
  await writeFile(tempPath, content, 'utf8')
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      await rename(tempPath, filePath)
      return
    } catch (error) {
      if (!isRetryableFsError(error) || attempt === 4) {
        await unlink(tempPath).catch(() => {})
        throw error
      }
      await new Promise((resolve) => setTimeout(resolve, 60 * (attempt + 1)))
    }
  }
}

async function removeDirWithRetry(dirPath: string): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      await rm(dirPath, { recursive: true, force: true })
      return
    } catch (error) {
      if (!isRetryableFsError(error) || attempt === 4) throw error
      await new Promise((resolve) => setTimeout(resolve, 100 * (attempt + 1)))
    }
  }
}

export function wikiRepoHash(repoKey: string): string {
  return createHash('sha256').update(repoKey).digest('hex').slice(0, 16)
}

export type StoredFileHit = {
  relPath: string
  readSessions: number
  editSessions: number
  score: number
  lastHitAt: number
}

// Dedicated standalone SQLite + Markdown store under ANTUMI_HOME/wikis/.
// Lazily opens wiki.sqlite on first real access so keeping Wiki off touches zero disk or tasks.db.
export class ProjectWikiStore {
  private db: DatabaseSync | null = null
  private closed = false

  constructor(
    private readonly rootDir: string,
    private readonly now: () => number = Date.now
  ) {}

  repoDir(repoKey: string): string {
    return path.join(this.rootDir, wikiRepoHash(repoKey))
  }

  pageFilePath(repoKey: string, pageId: WikiPageIdType): string {
    const parsed = WikiPageId.parse(pageId)
    const dir = path.resolve(this.repoDir(repoKey))
    const resolved = path.resolve(dir, `${parsed}.md`)
    const rel = path.relative(dir, resolved)
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new Error(`unsafe wiki page path: ${pageId}`)
    }
    return resolved
  }

  private open(): DatabaseSync {
    if (this.closed) throw new Error('ProjectWikiStore is closed')
    if (this.db) return this.db
    // Synchronous mkdir only happens once when the user actively enables Wiki.
    const dbFile = path.join(this.rootDir, 'wiki.sqlite')
    mkdirSync(this.rootDir, { recursive: true })
    const db = new DatabaseSync(dbFile)
    db.exec('PRAGMA journal_mode = WAL')
    const versionRow = db.prepare('PRAGMA user_version').get()
    const current = typeof versionRow === 'object' && versionRow !== null && 'user_version' in versionRow && typeof versionRow.user_version === 'number'
      ? versionRow.user_version
      : 0
    for (let i = current; i < WIKI_MIGRATIONS.length; i++) {
      const sql = WIKI_MIGRATIONS[i]
      if (!sql) continue
      db.exec('BEGIN')
      try {
        db.exec(sql)
        db.exec(`PRAGMA user_version = ${i + 1}`)
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        db.close()
        throw error
      }
    }
    this.db = db
    return db
  }

  close(): void {
    this.closed = true
    if (this.db) {
      this.db.close()
      this.db = null
    }
  }

  globalSettings(): WikiGlobalSettingsType {
    const row = this.open().prepare('SELECT settings_json AS settingsJson FROM wiki_global_settings WHERE id = 1').get()
    const raw = typeof row === 'object' && row !== null && 'settingsJson' in row && typeof row.settingsJson === 'string'
      ? row.settingsJson
      : null
    return parseJsonSafe(raw, WikiGlobalSettings, DEFAULT_WIKI_GLOBAL_SETTINGS)
  }

  updateGlobalSettings(
    patch: Omit<Partial<WikiGlobalSettingsType>, 'autoThresholds'> & { autoThresholds?: Partial<WikiAutoThresholdsType> }
  ): WikiGlobalSettingsType {
    const current = this.globalSettings()
    const next = WikiGlobalSettings.parse({
      ...current,
      ...patch,
      autoThresholds: patch.autoThresholds
        ? { ...current.autoThresholds, ...patch.autoThresholds }
        : current.autoThresholds
    })
    this.open().prepare(`INSERT INTO wiki_global_settings (id, settings_json, updated_at)
      VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET settings_json = excluded.settings_json, updated_at = excluded.updated_at`).run(JSON.stringify(next), this.now())
    return next
  }

  listProjects(): WikiProjectSettingsType[] {
    const db = this.open()
    const rows = db.prepare(`SELECT repo_key AS repoKey, project_path AS projectPath, enabled,
      model_json AS modelJson, density, write_policy AS writePolicy, auto_maintain AS autoMaintain,
      last_error_json AS lastErrorJson, updated_at AS updatedAt
      FROM wiki_projects ORDER BY updated_at DESC`).all()
    return rows.map((row) => this.hydrateProject(db, ProjectRow.parse(row)))
  }

  getProject(repoKey: string): WikiProjectSettingsType | null {
    const db = this.open()
    const row = db.prepare(`SELECT repo_key AS repoKey, project_path AS projectPath, enabled,
      model_json AS modelJson, density, write_policy AS writePolicy, auto_maintain AS autoMaintain,
      last_error_json AS lastErrorJson, updated_at AS updatedAt
      FROM wiki_projects WHERE repo_key = ?`).get(repoKey)
    return row ? this.hydrateProject(db, ProjectRow.parse(row)) : null
  }

  setProjectError(repoKey: string, error: WikiLastErrorType | null): void {
    const db = this.open()
    db.prepare(`UPDATE wiki_projects SET last_error_json = ? WHERE repo_key = ?`)
      .run(error ? JSON.stringify(error) : null, repoKey)
  }

  // Counts the times an agent asked for the catalog (wiki_index); the panel's own refreshes are not recorded.
  recordIndexRead(repoKey: string): void {
    this.open().prepare('UPDATE wiki_projects SET index_read_count = index_read_count + 1, last_index_read_at = ? WHERE repo_key = ?')
      .run(this.now(), repoKey)
  }

  indexReadStats(repoKey: string): { indexReadCount: number; lastIndexReadAt: number | null } {
    const row = this.open().prepare('SELECT index_read_count AS indexReadCount, last_index_read_at AS lastIndexReadAt FROM wiki_projects WHERE repo_key = ?').get(repoKey)
    const parsed = z.object({ indexReadCount: z.number().nullable(), lastIndexReadAt: z.number().nullable() }).safeParse(row)
    if (!parsed.success) return { indexReadCount: 0, lastIndexReadAt: null }
    return { indexReadCount: parsed.data.indexReadCount ?? 0, lastIndexReadAt: parsed.data.lastIndexReadAt }
  }

  upsertProject(input: {
    repoKey: string
    projectPath: string
    enabled?: boolean
    model?: WikiModelChoiceType | null
    density?: WikiDensityType | null
    writePolicy?: WikiWritePolicyType | null
    autoMaintain?: WikiAutoMaintainType | null
  }): WikiProjectSettingsType {
    const db = this.open()
    const prev = this.getProject(input.repoKey)
    const enabled = input.enabled ?? prev?.enabled ?? false
    const model = input.model === undefined ? (prev?.model ?? null) : input.model
    const density = input.density === undefined ? (prev?.density ?? null) : input.density
    const writePolicy = input.writePolicy === undefined ? (prev?.writePolicy ?? null) : input.writePolicy
    const autoMaintain = input.autoMaintain === undefined ? (prev?.autoMaintain ?? null) : input.autoMaintain
    const updatedAt = this.now()
    db.prepare(`INSERT INTO wiki_projects (repo_key, project_path, enabled, model_json, density, write_policy, auto_maintain, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(repo_key) DO UPDATE SET
        project_path = excluded.project_path,
        enabled = excluded.enabled,
        model_json = excluded.model_json,
        density = excluded.density,
        write_policy = excluded.write_policy,
        auto_maintain = excluded.auto_maintain,
        updated_at = excluded.updated_at`).run(
      input.repoKey,
      input.projectPath,
      enabled ? 1 : 0,
      model ? JSON.stringify(model) : null,
      density,
      writePolicy,
      autoMaintain,
      updatedAt
    )
    const saved = this.getProject(input.repoKey)
    if (!saved) throw new Error('failed to persist wiki project settings')
    return saved
  }

  private hydrateProject(db: DatabaseSync, raw: z.infer<typeof ProjectRow>): WikiProjectSettingsType {
    const counts = db.prepare(`SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN status = 'fresh' THEN 1 ELSE 0 END) AS fresh,
      SUM(CASE WHEN status = 'stale' THEN 1 ELSE 0 END) AS stale
      FROM wiki_pages WHERE repo_key = ?`).get(raw.repoKey)
    const draftRow = db.prepare(`SELECT COUNT(*) AS pending FROM wiki_drafts WHERE repo_key = ? AND status = 'pending'`).get(raw.repoKey)
    const num = (obj: unknown, key: string): number => {
      const parsed = z.record(z.string(), z.unknown()).safeParse(obj)
      if (!parsed.success) return 0
      const v = parsed.data[key]
      return typeof v === 'number' ? v : 0
    }
    const model = raw.modelJson ? parseJsonSafe(raw.modelJson, WikiModelChoice.nullable(), null) : null
    const density = raw.density ? parseJsonSafe(JSON.stringify(raw.density), WikiDensity.nullable(), null) : null
    const writePolicy = raw.writePolicy ? parseJsonSafe(JSON.stringify(raw.writePolicy), WikiWritePolicy.nullable(), null) : null
    const autoMaintain = raw.autoMaintain ? parseJsonSafe(JSON.stringify(raw.autoMaintain), WikiAutoMaintain.nullable(), null) : null
    const lastError = raw.lastErrorJson ? parseJsonSafe(raw.lastErrorJson, WikiLastError.nullable(), null) : null
    return WikiProjectSettings.parse({
      repoKey: raw.repoKey,
      projectPath: raw.projectPath,
      enabled: raw.enabled !== 0,
      model,
      density,
      writePolicy,
      autoMaintain,
      pageCount: num(counts, 'total'),
      freshCount: num(counts, 'fresh'),
      staleCount: num(counts, 'stale'),
      pendingDraftCount: num(draftRow, 'pending'),
      lastError,
      updatedAt: raw.updatedAt
    })
  }

  listPages(repoKey: string): WikiPageMetaType[] {
    const rows = this.open().prepare(`${PAGE_ROW_SELECT} FROM wiki_pages WHERE repo_key = ? ORDER BY category, page_id`).all(repoKey)
    return rows.map((row) => this.parsePageRow(row))
  }

  getPage(repoKey: string, pageId: WikiPageIdType): WikiPageMetaType | null {
    const row = this.open().prepare(`${PAGE_ROW_SELECT} FROM wiki_pages WHERE repo_key = ? AND page_id = ?`).get(repoKey, pageId)
    return row ? this.parsePageRow(row) : null
  }

  private parsePageRow(row: unknown): WikiPageMetaType {
    const raw = PageRow.parse(row)
    return WikiPageMeta.parse({
      repoKey: raw.repoKey,
      pageId: raw.pageId,
      category: WikiCategory.parse(raw.category),
      title: raw.title,
      summary: raw.summary,
      sources: parseJsonSafe(raw.sourcesJson, z.array(z.string()), []),
      lastVerifiedCommit: raw.lastVerifiedCommit,
      density: WikiDensity.parse(raw.density),
      status: WikiPageStatus.parse(raw.status),
      charCount: raw.charCount,
      readCount: raw.readCount,
      lastReadAt: raw.lastReadAt,
      updatedAt: raw.updatedAt
    })
  }

  reverseIndex(repoKey: string): Map<string, WikiPageIdType> {
    const rows = this.open().prepare('SELECT rel_path AS relPath, page_id AS pageId FROM wiki_page_sources WHERE repo_key = ? ORDER BY page_id').all(repoKey)
    const map = new Map<string, WikiPageIdType>()
    for (const row of rows) {
      if (typeof row !== 'object' || row === null || !('relPath' in row) || !('pageId' in row)) continue
      const rel = typeof row.relPath === 'string' ? row.relPath : null
      const page = typeof row.pageId === 'string' ? WikiPageId.safeParse(row.pageId) : null
      if (rel && page?.success && !map.has(rel)) map.set(rel, page.data)
    }
    return map
  }

  async readPageBody(repoKey: string, pageId: WikiPageIdType): Promise<string | null> {
    const file = this.pageFilePath(repoKey, pageId)
    const raw = await readFile(file, 'utf8').catch(() => null)
    if (raw === null) return null
    return parseWikiFrontmatter(raw).body
  }

  async readPageRaw(repoKey: string, pageId: WikiPageIdType): Promise<string | null> {
    const file = this.pageFilePath(repoKey, pageId)
    return readFile(file, 'utf8').catch(() => null)
  }

  // Persists the Markdown file atomically first, then updates SQLite metadata, reverse index, index.md and log.md.
  async savePage(params: {
    repoKey: string
    pageId: WikiPageIdType
    title: string
    summary: string
    sources: readonly string[]
    lastVerifiedCommit: string | null
    density: WikiDensityType
    status: z.infer<typeof WikiPageStatus>
    body: string
    logAction?: string
  }): Promise<WikiPageMetaType> {
    const category: WikiCategoryType = params.pageId.startsWith('flows/')
      ? 'flows'
      : params.pageId.startsWith('decisions/')
      ? 'decisions'
      : 'modules'
    const normalizedSources = [...new Set(params.sources.map(normalizeWikiRelPath).filter((item): item is string => item !== null))].slice(0, WIKI_MAX_SOURCES_PER_PAGE)
    const updatedAt = this.now()
    const body = params.body.trim()
    const fullMarkdown = renderWikiMarkdown({
      title: params.title,
      summary: params.summary,
      sources: normalizedSources,
      lastVerifiedCommit: params.lastVerifiedCommit,
      density: params.density,
      updatedAt
    }, body)
    await writeAtomicText(this.pageFilePath(params.repoKey, params.pageId), fullMarkdown)

    const db = this.open()
    db.exec('BEGIN')
    try {
      db.prepare(`INSERT INTO wiki_pages (
          repo_key, page_id, category, title, summary, sources_json, last_verified_commit,
          density, status, char_count, read_count, unverified_sources_json, last_read_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, NULL, ?)
        ON CONFLICT(repo_key, page_id) DO UPDATE SET
          category = excluded.category,
          title = excluded.title,
          summary = excluded.summary,
          sources_json = excluded.sources_json,
          last_verified_commit = excluded.last_verified_commit,
          density = excluded.density,
          status = excluded.status,
          char_count = excluded.char_count,
          unverified_sources_json = NULL,
          updated_at = excluded.updated_at`).run(
        params.repoKey,
        params.pageId,
        category,
        params.title,
        params.summary,
        JSON.stringify(normalizedSources),
        params.lastVerifiedCommit,
        params.density,
        params.status,
        body.length,
        updatedAt
      )
      db.prepare('DELETE FROM wiki_page_sources WHERE repo_key = ? AND page_id = ?').run(params.repoKey, params.pageId)
      const insertSource = db.prepare('INSERT OR IGNORE INTO wiki_page_sources (repo_key, rel_path, page_id) VALUES (?, ?, ?)')
      for (const rel of normalizedSources) insertSource.run(params.repoKey, rel, params.pageId)
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }

    await this.rebuildIndexFile(params.repoKey)
    if (params.logAction) {
      await this.appendLog(params.repoKey, params.logAction, `${params.pageId} (${params.title})`)
    }
    const saved = this.getPage(params.repoKey, params.pageId)
    if (!saved) throw new Error(`wiki page missing after save: ${params.pageId}`)
    return saved
  }

  updatePageStatus(repoKey: string, pageId: WikiPageIdType, status: z.infer<typeof WikiPageStatus>): void {
    this.open().prepare('UPDATE wiki_pages SET status = ? WHERE repo_key = ? AND page_id = ?').run(status, repoKey, pageId)
  }

  unverifiedSources(repoKey: string, pageId: WikiPageIdType): string[] {
    const row = this.open()
      .prepare('SELECT unverified_sources_json AS unverifiedJson FROM wiki_pages WHERE repo_key = ? AND page_id = ?')
      .get(repoKey, pageId)
    const raw = typeof row === 'object' && row !== null && 'unverifiedJson' in row && typeof row.unverifiedJson === 'string'
      ? row.unverifiedJson
      : null
    return parseJsonSafe(raw, z.array(z.string()), [])
  }

  setUnverifiedSources(repoKey: string, pageId: WikiPageIdType, sources: readonly string[]): void {
    const normalized = [...new Set(sources.map(normalizeWikiRelPath).filter((item): item is string => item !== null))]
    this.open()
      .prepare('UPDATE wiki_pages SET unverified_sources_json = ? WHERE repo_key = ? AND page_id = ?')
      .run(normalized.length > 0 ? JSON.stringify(normalized) : null, repoKey, pageId)
  }

  async archivePage(repoKey: string, pageId: WikiPageIdType): Promise<void> {
    const db = this.open()
    db.exec('BEGIN')
    try {
      db.prepare('UPDATE wiki_pages SET status = ?, unverified_sources_json = NULL, updated_at = ? WHERE repo_key = ? AND page_id = ?')
        .run('archived', this.now(), repoKey, pageId)
      db.prepare('DELETE FROM wiki_page_sources WHERE repo_key = ? AND page_id = ?').run(repoKey, pageId)
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
    await this.rebuildIndexFile(repoKey)
  }

  async deletePage(repoKey: string, pageId: WikiPageIdType): Promise<boolean> {
    const existing = this.getPage(repoKey, pageId)
    if (!existing) return false
    const db = this.open()
    db.exec('BEGIN')
    try {
      db.prepare('DELETE FROM wiki_pages WHERE repo_key = ? AND page_id = ?').run(repoKey, pageId)
      db.prepare('DELETE FROM wiki_page_sources WHERE repo_key = ? AND page_id = ?').run(repoKey, pageId)
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
    await unlink(this.pageFilePath(repoKey, pageId)).catch(() => {})
    await this.rebuildIndexFile(repoKey)
    return true
  }

  // Appends newly discovered source files to an existing page without touching its curated Markdown body.
  async mergePageSources(
    repoKey: string,
    pageId: WikiPageIdType,
    newSources: readonly string[],
    markStale: boolean
  ): Promise<number> {
    const existing = this.getPage(repoKey, pageId)
    if (!existing) return 0
    const body = await this.readPageBody(repoKey, pageId)
    if (body === null) return 0

    const seen = new Set(existing.sources)
    const additions: string[] = []
    for (const raw of newSources) {
      const rel = normalizeWikiRelPath(raw)
      if (!rel || seen.has(rel)) continue
      if (existing.sources.length + additions.length >= WIKI_MAX_SOURCES_PER_PAGE) break
      seen.add(rel)
      additions.push(rel)
    }
    if (additions.length === 0) return 0

    const mergedSources = [...existing.sources, ...additions]
    const nextUnverified = markStale
      ? [...new Set([...this.unverifiedSources(repoKey, pageId), ...additions])]
      : this.unverifiedSources(repoKey, pageId)
    const nextStatus = markStale && existing.status === 'fresh' ? 'stale' : existing.status
    const updatedAt = this.now()
    const fullMarkdown = renderWikiMarkdown({
      title: existing.title,
      summary: existing.summary,
      sources: mergedSources,
      lastVerifiedCommit: existing.lastVerifiedCommit,
      density: existing.density,
      updatedAt
    }, body)
    await writeAtomicText(this.pageFilePath(repoKey, pageId), fullMarkdown)

    const db = this.open()
    db.exec('BEGIN')
    try {
      db.prepare('UPDATE wiki_pages SET sources_json = ?, status = ?, unverified_sources_json = ?, updated_at = ? WHERE repo_key = ? AND page_id = ?')
        .run(
          JSON.stringify(mergedSources),
          nextStatus,
          nextUnverified.length > 0 ? JSON.stringify(nextUnverified) : null,
          updatedAt,
          repoKey,
          pageId
        )
      const insertSource = db.prepare('INSERT OR IGNORE INTO wiki_page_sources (repo_key, rel_path, page_id) VALUES (?, ?, ?)')
      for (const rel of additions) insertSource.run(repoKey, rel, pageId)
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
    return additions.length
  }

  recordPageRead(repoKey: string, pageId: WikiPageIdType, conversationId: string | null, stale: boolean): void {
    const db = this.open()
    db.exec('BEGIN')
    try {
      db.prepare('UPDATE wiki_pages SET read_count = read_count + 1, last_read_at = ? WHERE repo_key = ? AND page_id = ?').run(this.now(), repoKey, pageId)
      if (conversationId) {
        const existing = db.prepare('SELECT id FROM wiki_telemetry WHERE repo_key = ? AND conversation_id = ?').get(repoKey, conversationId)
        if (typeof existing === 'object' && existing !== null && 'id' in existing && typeof existing.id === 'string') {
          db.prepare('UPDATE wiki_telemetry SET reads = reads + 1, stale_reads = stale_reads + ?, at = ? WHERE id = ?')
            .run(stale ? 1 : 0, this.now(), existing.id)
        } else {
          db.prepare('INSERT INTO wiki_telemetry (id, repo_key, conversation_id, reads, stale_reads, at) VALUES (?, ?, ?, 1, ?, ?)')
            .run(randomUUID(), repoKey, conversationId, stale ? 1 : 0, this.now())
        }
      }
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  createDraft(input: Omit<WikiDraftType, 'id' | 'status' | 'createdAt'>): WikiDraftType {
    const id = randomUUID()
    const createdAt = this.now()
    const sources = [...new Set(input.sources.map(normalizeWikiRelPath).filter((item): item is string => item !== null))]
    this.open().prepare(`INSERT INTO wiki_drafts (
      id, repo_key, project_path, target_page_id, action, origin, source_conversation_id,
      tainted, model_used, density, title, summary, sources_json, base_commit,
      previous_markdown, proposed_markdown, changed_sections_json, status, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`).run(
      id,
      input.repoKey,
      input.projectPath,
      input.targetPageId,
      input.action,
      input.origin,
      input.sourceConversationId,
      input.tainted ? 1 : 0,
      input.modelUsed,
      input.density,
      input.title,
      input.summary,
      JSON.stringify(sources),
      input.baseCommit,
      input.previousMarkdown,
      input.proposedMarkdown,
      JSON.stringify(input.changedSections),
      createdAt
    )
    const saved = this.getDraft(id)
    if (!saved) throw new Error('failed to persist wiki draft')
    return saved
  }

  updatePendingDraft(
    id: string,
    patch: {
      title: string
      summary: string
      proposedMarkdown: string
      changedSections: readonly string[]
      modelUsed: string | null
      baseCommit: string | null
      // Omitted by condense, which never changes which files a page is tied to.
      sources?: readonly string[]
    }
  ): WikiDraftType | null {
    const sources = patch.sources
      ? JSON.stringify([...new Set(patch.sources.map(normalizeWikiRelPath).filter((item): item is string => item !== null))])
      : null
    const res = this.open().prepare(`UPDATE wiki_drafts
      SET title = ?, summary = ?, proposed_markdown = ?, changed_sections_json = ?, model_used = ?, base_commit = ?,
        sources_json = COALESCE(?, sources_json), created_at = ?
      WHERE id = ? AND status = 'pending'`).run(
      patch.title,
      patch.summary,
      patch.proposedMarkdown,
      JSON.stringify(patch.changedSections),
      patch.modelUsed,
      patch.baseCommit,
      sources,
      this.now(),
      id
    )
    if (res.changes === 0) return null
    return this.getDraft(id)
  }

  getDraft(id: string): WikiDraftType | null {
    const row = this.open().prepare(`SELECT id, repo_key AS repoKey, project_path AS projectPath,
      target_page_id AS targetPageId, action, origin, source_conversation_id AS sourceConversationId,
      tainted, model_used AS modelUsed, density, title, summary, sources_json AS sourcesJson,
      base_commit AS baseCommit, previous_markdown AS previousMarkdown, proposed_markdown AS proposedMarkdown,
      changed_sections_json AS changedSectionsJson, status, created_at AS createdAt
      FROM wiki_drafts WHERE id = ?`).get(id)
    return row ? this.parseDraftRow(row) : null
  }

  listDrafts(repoKey?: string, status?: z.infer<typeof WikiDraftStatus>): WikiDraftType[] {
    const clauses: string[] = []
    const params: Array<string> = []
    if (repoKey) { clauses.push('repo_key = ?'); params.push(repoKey) }
    if (status) { clauses.push('status = ?'); params.push(status) }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
    const rows = this.open().prepare(`SELECT id, repo_key AS repoKey, project_path AS projectPath,
      target_page_id AS targetPageId, action, origin, source_conversation_id AS sourceConversationId,
      tainted, model_used AS modelUsed, density, title, summary, sources_json AS sourcesJson,
      base_commit AS baseCommit, previous_markdown AS previousMarkdown, proposed_markdown AS proposedMarkdown,
      changed_sections_json AS changedSectionsJson, status, created_at AS createdAt
      FROM wiki_drafts ${where} ORDER BY created_at DESC LIMIT 100`).all(...params)
    return rows.map((row) => this.parseDraftRow(row))
  }

  setDraftStatus(id: string, status: z.infer<typeof WikiDraftStatus>): boolean {
    const res = this.open().prepare('UPDATE wiki_drafts SET status = ? WHERE id = ?').run(status, id)
    return Number(res.changes) > 0
  }

  private parseDraftRow(row: unknown): WikiDraftType {
    const raw = DraftRow.parse(row)
    return WikiDraft.parse({
      id: raw.id,
      repoKey: raw.repoKey,
      projectPath: raw.projectPath,
      targetPageId: raw.targetPageId,
      action: raw.action === 'create' ? 'create' : 'update',
      origin: WikiDraftOrigin.parse(raw.origin),
      sourceConversationId: raw.sourceConversationId,
      tainted: raw.tainted !== 0,
      modelUsed: raw.modelUsed,
      density: WikiDensity.parse(raw.density),
      title: raw.title,
      summary: raw.summary,
      sources: parseJsonSafe(raw.sourcesJson, z.array(z.string()), []),
      baseCommit: raw.baseCommit,
      previousMarkdown: raw.previousMarkdown,
      proposedMarkdown: raw.proposedMarkdown,
      changedSections: parseJsonSafe(raw.changedSectionsJson, z.array(z.string()), []),
      status: WikiDraftStatus.parse(raw.status),
      createdAt: raw.createdAt
    })
  }

  recordFileHits(repoKey: string, entries: ReadonlyArray<{ relPath: string; readDelta: number; editDelta: number }>): void {
    if (entries.length === 0) return
    const db = this.open()
    const ts = this.now()
    db.exec('BEGIN')
    try {
      const stmt = db.prepare(`INSERT INTO wiki_file_hits (repo_key, rel_path, read_sessions, edit_sessions, score, last_hit_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(repo_key, rel_path) DO UPDATE SET
          read_sessions = read_sessions + excluded.read_sessions,
          edit_sessions = edit_sessions + excluded.edit_sessions,
          score = score + excluded.score,
          last_hit_at = excluded.last_hit_at`)
      for (const entry of entries) {
        const rel = normalizeWikiRelPath(entry.relPath)
        if (!rel) continue
        const score = entry.readDelta + entry.editDelta * 3
        stmt.run(repoKey, rel, entry.readDelta, entry.editDelta, score, ts)
      }
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  listFileHits(repoKey: string, sinceMs = 14 * 24 * 60 * 60_000): StoredFileHit[] {
    const cutoff = this.now() - sinceMs
    const rows = this.open().prepare(`SELECT rel_path AS relPath, read_sessions AS readSessions,
      edit_sessions AS editSessions, score, last_hit_at AS lastHitAt
      FROM wiki_file_hits WHERE repo_key = ? AND last_hit_at >= ? ORDER BY score DESC LIMIT 500`).all(repoKey, cutoff)
    return rows.map((row) => HitRow.parse(row))
  }

  telemetrySummary(repoKey: string): {
    totalReads: number
    staleReads: number
    sessionsWithReads: number
    pendingDrafts: number
    acceptedDrafts: number
    rejectedDrafts: number
  } {
    const db = this.open()
    const tel = db.prepare(`SELECT
      COALESCE(SUM(reads), 0) AS totalReads,
      COALESCE(SUM(stale_reads), 0) AS staleReads,
      COUNT(*) AS sessionsWithReads
      FROM wiki_telemetry WHERE repo_key = ?`).get(repoKey)
    const drafts = db.prepare(`SELECT
      SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
      SUM(CASE WHEN status = 'accepted' THEN 1 ELSE 0 END) AS accepted,
      SUM(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END) AS rejected
      FROM wiki_drafts WHERE repo_key = ?`).get(repoKey)
    const num = (obj: unknown, key: string): number => {
      const parsed = z.record(z.string(), z.unknown()).safeParse(obj)
      if (!parsed.success) return 0
      const v = parsed.data[key]
      return typeof v === 'number' ? v : 0
    }
    return {
      totalReads: num(tel, 'totalReads'),
      staleReads: num(tel, 'staleReads'),
      sessionsWithReads: num(tel, 'sessionsWithReads'),
      pendingDrafts: num(drafts, 'pending'),
      acceptedDrafts: num(drafts, 'accepted'),
      rejectedDrafts: num(drafts, 'rejected')
    }
  }

  async rebuildIndexFile(repoKey: string): Promise<void> {
    const pages = this.listPages(repoKey)
    const grouped: Record<WikiCategoryType, WikiPageMetaType[]> = { modules: [], flows: [], decisions: [] }
    for (const page of pages) grouped[page.category].push(page)
    const section = (label: string, items: readonly WikiPageMetaType[]) => {
      if (items.length === 0) return `## ${label}\n\n- （暂无）`
      const lines = items.map((item) => `- [\`${item.pageId}\`](./${item.pageId}.md) — **${item.title}** [${item.status}]：${item.summary}`)
      return `## ${label}\n\n${lines.join('\n')}`
    }
    const content = [
      '# Project Wiki Index',
      '',
      '> 本目录由 Antumi 自动维护（0 Token）。查阅时先定位相关页面，动手改代码前以真实源码为准。',
      '',
      section('Modules（核心模块）', grouped.modules),
      '',
      section('Flows（跨模块链路）', grouped.flows),
      '',
      section('Decisions（架构决策 ADR）', grouped.decisions),
      ''
    ].join('\n')
    await writeAtomicText(path.join(this.repoDir(repoKey), 'index.md'), content)
  }

  async appendLog(repoKey: string, action: string, detail: string): Promise<void> {
    const logPath = path.join(this.repoDir(repoKey), 'log.md')
    const iso = new Date(this.now()).toISOString().slice(0, 16).replace('T', ' ')
    const entry = `## [${iso}] ${action} | ${detail}\n`
    const existing = await readFile(logPath, 'utf8').catch(() => '# Project Wiki Log\n\n')
    await writeAtomicText(logPath, `${existing.trimEnd()}\n\n${entry}`)
  }

  async collectExportFiles(repoKey: string): Promise<Array<{ relativePath: string; content: string }>> {
    const dir = this.repoDir(repoKey)
    const results: Array<{ relativePath: string; content: string }> = []
    for (const fixed of ['index.md', 'log.md']) {
      const content = await readFile(path.join(dir, fixed), 'utf8').catch(() => null)
      if (content !== null) results.push({ relativePath: fixed, content })
    }
    for (const page of this.listPages(repoKey)) {
      const content = await this.readPageRaw(repoKey, page.pageId)
      if (content !== null) results.push({ relativePath: `${page.pageId}.md`, content })
    }
    return results
  }

  async exportToDirectory(repoKey: string, destinationDir: string): Promise<Array<{ relativePath: string; content: string }>> {
    const files = await this.collectExportFiles(repoKey)
    const root = path.resolve(destinationDir)
    await mkdir(root, { recursive: true })
    for (const file of files) {
      const target = path.resolve(root, file.relativePath)
      const rel = path.relative(root, target)
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue
      await writeAtomicText(target, file.content)
    }
    return files
  }

  async clearProject(repoKey: string): Promise<void> {
    const db = this.open()
    db.exec('BEGIN')
    try {
      db.prepare('DELETE FROM wiki_pages WHERE repo_key = ?').run(repoKey)
      db.prepare('DELETE FROM wiki_page_sources WHERE repo_key = ?').run(repoKey)
      db.prepare('DELETE FROM wiki_drafts WHERE repo_key = ?').run(repoKey)
      db.prepare('DELETE FROM wiki_file_hits WHERE repo_key = ?').run(repoKey)
      db.prepare('DELETE FROM wiki_telemetry WHERE repo_key = ?').run(repoKey)
      db.prepare('UPDATE wiki_projects SET enabled = 0, last_error_json = NULL, updated_at = ? WHERE repo_key = ?').run(this.now(), repoKey)
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
    const dir = this.repoDir(repoKey)
    const info = await stat(dir).catch(() => null)
    if (info?.isDirectory()) await removeDirWithRetry(dir)
  }
}
