import { z } from 'zod'
import { AgentKind } from './agent'
import { normalizeRuleProjectKey } from './coding-rules'
import { ModelProviderId } from './model-provider-id'

export const WIKI_DENSITIES = ['compact', 'illustrated'] as const
export const WikiDensity = z.enum(WIKI_DENSITIES)
export type WikiDensity = z.infer<typeof WikiDensity>

export const WIKI_WRITE_POLICIES = ['draft', 'auto-fact'] as const
export const WikiWritePolicy = z.enum(WIKI_WRITE_POLICIES)
export type WikiWritePolicy = z.infer<typeof WikiWritePolicy>

export const WIKI_AUTO_MAINTAIN_MODES = ['off', 'on-edit', 'on-activity'] as const
export const WikiAutoMaintain = z.enum(WIKI_AUTO_MAINTAIN_MODES)
export type WikiAutoMaintain = z.infer<typeof WikiAutoMaintain>

export const DEFAULT_WIKI_AUTO_THRESHOLDS = {
  minEditedFiles: 1,
  minReadFilesPerTurn: 3,
  minReadSessions: 3,
  minHeatScore: 5
} as const

export const WikiAutoThresholds = z.object({
  minEditedFiles: z.number().int().min(1).max(20).catch(DEFAULT_WIKI_AUTO_THRESHOLDS.minEditedFiles),
  minReadFilesPerTurn: z.number().int().min(1).max(30).catch(DEFAULT_WIKI_AUTO_THRESHOLDS.minReadFilesPerTurn),
  minReadSessions: z.number().int().min(1).max(20).catch(DEFAULT_WIKI_AUTO_THRESHOLDS.minReadSessions),
  minHeatScore: z.number().int().min(2).max(50).catch(DEFAULT_WIKI_AUTO_THRESHOLDS.minHeatScore)
})
export type WikiAutoThresholds = z.infer<typeof WikiAutoThresholds>

export const WIKI_CATEGORIES = ['modules', 'flows', 'decisions'] as const
export const WikiCategory = z.enum(WIKI_CATEGORIES)
export type WikiCategory = z.infer<typeof WikiCategory>

export const WIKI_PAGE_STATUSES = ['empty', 'fresh', 'stale', 'archived'] as const
export const WikiPageStatus = z.enum(WIKI_PAGE_STATUSES)
export type WikiPageStatus = z.infer<typeof WikiPageStatus>

export const WIKI_ACCESS_LEVELS = ['none', 'read', 'propose'] as const
export const WikiAccess = z.enum(WIKI_ACCESS_LEVELS)
export type WikiAccess = z.infer<typeof WikiAccess>

export const WIKI_DRAFT_ORIGINS = ['git-diff', 'conversation', 'discussion', 'heat', 'manual', 'lint'] as const
export const WikiDraftOrigin = z.enum(WIKI_DRAFT_ORIGINS)
export type WikiDraftOrigin = z.infer<typeof WikiDraftOrigin>

export const WIKI_DRAFT_STATUSES = ['pending', 'accepted', 'rejected'] as const
export const WikiDraftStatus = z.enum(WIKI_DRAFT_STATUSES)
export type WikiDraftStatus = z.infer<typeof WikiDraftStatus>

export const WIKI_TOOL_KINDS = ['index', 'read', 'propose'] as const
export type WikiToolKind = (typeof WIKI_TOOL_KINDS)[number]
export const wikiToolName = (kind: WikiToolKind): `wiki_${WikiToolKind}` => `wiki_${kind}`

export const WIKI_MAX_PAGES_DEFAULT = 40
export const WIKI_MAX_SOURCES_PER_PAGE = 30
export const WIKI_MAX_READS_PER_TURN = 3
// Soft target lengths suggested to the summary model (not hard rejections).
export const WIKI_COMPACT_TARGET_CHARS = 2_400
export const WIKI_ILLUSTRATED_TARGET_CHARS = 4_000
export const WIKI_HEAT_SESSION_THRESHOLD = 3
export const WIKI_HEAT_SCORE_THRESHOLD = 5

