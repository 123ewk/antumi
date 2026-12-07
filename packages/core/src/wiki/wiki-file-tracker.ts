import path from 'node:path'
import {
  WIKI_HEAT_SCORE_THRESHOLD,
  WIKI_HEAT_SESSION_THRESHOLD,
  deriveModulePageId,
  normalizeWikiRelPath,
  type ChatItem,
  type WikiHeatCandidate,
  type WikiPageId
} from '@antumi/protocol'
import type { ProjectWikiStore, StoredFileHit } from './wiki-store'

const READ_TOOL_NAMES = new Set([
  'Read',
  'read',
  'read_file',
  'view_file',
  'open_file',
  'ReadFile',
  'ViewFile'
])

const EDIT_TOOL_NAMES = new Set([
  'Edit',
  'Write',
  'write_to_file',
  'replace_file_content',
  'multi_replace_file_content',
  'edit_file',
  'write_file',
  'fileChange',
  'FileChange',
  'apply_patch'
])

const IGNORED_SEGMENTS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'out',
  'coverage',
  '.next',
  '.nuxt',
  '.cache',
  '__pycache__',
  'target',
  'vendor'
])

const IGNORED_FILES = new Set([
  'pnpm-lock.yaml',
  'package-lock.json',
  'yarn.lock',
  'bun.lockb',
  'Cargo.lock',
  'poetry.lock'
])

const BINARY_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.ico', '.pdf', '.zip', '.gz', '.tar',
  '.exe', '.dll', '.so', '.dylib', '.wasm', '.sqlite', '.db', '.mp3', '.mp4', '.woff', '.woff2'
])

export function isTrackableSourceFile(relPath: string): boolean {
  const normalized = normalizeWikiRelPath(relPath)
  if (!normalized) return false
  const parts = normalized.split('/')
  if (parts.some((segment) => IGNORED_SEGMENTS.has(segment))) return false
  const base = parts[parts.length - 1] ?? ''
  if (IGNORED_FILES.has(base)) return false
  const ext = path.extname(base).toLowerCase()
  if (BINARY_EXTENSIONS.has(ext)) return false
  return true
}

export function moduleDirOf(relPath: string): string {
  const normalized = normalizeWikiRelPath(relPath)
  if (!normalized) return 'root'
  const parts = normalized.split('/')
  if (parts.length === 1) return 'root'
  // Monorepo grouping: packages/<pkg>/src/<subdir> -> packages/<pkg>/src (or subdir when nested deeply).
  if ((parts[0] === 'packages' || parts[0] === 'apps') && parts.length >= 3) {
    if (parts[2] === 'src' && parts.length >= 5) return `${parts[0]}/${parts[1]}/src/${parts[3]}`
    if (parts[2] === 'src') return `${parts[0]}/${parts[1]}/src`
    return `${parts[0]}/${parts[1]}`
  }
  if (parts[0] === 'src' && parts.length >= 3) return `src/${parts[1]}`
  return parts[0] ?? 'root'
}

function extractPathFromToolInput(input: string | null, title: string): string | null {
  if (input) {
    try {
      const parsed: unknown = JSON.parse(input)
      if (typeof parsed === 'object' && parsed !== null) {
        for (const [key, val] of Object.entries(parsed)) {
          if (
            (key === 'file_path' || key === 'path' || key === 'Path' || key === 'filePath' || key === 'filepath' || key === 'AbsolutePath' || key === 'absolute_path' || key === 'target_file' || key === 'TargetFile' || key === 'targetFile') &&
            typeof val === 'string' &&
            val.trim()
          ) {
            return val.trim()
          }
        }
      }
    } catch {
      // Non-JSON tool input falls back to title below.
    }
  }
  const trimmed = title.trim()
  if (trimmed && !trimmed.includes('\n') && trimmed.length <= 512) return trimmed
  return null
}

function toRepoRelative(rawPath: string, roots: readonly string[]): string | null {
  const candidate = rawPath.trim()
  if (!candidate) return null
  if (!path.isAbsolute(candidate)) {
    const normalized = normalizeWikiRelPath(candidate)
    return normalized && isTrackableSourceFile(normalized) ? normalized : null
  }
  const resolvedCandidate = path.resolve(candidate)
  for (const root of roots) {
    const resolvedRoot = path.resolve(root)
    const rel = path.relative(resolvedRoot, resolvedCandidate)
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue
    const normalized = normalizeWikiRelPath(rel)
    if (normalized && isTrackableSourceFile(normalized)) return normalized
  }
  return null
}