export const WIKI_ERROR_CATEGORIES = [
  'model-unsupported',
  'tool-blocked',
  'timeout',
  'invalid-output',
  'secret-blocked',
  'validation-failed',
  'model-failed'
] as const
export const WikiErrorCategory = z.enum(WIKI_ERROR_CATEGORIES)
export type WikiErrorCategory = z.infer<typeof WikiErrorCategory>

export const WikiLastError = z.object({
  category: WikiErrorCategory,
  message: z.string(),
  action: z.string().nullable().default(null),
  at: z.number().int().nonnegative()
})
export type WikiLastError = z.infer<typeof WikiLastError>

export const WikiPageId = z.string().regex(/^(modules|flows|decisions)\/[a-z0-9][a-z0-9-]{0,79}$/)
export type WikiPageId = z.infer<typeof WikiPageId>

export const WikiModelChoice = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('auto') }),
  z.object({ mode: z.literal('provider'), providerId: ModelProviderId, model: z.string().trim().min(1).max(200) }),
  z.object({ mode: z.literal('agent'), agent: AgentKind, model: z.string().trim().min(1).max(200).optional() })
])
export type WikiModelChoice = z.infer<typeof WikiModelChoice>

export const DEFAULT_WIKI_GLOBAL_SETTINGS = {
  defaultModel: { mode: 'auto' as const },
  defaultDensity: 'compact' as const,
  defaultWritePolicy: 'draft' as const,
  defaultAutoMaintain: 'on-edit' as const,
  autoThresholds: { ...DEFAULT_WIKI_AUTO_THRESHOLDS },
  maxPagesPerProject: WIKI_MAX_PAGES_DEFAULT
}

export const WikiGlobalSettings = z.object({
  defaultModel: WikiModelChoice.catch(DEFAULT_WIKI_GLOBAL_SETTINGS.defaultModel),
  defaultDensity: WikiDensity.catch(DEFAULT_WIKI_GLOBAL_SETTINGS.defaultDensity),
  defaultWritePolicy: WikiWritePolicy.catch(DEFAULT_WIKI_GLOBAL_SETTINGS.defaultWritePolicy),
  defaultAutoMaintain: WikiAutoMaintain.catch(DEFAULT_WIKI_GLOBAL_SETTINGS.defaultAutoMaintain),
  autoThresholds: WikiAutoThresholds.catch(DEFAULT_WIKI_GLOBAL_SETTINGS.autoThresholds),
  maxPagesPerProject: z.number().int().min(10).max(80).catch(DEFAULT_WIKI_GLOBAL_SETTINGS.maxPagesPerProject)
})
export type WikiGlobalSettings = z.infer<typeof WikiGlobalSettings>

export const WikiProjectSettings = z.object({
  repoKey: z.string().min(1),
  projectPath: z.string().min(1),
  enabled: z.boolean(),
  model: WikiModelChoice.nullable(),
  density: WikiDensity.nullable(),
  writePolicy: WikiWritePolicy.nullable(),
  autoMaintain: WikiAutoMaintain.nullable().default(null),
  pageCount: z.number().int().nonnegative().default(0),
  freshCount: z.number().int().nonnegative().default(0),
  staleCount: z.number().int().nonnegative().default(0),
  pendingDraftCount: z.number().int().nonnegative().default(0),
  lastError: WikiLastError.nullable().default(null),
  updatedAt: z.number().int().nonnegative()
})
export type WikiProjectSettings = z.infer<typeof WikiProjectSettings>

export const WikiPageMeta = z.object({
  repoKey: z.string().min(1),
  pageId: WikiPageId,
  category: WikiCategory,
  title: z.string().trim().min(1).max(120),
  summary: z.string().trim().min(1).max(240),
  sources: z.array(z.string().min(1)).max(WIKI_MAX_SOURCES_PER_PAGE),
  lastVerifiedCommit: z.string().nullable(),
  density: WikiDensity,
  status: WikiPageStatus,
  charCount: z.number().int().nonnegative(),
  readCount: z.number().int().nonnegative().default(0),
  lastReadAt: z.number().int().nonnegative().nullable().default(null),
  updatedAt: z.number().int().nonnegative()
})
export type WikiPageMeta = z.infer<typeof WikiPageMeta>

export const WikiIndexEntry = WikiPageMeta.extend({
  changedSources: z.array(z.string()).default([]),
  unverifiedSources: z.array(z.string()).default([])
})
export type WikiIndexEntry = z.infer<typeof WikiIndexEntry>