type PendingDelta = { readDelta: number; editDelta: number }
export type WikiTurnActivity = { repoKey: string; edited: string[]; read: string[] }

// 0-token file heat tracker: observes normalized tool items in memory, deduplicates per conversation,
// and flushes batched deltas asynchronously so streaming callbacks never touch SQLite synchronously.
export class WikiFileTracker {
  // Per-conversation sets prevent a single agent loop re-reading one file 10 times from inflating heat.
  private readonly seenReads = new Map<string, Set<string>>()
  private readonly seenEdits = new Map<string, Set<string>>()
  // Per-turn activity buffer drained on turn completion to drive optional auto-maintain.
  private readonly turnActivity = new Map<string, { repoKey: string; edited: Set<string>; read: Set<string> }>()
  private readonly pending = new Map<string, Map<string, PendingDelta>>()
  private flushTimer: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly store: ProjectWikiStore,
    private readonly flushDelayMs = 4_000
  ) {}

  observeToolItem(params: {
    repoKey: string
    conversationId: string
    roots: readonly string[]
    item: Extract<ChatItem, { kind: 'tool' }>
  }): void {
    if (params.item.status !== 'done') return
    let touched = false
    if (params.item.diffs.length > 0) {
      for (const diff of params.item.diffs) {
        const rel = toRepoRelative(diff.path, params.roots)
        if (!rel) continue
        this.recordTurnFile(params.conversationId, params.repoKey, rel, 'edit')
        if (this.markOnce(this.seenEdits, params.conversationId, `${params.repoKey}\0${rel}`)) {
          this.enqueue(params.repoKey, rel, 0, 1)
          touched = true
        }
      }
    } else if (EDIT_TOOL_NAMES.has(params.item.name)) {
      const raw = extractPathFromToolInput(params.item.input, params.item.title)
      const rel = raw ? toRepoRelative(raw, params.roots) : null
      if (rel) {
        this.recordTurnFile(params.conversationId, params.repoKey, rel, 'edit')
        if (this.markOnce(this.seenEdits, params.conversationId, `${params.repoKey}\0${rel}`)) {
          this.enqueue(params.repoKey, rel, 0, 1)
          touched = true
        }
      }
    }
    if (READ_TOOL_NAMES.has(params.item.name)) {
      const raw = extractPathFromToolInput(params.item.input, params.item.title)
      const rel = raw ? toRepoRelative(raw, params.roots) : null
      if (rel) {
        this.recordTurnFile(params.conversationId, params.repoKey, rel, 'read')
        if (this.markOnce(this.seenReads, params.conversationId, `${params.repoKey}\0${rel}`)) {
          this.enqueue(params.repoKey, rel, 1, 0)
          touched = true
        }
      }
    }
    if (touched) this.scheduleFlush()
  }

  takeTurnActivity(conversationId: string): WikiTurnActivity | null {
    const entry = this.turnActivity.get(conversationId)
    if (!entry) return null
    this.turnActivity.delete(conversationId)
    if (entry.edited.size === 0 && entry.read.size === 0) return null
    return { repoKey: entry.repoKey, edited: [...entry.edited], read: [...entry.read] }
  }

  private recordTurnFile(conversationId: string, repoKey: string, relPath: string, kind: 'read' | 'edit'): void {
    let entry = this.turnActivity.get(conversationId)
    if (!entry || entry.repoKey !== repoKey) {
      if (this.turnActivity.size > 400) {
        const oldest = this.turnActivity.keys().next().value
        if (oldest) this.turnActivity.delete(oldest)
      }
      entry = { repoKey, edited: new Set<string>(), read: new Set<string>() }
      this.turnActivity.set(conversationId, entry)
    }
    if (kind === 'edit') entry.edited.add(relPath)
    else entry.read.add(relPath)
  }

  recordModifiedFiles(repoKey: string, conversationId: string, relPaths: readonly string[]): void {
    let touched = false
    for (const raw of relPaths) {
      const rel = normalizeWikiRelPath(raw)
      if (!rel || !isTrackableSourceFile(rel)) continue
      if (this.markOnce(this.seenEdits, conversationId, `${repoKey}\0${rel}`)) {
        this.enqueue(repoKey, rel, 0, 1)
        touched = true
      }
    }
    if (touched) this.scheduleFlush()
  }

  dropConversation(conversationId: string): void {
    this.seenReads.delete(conversationId)
    this.seenEdits.delete(conversationId)
    this.turnActivity.delete(conversationId)
  }

  flushNow(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer)
      this.flushTimer = null
    }
    for (const [repoKey, map] of this.pending) {
      const entries = [...map.entries()].map(([relPath, delta]) => ({ relPath, ...delta }))
      if (entries.length > 0) {
        try {
          this.store.recordFileHits(repoKey, entries)
        } catch (error) {
          console.warn('[antumi-core] wiki file tracker flush failed', { repoKey, error: error instanceof Error ? error.message : String(error) })
        }
      }
    }
    this.pending.clear()
  }

  close(): void {
    this.flushNow()
    this.seenReads.clear()
    this.seenEdits.clear()
    this.turnActivity.clear()
  }

  private markOnce(map: Map<string, Set<string>>, conversationId: string, key: string): boolean {
    let set = map.get(conversationId)
    if (!set) {
      // Bound in-memory tracking map for long-lived cores.
      if (map.size > 400) {
        const oldest = map.keys().next().value
        if (oldest) map.delete(oldest)
      }
      set = new Set<string>()
      map.set(conversationId, set)
    }
    if (set.has(key)) return false
    set.add(key)
    return true
  }

  private enqueue(repoKey: string, relPath: string, readDelta: number, editDelta: number): void {
    let repoMap = this.pending.get(repoKey)
    if (!repoMap) {
      repoMap = new Map<string, PendingDelta>()
      this.pending.set(repoKey, repoMap)
    }
    const prev = repoMap.get(relPath) ?? { readDelta: 0, editDelta: 0 }
    repoMap.set(relPath, { readDelta: prev.readDelta + readDelta, editDelta: prev.editDelta + editDelta })
  }

  private scheduleFlush(): void {
    if (this.flushTimer) return
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null
      this.flushNow()
    }, this.flushDelayMs)
    this.flushTimer.unref()
  }
}