export const WikiIndexResult = z.object({
  repoKey: z.string(),
  projectPath: z.string(),
  storageDir: z.string(),
  headCommit: z.string().nullable(),
  entries: z.array(WikiIndexEntry),
  // Times an agent asked for the catalog, and when it last did.
  indexReadCount: z.number().int().nonnegative().default(0),
  lastIndexReadAt: z.number().int().nonnegative().nullable().default(null)
})
export type WikiIndexResult = z.infer<typeof WikiIndexResult>

export const WikiReadResult = z.object({
  page: WikiIndexEntry,
  markdown: z.string(),
  agentMarkdown: z.string(),
  staleWarning: z.string().nullable()
})
export type WikiReadResult = z.infer<typeof WikiReadResult>

export const WikiDraft = z.object({
  id: z.string().uuid(),
  repoKey: z.string().min(1),
  projectPath: z.string().min(1),
  targetPageId: WikiPageId,
  action: z.enum(['create', 'update']),
  origin: WikiDraftOrigin,
  sourceConversationId: z.string().nullable(),
  tainted: z.boolean(),
  modelUsed: z.string().nullable(),
  density: WikiDensity,
  title: z.string().trim().min(1).max(120),
  summary: z.string().trim().min(1).max(240),
  sources: z.array(z.string().min(1)).max(WIKI_MAX_SOURCES_PER_PAGE),
  baseCommit: z.string().nullable(),
  previousMarkdown: z.string().nullable(),
  proposedMarkdown: z.string(),
  changedSections: z.array(z.string()).default([]),
  status: WikiDraftStatus,
  createdAt: z.number().int().nonnegative()
})
export type WikiDraft = z.infer<typeof WikiDraft>

export const WikiHeatCandidate = z.object({
  moduleDir: z.string(),
  suggestedPageId: WikiPageId,
  existingPageId: WikiPageId.nullable(),
  files: z.array(z.string()),
  readSessions: z.number().int().nonnegative(),
  editSessions: z.number().int().nonnegative(),
  score: z.number().int().nonnegative(),
  lastHitAt: z.number().int().nonnegative()
})
export type WikiHeatCandidate = z.infer<typeof WikiHeatCandidate>

export const WikiStats = z.object({
  repoKey: z.string(),
  totalPages: z.number().int().nonnegative(),
  populatedPages: z.number().int().nonnegative(),
  stalePages: z.number().int().nonnegative(),
  pendingDrafts: z.number().int().nonnegative(),
  acceptedDrafts: z.number().int().nonnegative(),
  rejectedDrafts: z.number().int().nonnegative(),
  totalReads: z.number().int().nonnegative(),
  staleReads: z.number().int().nonnegative(),
  sessionsWithReads: z.number().int().nonnegative(),
  heatCandidates: z.array(WikiHeatCandidate)
})
export type WikiStats = z.infer<typeof WikiStats>

export const WikiLintIssue = z.object({
  pageId: WikiPageId,
  kind: z.enum(['missing-source', 'all-sources-missing', 'stale', 'over-limit', 'missing-section']),
  detail: z.string()
})
export type WikiLintIssue = z.infer<typeof WikiLintIssue>

export const WikiLintReport = z.object({
  repoKey: z.string(),
  checkedPages: z.number().int().nonnegative(),
  issues: z.array(WikiLintIssue),
  addedPages: z.number().int().nonnegative().default(0),
  addedFiles: z.number().int().nonnegative().default(0),
  checkedAt: z.number().int().nonnegative()
})
export type WikiLintReport = z.infer<typeof WikiLintReport>

export const WikiJobState = z.object({
  repoKey: z.string(),
  running: z.boolean(),
  action: z.string().nullable(),
  startedAt: z.number().int().nonnegative().nullable(),
  lastError: z.string().nullable(),
  lastErrorDetail: WikiLastError.nullable().optional()
})
export type WikiJobState = z.infer<typeof WikiJobState>

export const WikiScope = z.object({
  access: WikiAccess,
  repoKey: z.string().nullable(),
  projectPath: z.string().nullable(),
  populatedPages: z.number().int().nonnegative()
})
export type WikiScope = z.infer<typeof WikiScope>

export function normalizeWikiRepoKey(canonicalPath: string): string {
  return normalizeRuleProjectKey(canonicalPath)
}

// Normalizes a repository-relative file path to POSIX form and rejects traversal or absolute paths.
export function normalizeWikiRelPath(raw: string): string | null {
  const cleaned = raw.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '')
  if (!cleaned || cleaned.startsWith('/') || /^[a-zA-Z]:\//.test(cleaned)) return null
  const parts = cleaned.split('/')
  if (parts.some((part) => !part || part === '.' || part === '..')) return null
  return parts.join('/')
}

// Deterministic 8-hex FNV-1a hash used to disambiguate non-ASCII (e.g. Chinese) folder or decision names.
function shortStableHash(input: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

export function deriveModulePageId(relDir: string): WikiPageId {
  const cleaned = relDir.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  const hasNonAscii = /[^\x20-\x7e]/.test(cleaned)
  const rawSlug = (cleaned || 'root')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, hasNonAscii ? 60 : 72)
  const base = rawSlug && /^[a-z0-9]/.test(rawSlug) ? rawSlug : (hasNonAscii ? 'module' : 'module-root')
  const slug = hasNonAscii ? `${base}-${shortStableHash(cleaned)}` : base
  return `modules/${slug}`
}

export function deriveDecisionPageId(title: string, fallback = 'decision'): WikiPageId {
  const trimmed = title.trim()
  const hasNonAscii = /[^\x20-\x7e]/.test(trimmed)
  const ascii = trimmed
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, hasNonAscii ? 50 : 60)
  const base = ascii && /^[a-z0-9]/.test(ascii) ? ascii : fallback
  const slug = hasNonAscii && trimmed ? `${base}-${shortStableHash(trimmed)}` : base
  return `decisions/${slug}`
}

export type WikiPageTargetResolution =
  | { action: 'update'; pageId: WikiPageId; overlapRatio: number }
  | { action: 'create'; suggestedPageId: WikiPageId; overlapRatio: number }

// Checks the reverse source index first: when >= 50% of files already belong to an existing page,
// locks updates to that page instead of letting sessions spawn duplicate topic pages.
export function resolveTargetWikiPage(
  relPaths: readonly string[],
  reverseIndex: ReadonlyMap<string, WikiPageId>,
  fallbackDir = 'root'
): WikiPageTargetResolution {
  const normalized = [...new Set(relPaths.map(normalizeWikiRelPath).filter((item): item is string => item !== null))]
  if (normalized.length === 0) {
    return { action: 'create', suggestedPageId: deriveModulePageId(fallbackDir), overlapRatio: 0 }
  }
  const counts = new Map<WikiPageId, number>()
  for (const rel of normalized) {
    const owner = reverseIndex.get(rel)
    if (owner) counts.set(owner, (counts.get(owner) ?? 0) + 1)
  }
  let bestPage: WikiPageId | null = null
  let bestCount = 0
  for (const [pageId, count] of counts) {
    if (count > bestCount || (count === bestCount && bestPage !== null && pageId < bestPage)) {
      bestPage = pageId
      bestCount = count
    }
  }
  const ratio = bestCount / normalized.length
  if (bestPage && ratio >= 0.5) {
    return { action: 'update', pageId: bestPage, overlapRatio: ratio }
  }
  const firstDir = normalized[0]!.includes('/') ? normalized[0]!.slice(0, normalized[0]!.lastIndexOf('/')) : fallbackDir
  return { action: 'create', suggestedPageId: deriveModulePageId(firstDir), overlapRatio: ratio }
}

export type ParsedWikiFrontmatter = {
  title?: string
  summary?: string
  sources: string[]
  lastVerifiedCommit?: string | null
  density?: WikiDensity
  body: string
}