export function buildHeatCandidates(
  hits: readonly StoredFileHit[],
  reverseIndex: ReadonlyMap<string, WikiPageId>,
  populatedPages: ReadonlySet<WikiPageId>,
  thresholds?: { minReadSessions?: number; minHeatScore?: number }
): WikiHeatCandidate[] {
  const minSessions = thresholds?.minReadSessions ?? WIKI_HEAT_SESSION_THRESHOLD
  const minScore = thresholds?.minHeatScore ?? WIKI_HEAT_SCORE_THRESHOLD
  const byModule = new Map<string, { files: StoredFileHit[] }>()
  for (const hit of hits) {
    if (!isTrackableSourceFile(hit.relPath)) continue
    const dir = moduleDirOf(hit.relPath)
    const group = byModule.get(dir) ?? { files: [] }
    group.files.push(hit)
    byModule.set(dir, group)
  }
  const candidates: WikiHeatCandidate[] = []
  for (const [moduleDir, group] of byModule) {
    const sorted = [...group.files].sort((a, b) => b.score - a.score)
    const maxReads = sorted.reduce((acc, item) => Math.max(acc, item.readSessions), 0)
    const maxEdits = sorted.reduce((acc, item) => Math.max(acc, item.editSessions), 0)
    const totalScore = sorted.reduce((acc, item) => acc + item.score, 0)
    const lastHitAt = sorted.reduce((acc, item) => Math.max(acc, item.lastHitAt), 0)
    if (maxReads < minSessions && totalScore < minScore) continue
    const suggestedPageId = deriveModulePageId(moduleDir)
    const ownerCounts = new Map<WikiPageId, number>()
    for (const file of sorted) {
      const owner = reverseIndex.get(file.relPath)
      if (owner) ownerCounts.set(owner, (ownerCounts.get(owner) ?? 0) + 1)
    }
    let existingPageId: WikiPageId | null = null
    let bestCount = 0
    for (const [pageId, count] of ownerCounts) {
      if (count > bestCount) { existingPageId = pageId; bestCount = count }
    }
    if (existingPageId && populatedPages.has(existingPageId)) continue
    candidates.push({
      moduleDir,
      suggestedPageId,
      existingPageId,
      files: sorted.slice(0, 12).map((item) => item.relPath),
      readSessions: maxReads,
      editSessions: maxEdits,
      score: totalScore,
      lastHitAt
    })
  }
  return candidates.sort((a, b) => b.score - a.score).slice(0, 10)
}