export function parseWikiFrontmatter(raw: string): ParsedWikiFrontmatter {
  const text = raw.replace(/\r\n/g, '\n')
  if (!text.startsWith('---\n')) return { sources: [], body: text.trim() }
  const end = text.indexOf('\n---\n', 4)
  if (end === -1) return { sources: [], body: text.trim() }
  const header = text.slice(4, end)
  const body = text.slice(end + 5).trim()
  let title: string | undefined
  let summary: string | undefined
  let lastVerifiedCommit: string | null | undefined
  let density: WikiDensity | undefined
  const sources: string[] = []
  let inSources = false
  for (const line of header.split('\n')) {
    if (inSources) {
      const item = /^\s*-\s+(.+)$/.exec(line)
      if (item) {
        const cleaned = normalizeWikiRelPath(item[1]!.replace(/^['"]|['"]$/g, ''))
        if (cleaned) sources.push(cleaned)
        continue
      }
      inSources = false
    }
    const kv = /^([a-zA-Z0-9_]+):\s*(.*)$/.exec(line)
    if (!kv) continue
    const key = kv[1]!
    const value = kv[2]!.trim().replace(/^['"]|['"]$/g, '')
    if (key === 'title' && value) title = value
    else if (key === 'summary' && value) summary = value
    else if (key === 'last_verified_commit') lastVerifiedCommit = !value || value === 'null' ? null : value
    else if (key === 'density') {
      const parsed = WikiDensity.safeParse(value)
      if (parsed.success) density = parsed.data
    } else if (key === 'sources') {
      inSources = true
    }
  }
  return {
    ...(title ? { title } : {}),
    ...(summary ? { summary } : {}),
    sources,
    ...(lastVerifiedCommit !== undefined ? { lastVerifiedCommit } : {}),
    ...(density ? { density } : {}),
    body
  }
}

function yamlScalar(value: string): string {
  return JSON.stringify(value.replace(/\r?\n/g, ' ').trim())
}

export function renderWikiMarkdown(meta: Pick<WikiPageMeta, 'title' | 'summary' | 'sources' | 'lastVerifiedCommit' | 'density' | 'updatedAt'>, body: string): string {
  const sourceLines = meta.sources.length > 0
    ? ['sources:', ...meta.sources.map((src) => `  - ${yamlScalar(src)}`)]
    : ['sources: []']
  const frontmatter = [
    '---',
    `title: ${yamlScalar(meta.title)}`,
    `summary: ${yamlScalar(meta.summary)}`,
    ...sourceLines,
    `last_verified_commit: ${meta.lastVerifiedCommit ? yamlScalar(meta.lastVerifiedCommit) : 'null'}`,
    `density: ${meta.density}`,
    `updated_at: ${meta.updatedAt}`,
    '---'
  ].join('\n')
  return `${frontmatter}\n\n${body.trim()}\n`
}

export type WikiSection = { heading: string; key: string; content: string }

function sectionKey(heading: string): string {
  const numbered = /^##\s+(\d+)(?:[.、:：)\]]|\s+)/.exec(heading.trim())
  if (numbered) return numbered[1]!
  return heading.trim().toLowerCase()
}

export function parseWikiSections(body: string): { preamble: string; sections: WikiSection[] } {
  const lines = body.replace(/\r\n/g, '\n').split('\n')
  const preambleLines: string[] = []
  const sections: WikiSection[] = []
  let current: { heading: string; key: string; lines: string[] } | null = null
  let inFence = false
  for (const line of lines) {
    if (/^\s*```/.test(line)) inFence = !inFence
    if (!inFence && /^##\s+/.test(line)) {
      if (current) sections.push({ heading: current.heading, key: current.key, content: current.lines.join('\n').trim() })
      current = { heading: line.trim(), key: sectionKey(line), lines: [] }
      continue
    }
    if (current) current.lines.push(line)
    else preambleLines.push(line)
  }
  if (current) sections.push({ heading: current.heading, key: current.key, content: current.lines.join('\n').trim() })
  return { preamble: preambleLines.join('\n').trim(), sections }
}

export function applyWikiSectionPatches(
  existingBody: string,
  patches: ReadonlyArray<{ heading: string; content: string }>
): { body: string; changedSections: string[] } {
  const parsed = parseWikiSections(existingBody)
  const sections = [...parsed.sections]
  const changedSections: string[] = []
  for (const patch of patches) {
    const heading = patch.heading.trim().startsWith('## ') ? patch.heading.trim() : `## ${patch.heading.trim()}`
    const key = sectionKey(heading)
    const idx = sections.findIndex((each) => each.key === key)
    const nextContent = patch.content.trim()
    if (idx >= 0) {
      sections[idx] = { heading, key, content: nextContent }
    } else {
      sections.push({ heading, key, content: nextContent })
    }
    changedSections.push(heading.replace(/^##\s+/, ''))
  }
  sections.sort((a, b) => {
    const na = /^\d+$/.test(a.key) ? Number(a.key) : 99
    const nb = /^\d+$/.test(b.key) ? Number(b.key) : 99
    return na - nb
  })
  const parts: string[] = []
  if (parsed.preamble) parts.push(parsed.preamble)
  for (const sec of sections) parts.push(`${sec.heading}\n\n${sec.content}`)
  return { body: parts.join('\n\n').trim(), changedSections }
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// Ensures known source paths and basenames sit in standalone Markdown inline code spans (`path/to/file.ts`),
// so ChatMarkdown renders them as clickable file links even if a model drops backticks or merges files in one span.
export function ensureWikiFileCodeSpans(markdown: string, sources: readonly string[]): string {
  if (!markdown || sources.length === 0) return markdown
  const known = new Set<string>()
  for (const raw of sources) {
    const normalized = normalizeWikiRelPath(raw)
    if (!normalized) continue
    known.add(normalized)
    const slash = normalized.lastIndexOf('/')
    const base = slash >= 0 ? normalized.slice(slash + 1) : normalized
    if (base.includes('.') && !base.startsWith('.')) known.add(base)
  }
  if (known.size === 0) return markdown

  const tokens = [...known].sort((a, b) => b.length - a.length)
  const barePattern = new RegExp(
    `(?<![A-Za-z0-9_./\\\\-])(?:${tokens.map(escapeRegExp).join('|')})(?![A-Za-z0-9_/\\\\-]|\\.[A-Za-z0-9_])`,
    'g'
  )
  const segmentPattern = /(`[^`\n]+`|\[[^\]\n]*\]\([^)\n]*\))/g
  const rewritePlain = (plain: string): string => plain.replace(barePattern, (match) => `\`${match}\``)

  const rewriteLine = (line: string): string => {
    if (/^\s*#{1,6}\s+/.test(line)) return line
    let out = ''
    let lastIndex = 0
    for (const match of line.matchAll(segmentPattern)) {
      const idx = match.index ?? 0
      if (idx > lastIndex) out += rewritePlain(line.slice(lastIndex, idx))
      const seg = match[0]
      if (seg.startsWith('`') && seg.endsWith('`')) {
        const inner = seg.slice(1, -1)
        if (inner.includes(' / ')) {
          const parts = inner.split(/\s+\/\s+/)
          if (parts.length > 1 && parts.every((part) => known.has(part.trim()))) {
            out += parts.map((part) => `\`${part.trim()}\``).join(' / ')
          } else {
            out += seg
          }
        } else {
          out += seg
        }
      } else {
        out += seg
      }
      lastIndex = idx + seg.length
    }
    if (lastIndex < line.length) out += rewritePlain(line.slice(lastIndex))
    return out
  }

  let inFence = false
  return markdown
    .split('\n')
    .map((line) => {
      if (/^\s*```/.test(line)) {
        inFence = !inFence
        return line
      }
      if (inFence) return line
      return rewriteLine(line)
    })
    .join('\n')
}

// 0-token stripping for AI consumption: drops human-only section 0 (background & Mermaid diagram)
// and fenced mermaid blocks on illustrated pages so agents only spend tokens on dense facts.
export function stripWikiForAgent(body: string, density: WikiDensity, includeIllustration = false): string {
  if (includeIllustration || density === 'compact') return body.trim()
  const { preamble, sections } = parseWikiSections(body)
  const kept = sections
    .filter((section) => section.key !== '0')
    .map((section) => ({
      ...section,
      content: section.content.replace(/```mermaid[\s\S]*?```/gi, '').replace(/\n{3,}/g, '\n\n').trim()
    }))
    .filter((section) => section.content.length > 0)
  const parts: string[] = []
  if (preamble) parts.push(preamble)
  for (const sec of kept) parts.push(`${sec.heading}\n\n${sec.content}`)
  return parts.join('\n\n').trim()
}

export function wikiTargetCharsFor(density: WikiDensity): number {
  return density === 'illustrated' ? WIKI_ILLUSTRATED_TARGET_CHARS : WIKI_COMPACT_TARGET_CHARS
}

// Classifies any Wiki maintenance failure into a clear category so users immediately see whether
// the issue is model incompatibility, tool invocation during driverQuick, timeout, bad JSON, etc.
export function classifyWikiError(error: unknown): { category: WikiErrorCategory; message: string } {
  const reason = typeof error === 'object' && error !== null && 'reason' in error && typeof error.reason === 'string'
    ? error.reason
    : ''
  const raw = (error instanceof Error ? error.message : String(error ?? '')).trim()
  const lower = `${reason} ${raw}`.toLowerCase()

  if (
    reason === 'quick-unsupported' ||
    reason === 'model-provider-unavailable' ||
    reason === 'model-provider-agent-unsupported' ||
    lower.includes('takes no one-off requests') ||
    lower.includes('暂不支持后台单次汇总') ||
    lower.includes('没有可用于项目 wiki 汇总的模型')
  ) {
    const clean = raw.startsWith('【') ? raw : `【模型不支持】${raw || '所选模型不支持后台单次汇总，请切换到直连模型服务商或支持单次请求的 Agent。'}`
    return { category: 'model-unsupported', message: clean }
  }

  if (lower.includes('called a tool')) {
    const toolMatch = /called a tool:\s*([^\n]+)/i.exec(raw)
    const tool = toolMatch?.[1]?.trim()
    const detail = tool ? `（尝试调用 ${tool}）` : ''
    return {
      category: 'tool-blocked',
      message: `【模型尝试调工具被中止】所选 Agent 在无工具后台汇总时尝试调用外部工具${detail}而被中止；建议重试或在「设置」中改选直连模型服务商。`
    }
  }

  if (
    reason === 'quick-timeout' ||
    lower.includes('timed out') ||
    lower.includes('timeout') ||
    lower.includes('etimedout') ||
    lower.includes('took too long') ||
    raw.includes('秒内没有回应')
  ) {
    return {
      category: 'timeout',
      message: `【请求超时】汇总模型长时间未返回结果${raw ? `（${raw}）` : ''}；建议换响应更快的模型后重试。`
    }
  }

  if (reason === 'wiki-invalid-output') {
    const clean = raw.startsWith('【') ? raw : `【输出格式不符】${raw || '模型未按规定的 Wiki 章节格式输出，建议重试或切换更稳定的汇总模型。'}`
    return { category: 'invalid-output', message: clean }
  }

  if (reason === 'wiki-secret-detected') {
    const clean = raw.startsWith('【') ? raw : `【敏感信息拦截】${raw || '生成内容包含疑似密钥或令牌，已拒绝落盘。'}`
    return { category: 'secret-blocked', message: clean }
  }

  if (
    reason === 'wiki-validation-failed' ||
    reason === 'wiki-no-valid-sources' ||
    reason === 'wiki-page-limit'
  ) {
    const clean = raw.startsWith('【') ? raw : `【质检未通过】${raw}`
    return { category: 'validation-failed', message: clean }
  }

  const clean = raw.startsWith('【') ? raw : `【模型调用失败】${raw || '后台汇总请求异常，请检查模型配置或网络状态。'}`
  return { category: 'model-failed', message: clean }
}

export type WikiValidationOutcome =
  | { ok: true; warnings: string[] }
  | { ok: false; errors: string[]; warnings: string[] }

const REQUIRED_SECTION_KEYS = ['1', '2', '3', '4'] as const

export function validateWikiBody(params: {
  body: string
  density: WikiDensity
  sources: readonly string[]
  existingPaths?: ReadonlySet<string>
  requireTemplate?: boolean
}): WikiValidationOutcome {
  const errors: string[] = []
  const warnings: string[] = []
  const trimmed = params.body.trim()
  if (!trimmed) errors.push('文档正文不能为空')
  const target = wikiTargetCharsFor(params.density)
  if (trimmed.length > target) {
    warnings.push(`正文字数 ${trimmed.length} 超过当前档位建议篇幅 ${target} 字，可直接保留或点击「AI 精简优化」压缩`)
  }
  if (params.requireTemplate !== false) {
    const { sections } = parseWikiSections(trimmed)
    const keys = new Set(sections.map((each) => each.key))
    for (const required of REQUIRED_SECTION_KEYS) {
      if (!keys.has(required)) errors.push(`缺少必填章节 ## ${required}.`)
    }
  }
  if (params.existingPaths) {
    for (const src of params.sources) {
      const normalized = normalizeWikiRelPath(src)
      if (!normalized || !params.existingPaths.has(normalized)) {
        errors.push(`关联源码路径不存在：${src}`)
      }
    }
  }
  return errors.length === 0 ? { ok: true, warnings } : { ok: false, errors, warnings }
}

export const WIKI_START_NOTE_MAX_PAGES = 15
const WIKI_START_NOTE_TITLE_CHARS = 16

const WIKI_START_NOTE_PREFIX = '本项目配有本地项目 Wiki（通过 Antumi MCP 工具 wiki_index / wiki_read 按需查阅）。'

// Short progressive-disclosure hint listing the pages already written, so an agent can go straight to
// wiki_read instead of opening source files blind. Only the routing rule lives here: the per-turn read
// cap is enforced by the tool, and the stale warning is repeated in wiki_read's result when it matters.
// Frozen once per stage so the prompt cache stays intact.
export function buildWikiStartNote(
  canPropose: boolean,
  hasPopulatedPages = true,
  populatedPages: ReadonlyArray<{ pageId: WikiPageId; title: string }> = []
): string {
  if (!hasPopulatedPages && canPropose) {
    return `${WIKI_START_NOTE_PREFIX}当前尚无已整理页面，暂无需调用 wiki_index/wiki_read；读完某模块源码后，应调用 wiki_propose 回写该模块的首批草稿，这属于本职工作，无需用户另行要求。`
  }
  let note =
    `${WIKI_START_NOTE_PREFIX}` +
    '问技术栈、架构、模块职责、文件位置或历史约束时优先查 Wiki：下方页面命中就直接 wiki_read，否则先 wiki_index；fresh 页可直接用于回答概览问题。' +
    '改代码或排查 Bug 时 Wiki 只用于定位，动手前以及遇到 stale 页时必须核对源码，冲突以源码为准。' +
    '单文件小修直接读改源码。'
  if (canPropose) note += '改完代码或读完某模块源码后，若其页面缺失、为空或与源码不符，应调用 wiki_propose 回写，这属于本职工作，无需用户另行要求；一致时不必调用。'
  const listed = populatedPages.slice(0, WIKI_START_NOTE_MAX_PAGES)
  if (listed.length > 0) {
    const items = listed
      .map((page) => `${page.pageId}(${page.title.length > WIKI_START_NOTE_TITLE_CHARS ? `${page.title.slice(0, WIKI_START_NOTE_TITLE_CHARS)}…` : page.title})`)
      .join('、')
    const rest = populatedPages.length > listed.length ? `等共 ${populatedPages.length} 页` : ''
    note += `已整理页面：${items}${rest}。`
  }
  return note
}

export function isWikiStartNoteParagraph(paragraph: string): boolean {
  return paragraph.startsWith(WIKI_START_NOTE_PREFIX)
}

export function renderEmptyModuleTemplate(moduleDir: string, sampleFiles: readonly string[], density: WikiDensity): string {
  const fileRows = sampleFiles.length > 0
    ? sampleFiles.slice(0, 8).map((file) => `| \`${file}\` | 待补充职责 |`).join('\n')
    : `| \`${moduleDir}\` | 待补充职责 |`
  const base = [
    '## 1. 职责与边界',
    '',
    `- 模块路径：\`${moduleDir}\`（尚未整理，等待按需汇总或手动补充）。`,
    '',
    '## 2. 关键文件表',
    '',
    '| 相对路径 | 职责 |',
    '|---|---|',
    fileRows,
    '',
    '## 3. 核心流程与状态流转',
    '',
    '- 待整理。',
    '',
    '## 4. 隐性约束与踩坑记录',
    '',
    '- 待整理。'
  ].join('\n')
  if (density === 'illustrated') {
    return ['## 0. 背景与结构图', '', '- 尚未生成结构图，刷新本页后自动补充。', '', base].join('\n')
  }
  return base
}
