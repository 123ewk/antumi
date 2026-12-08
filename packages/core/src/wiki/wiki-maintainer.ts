import { execFile } from 'node:child_process'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import {
  applyWikiSectionPatches,
  classifyWikiError,
  ensureWikiFileCodeSpans,
  normalizeWikiRelPath,
  parseWikiFrontmatter,
  parseWikiSections,
  resolveTargetWikiPage,
  validateWikiBody,
  wikiTargetCharsFor,
  type WikiDensity,
  type WikiDraft,
  type WikiDraftOrigin,
  type WikiJobState,
  type WikiLastError,
  type WikiModelChoice,
  type WikiPageId,
  type WikiWritePolicy
} from '@antumi/protocol'
import { redact } from '../channel-output'
import { Rejection } from '../rejection'
import type { ProjectWikiStore } from './wiki-store'

const execFileAsync = promisify(execFile)
const MAX_DIFF_CHARS = 14_000
const MAX_TOTAL_EXCERPT_CHARS = 24_000
const MAX_SINGLE_FILE_EXCERPT_CHARS = 2_800
const MIN_SINGLE_FILE_EXCERPT_CHARS = 900
const MAX_SOURCE_EXCERPTS = 20
const MAX_TITLE_CHARS = 120
const MAX_SUMMARY_CHARS = 240
const MAX_SECTION_CONTENT_CHARS = 100_000
const MAX_MODEL_SECTIONS = 12

const CANONICAL_SECTION_TITLES: Readonly<Record<string, string>> = {
  '背景与结构图': '## 0. 背景与结构图',
  '职责与边界': '## 1. 职责与边界',
  '关键文件表': '## 2. 关键文件表',
  '核心流程与状态流转': '## 3. 核心流程与状态流转',
  '隐性约束与踩坑记录': '## 4. 隐性约束与踩坑记录'
}

const RawModelPatchResponse = z.object({
  title: z.string().optional(),
  summary: z.string().optional(),
  sections: z.array(z.object({
    heading: z.string(),
    content: z.string()
  })).min(1)
})

export type ParsedWikiModelReply =
  | {
      ok: true
      format: 'markdown' | 'json'
      title?: string
      summary?: string
      sections: Array<{ heading: string; content: string }>
    }
  | {
      ok: false
      reason: 'empty' | 'json-truncated' | 'json-syntax' | 'no-sections' | 'no-change'
      detail: string
    }

export type WikiModelRunner = (choice: WikiModelChoice, prompt: string) => Promise<{ text: string; model: string | null }>

export type WikiMaintainerDeps = {
  store: ProjectWikiStore
  runModel: WikiModelRunner
  onJobChanged: (state: WikiJobState) => void
  onChanged: (repoKey: string) => void
  onDraftsChanged: (repoKey: string) => void
  gitHead: (projectPath: string) => Promise<string | null>
  epochOf?: (repoKey: string) => number
  isStillActive?: (repoKey: string, epoch: number) => boolean
  now?: () => number
}

export type WikiMaintenanceRequest = {
  repoKey: string
  projectPath: string
  targetPageId?: WikiPageId
  files: readonly string[]
  origin: WikiDraftOrigin
  sourceConversationId: string | null
  tainted: boolean
  contextNote?: string
  titleHint?: string
  density: WikiDensity
  writePolicy: WikiWritePolicy
  modelChoice: WikiModelChoice
  maxPages: number
  // When true, compresses an existing draft/page toward target density while preserving facts/paths.
  condense?: boolean
  replaceDraftId?: string
  overrideBody?: string
  // When true, skips execution inside the single-writer queue if targetPageId already has a pending draft.
  skipIfPendingDraft?: boolean
}

export type WikiMaintenanceOutcome = {
  targetPageId: WikiPageId
  draft: WikiDraft | null
  autoCommitted: boolean
}

function clipMeta(value: unknown, maxLen: number): string | undefined {
  if (typeof value !== 'string') return undefined
  let cleaned = value.replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim()
  if (
    (cleaned.startsWith('**') && cleaned.endsWith('**')) ||
    (cleaned.startsWith('`') && cleaned.endsWith('`')) ||
    (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
    (cleaned.startsWith('\'') && cleaned.endsWith('\''))
  ) {
    cleaned = cleaned.replace(/^(\*\*|`|"|')+|(\*\*|`|"|')+$/g, '').trim()
  }
  if (!cleaned) return undefined
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen).trimEnd() : cleaned
}

// The classified message cannot tell a wrong heading style from a prose refusal, so log.md keeps a short
// redacted head of the reply that failed; the full reply is never persisted.
const FAILED_REPLY_HEAD_CHARS = 300

function failedReplyHead(text: string | null): string {
  if (!text || !text.trim()) return '；模型回复为空'
  const head = redact(text).text.replace(/\s+/g, ' ').trim().slice(0, FAILED_REPLY_HEAD_CHARS)
  return `；模型回复开头：${head}`
}

function normalizeSectionHeading(rawHeading: string): string {
  const stripped = rawHeading.trim().replace(/^#{1,6}\s*/, '').trim()
  if (!stripped) return ''
  const canonical = CANONICAL_SECTION_TITLES[stripped]
  if (canonical) return canonical
  const numbered = /^([0-9])\s*(?:[.、:：)\]]\s*|\s+)(.+)$/.exec(stripped)
  if (numbered) return `## ${numbered[1]!}. ${numbered[2]!.trim()}`
  return `## ${stripped}`
}

// Best-effort deterministic cleanup for common LLM JSON slips:
// unescaped newlines/tabs inside strings, stray backslashes (e.g. Windows paths), and trailing commas.
function repairMinorJson(input: string): string {
  let out = ''
  let inString = false
  let i = 0
  while (i < input.length) {
    const ch = input[i]!
    if (inString) {
      if (ch === '\\') {
        const next = input[i + 1]
        if (next === undefined) {
          out += '\\\\'
          i++
          continue
        }
        const validSimple = next === '"' || next === '\\' || next === '/' || next === 'b' || next === 'f' || next === 'n' || next === 'r' || next === 't'
        const validUnicode = next === 'u' && /^[0-9a-fA-F]{4}$/.test(input.slice(i + 2, i + 6))
        if (validSimple || validUnicode) {
          out += ch + next
          i += 2
        } else {
          out += '\\\\'
          i++
        }
        continue
      }
      if (ch === '"') {
        inString = false
        out += ch
        i++
        continue
      }
      if (ch === '\n') {
        out += '\\n'
        i++
        continue
      }
      if (ch === '\r') {
        i++
        continue
      }
      if (ch === '\t') {
        out += '\\t'
        i++
        continue
      }
      out += ch
      i++
      continue
    }

    if (ch === '"') {
      inString = true
      out += ch
      i++
      continue
    }
    if (ch === ',') {
      let j = i + 1
      while (j < input.length && /\s/.test(input[j]!)) j++
      if (input[j] === '}' || input[j] === ']') {
        i++
        continue
      }
    }
    out += ch
    i++
  }
  return out
}

// Uses string-aware brace matching instead of non-greedy fence regex so inner ```mermaid / ```ts
// code blocks inside JSON string values never truncate the outer JSON object.
function extractBalancedJsonCandidates(raw: string): { candidates: string[]; sawUnclosedBrace: boolean } {
  const candidates: string[] = []
  let inString = false
  let escape = false
  let depth = 0
  let start = -1

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!
    if (inString) {
      if (escape) {
        escape = false
      } else if (ch === '\\') {
        escape = true
      } else if (ch === '"') {
        inString = false
      }
      continue
    }
    if (ch === '"') {
      if (depth > 0) inString = true
      continue
    }
    if (ch === '{') {
      if (depth === 0) start = i
      depth++
    } else if (ch === '}' && depth > 0) {
      depth--
      if (depth === 0 && start >= 0) {
        candidates.push(raw.slice(start, i + 1))
        start = -1
      }
    }
  }

  const sawUnclosedBrace = depth > 0
  if (sawUnclosedBrace && start >= 0) {
    const lastBrace = raw.lastIndexOf('}')
    if (lastBrace > start) candidates.push(raw.slice(start, lastBrace + 1))
  }
  return { candidates, sawUnclosedBrace }
}

function tryParseJsonCandidate(candidate: string): unknown {
  try {
    return JSON.parse(candidate)
  } catch {
    try {
      return JSON.parse(repairMinorJson(candidate))
    } catch {
      return null
    }
  }
}

function tryParseJsonPatch(raw: string): { result: Extract<ParsedWikiModelReply, { ok: true }> | null; sawUnclosedBrace: boolean } {
  const { candidates, sawUnclosedBrace } = extractBalancedJsonCandidates(raw)
  for (const candidate of candidates) {
    const obj = tryParseJsonCandidate(candidate)
    const parsed = RawModelPatchResponse.safeParse(obj)
    if (!parsed.success) continue
    const sections = parsed.data.sections
      .map((sec) => ({
        heading: normalizeSectionHeading(sec.heading),
        content: sec.content.trim().slice(0, MAX_SECTION_CONTENT_CHARS)
      }))
      .filter((sec) => sec.heading.length > 0 && sec.content.length > 0)
      .slice(0, MAX_MODEL_SECTIONS)
    if (sections.length === 0) continue
    const title = clipMeta(parsed.data.title, MAX_TITLE_CHARS)
    const summary = clipMeta(parsed.data.summary, MAX_SUMMARY_CHARS)
    return {
      result: {
        ok: true,
        format: 'json',
        ...(title ? { title } : {}),
        ...(summary ? { summary } : {}),
        sections
      },
      sawUnclosedBrace
    }
  }
  return { result: null, sawUnclosedBrace }
}

function unwrapOuterMarkdownFence(raw: string): string {
  const text = raw.replace(/\r\n/g, '\n').trim()
  if (!text) return ''
  const lines = text.split('\n')

  // Only strip an outer markdown/text wrapper before any section heading so inner ```mermaid / ```ts blocks stay intact.
  let openIdx = -1
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim()
    if (/^##\s+/.test(line) || /^###\s+[0-9]/.test(line)) break
    if (/^```(?:markdown|md|txt|text)?$/i.test(line)) {
      openIdx = i
      break
    }
  }
  if (openIdx === -1) return text

  const innerLines = lines.slice(openIdx + 1)
  if (!innerLines.some((line) => /^\s*#{2,3}\s+/.test(line))) return text

  let fenceCount = 0
  let lastClosingIdx = -1
  for (let i = 0; i < innerLines.length; i++) {
    const trimmed = innerLines[i]!.trim()
    if (trimmed.startsWith('```')) {
      fenceCount++
      if (trimmed === '```') lastClosingIdx = i
    }
  }
  if (fenceCount % 2 === 1 && lastClosingIdx >= 0) {
    return innerLines.slice(0, lastClosingIdx).join('\n').trim()
  }
  return innerLines.join('\n').trim()
}

function normalizeTopLevelMarkdownHeadings(body: string): string {
  const lines = body.replace(/\r\n/g, '\n').split('\n')
  let inFence = false
  let hasH2 = false
  for (const line of lines) {
    if (/^\s*```/.test(line)) inFence = !inFence
    if (!inFence && /^##\s+/.test(line)) {
      hasH2 = true
      break
    }
  }
  if (hasH2) return body
  inFence = false
  return lines.map((line) => {
    if (/^\s*```/.test(line)) inFence = !inFence
    if (!inFence && /^###\s+/.test(line)) {
      const normalized = normalizeSectionHeading(line)
      if (/^##\s+[0-4]\.\s+/.test(normalized)) return normalized
    }
    return line
  }).join('\n')
}

function tryParseMarkdownPatch(raw: string): Extract<ParsedWikiModelReply, { ok: true }> | null {
  const unwrapped = unwrapOuterMarkdownFence(raw)
  if (!unwrapped) return null

  const fm = unwrapped.startsWith('---\n') ? parseWikiFrontmatter(unwrapped) : null
  const normalizedBody = normalizeTopLevelMarkdownHeadings(fm ? fm.body : unwrapped)
  const parsed = parseWikiSections(normalizedBody)
  const sections = parsed.sections
    .map((sec) => ({
      heading: normalizeSectionHeading(sec.heading),
      content: sec.content.trim().slice(0, MAX_SECTION_CONTENT_CHARS)
    }))
    .filter((sec) => sec.heading.length > 0 && sec.content.length > 0)
    .slice(0, MAX_MODEL_SECTIONS)

  // Require at least one recognized numbered Wiki section (0..4) so conversational ## headings aren't misread as Wiki output.
  if (!sections.some((sec) => /^##\s+[0-4]\.\s+/.test(sec.heading))) return null

  let rawTitle = fm?.title
  let rawSummary = fm?.summary
  if (parsed.preamble) {
    let h1Title: string | undefined
    for (const line of parsed.preamble.split('\n')) {
      const trimmed = line.trim()
      if (!trimmed) continue
      const titleMatch = /^(?:[-*]\s*)?(?:\*\*)?(?:TITLE|标题)(?:\*\*)?\s*[:：]\s*(.+)$/i.exec(trimmed)
      if (titleMatch && !rawTitle) {
        rawTitle = titleMatch[1]
        continue
      }
      const summaryMatch = /^(?:[-*]\s*)?(?:\*\*)?(?:SUMMARY|摘要)(?:\*\*)?\s*[:：]\s*(.+)$/i.exec(trimmed)
      if (summaryMatch && !rawSummary) {
        rawSummary = summaryMatch[1]
        continue
      }
      const h1Match = /^#\s+(.+)$/.exec(trimmed)
      if (h1Match && !h1Title) h1Title = h1Match[1]
    }
    if (!rawTitle && h1Title) rawTitle = h1Title
  }

  const title = clipMeta(rawTitle, MAX_TITLE_CHARS)
  const summary = clipMeta(rawSummary, MAX_SUMMARY_CHARS)
  return {
    ok: true,
    format: 'markdown',
    ...(title ? { title } : {}),
    ...(summary ? { summary } : {}),
    sections
  }
}

// Dual-protocol parser: natively accepts Markdown (`TITLE:` / `SUMMARY:` + `## N.` sections)
// and stays fully compatible with JSON replies (including JSON wrapped in fences with inner ```mermaid blocks).
// allowNoChange: an update of an existing page may answer with the single line `NO_CHANGE`.
export function parseWikiModelReply(raw: string, options: { allowNoChange?: boolean } = {}): ParsedWikiModelReply {
  const trimmed = raw.trim()
  if (!trimmed) return { ok: false, reason: 'empty', detail: '汇总模型返回了空内容，已取消写入' }
  if (options.allowNoChange && /^NO_CHANGE$/i.test(unwrapOuterMarkdownFence(trimmed).trim())) {
    return { ok: false, reason: 'no-change', detail: '模型判断该页面无需更新' }
  }

  const looksLikeJson = trimmed.startsWith('{') || /^```json\b/i.test(trimmed) || /"sections"\s*:/.test(trimmed)
  let sawUnclosedBrace = false

  if (looksLikeJson) {
    const jsonTry = tryParseJsonPatch(trimmed)
    if (jsonTry.result) return jsonTry.result
    sawUnclosedBrace = jsonTry.sawUnclosedBrace
  }

  const mdResult = tryParseMarkdownPatch(trimmed)
  if (mdResult) return mdResult

  if (!looksLikeJson && trimmed.includes('{')) {
    const jsonFallback = tryParseJsonPatch(trimmed)
    if (jsonFallback.result) return jsonFallback.result
    sawUnclosedBrace = sawUnclosedBrace || jsonFallback.sawUnclosedBrace
  }

  if (sawUnclosedBrace) {
    return { ok: false, reason: 'json-truncated', detail: '模型输出疑似被截断（JSON 未完整闭合），已取消写入' }
  }
  if (looksLikeJson) {
    return { ok: false, reason: 'json-syntax', detail: '模型返回的 JSON 语法无效或缺少有效章节，已取消写入' }
  }
  return { ok: false, reason: 'no-sections', detail: '模型回复未包含规定的 Wiki 编号章节（## 1. ~ ## 4.），已取消写入' }
}

function toRepoRelativeOrNull(raw: string, rootDir: string): string | null {
  const direct = normalizeWikiRelPath(raw)
  if (direct) return direct
  const trimmed = raw.trim()
  if (!trimmed || !path.isAbsolute(trimmed)) return null
  const rel = path.relative(path.resolve(rootDir), path.resolve(trimmed))
  return normalizeWikiRelPath(rel)
}

async function existingRepoPaths(projectPath: string, relPaths: readonly string[]): Promise<Set<string>> {
  const found = new Set<string>()
  const root = path.resolve(projectPath)
  for (const raw of relPaths) {
    const rel = toRepoRelativeOrNull(raw, root)
    if (!rel) continue
    const target = path.resolve(root, rel)
    const relative = path.relative(root, target)
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) continue
    const info = await stat(target).catch(() => null)
    if (info?.isFile()) found.add(rel)
  }
  return found
}

// Diffs baseCommit directly against the working tree (not baseCommit..HEAD) so both committed
// and newly edited uncommitted files are visible to the summary model.
async function readGitDiffSnippet(projectPath: string, baseCommit: string | null, relPaths: readonly string[]): Promise<string> {
  if (!baseCommit || relPaths.length === 0) return ''
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['-c', 'core.quotepath=false', '--no-optional-locks', 'diff', '--unified=2', baseCommit, '--', ...relPaths.slice(0, MAX_SOURCE_EXCERPTS)],
      { cwd: projectPath, timeout: 10_000, maxBuffer: 512 * 1024, windowsHide: true }
    )
    return stdout.length > MAX_DIFF_CHARS ? `${stdout.slice(0, MAX_DIFF_CHARS)}\n...(diff truncated)` : stdout
  } catch {
    return ''
  }
}

// Distributes a fixed total excerpt budget dynamically across up to 20 files so large modules
// cover all files concisely without length-anchoring the model into verbose prose.
async function readSourceExcerpts(projectPath: string, relPaths: readonly string[]): Promise<string> {
  const parts: string[] = []
  const root = path.resolve(projectPath)
  const targets = relPaths.slice(0, MAX_SOURCE_EXCERPTS)
  let remainingBudget = MAX_TOTAL_EXCERPT_CHARS
  for (let i = 0; i < targets.length; i++) {
    if (remainingBudget < 200) break
    const rel = targets[i]!
    const target = path.resolve(root, rel)
    const relative = path.relative(root, target)
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) continue
    const raw = await readFile(target, 'utf8').catch(() => null)
    if (!raw) continue
    const filesLeft = targets.length - i
    const fairShare = Math.floor(remainingBudget / filesLeft)
    const fileLimit = Math.min(
      remainingBudget,
      MAX_SINGLE_FILE_EXCERPT_CHARS,
      Math.max(MIN_SINGLE_FILE_EXCERPT_CHARS, fairShare)
    )
    const clipped = raw.length > fileLimit ? `${raw.slice(0, fileLimit)}\n...(file truncated)` : raw
    remainingBudget -= Math.min(raw.length, fileLimit)
    parts.push(`### ${rel}\n\`\`\`\n${clipped}\n\`\`\``)
  }
  return parts.join('\n\n')
}

// Prompt targets intentionally sit below the UI advisory threshold because LLMs overshoot soft caps.
function wikiPromptTargetChars(density: WikiDensity): number {
  return density === 'illustrated' ? 2_800 : 1_600
}

function buildSectionSpec(density: WikiDensity): string {
  const core = [
    '- `## 1. 职责与边界`（≤ 160 字）：最多 2 条「负责」+ 2 条「不负责」，短句直说边界，不列具体函数名。',
    '- `## 2. 关键文件表`（≤ 550 字）：Markdown 表格（`相对路径 | 职责`），每行职责 ≤ 25 字只写定位；每个文件路径与文件名都必须单独用反引号包裹（同类小文件合并时写 `` `a.ts` / `b.ts` ``，不要去掉反引号或把 `/` 放进同一个反引号里）；只能列真实存在的源码路径，禁止写参数/阈值细节，禁止写「未提供代码摘录」占位语。',
    '- `## 3. 核心流程与状态流转`（≤ 350 字）：2–5 条短链，每条 ≤ 45 字，用 `文件A → 文件B → 文件C` 写跨文件流转；若是工具或契约集合目录，只写上游调用它的 2–3 条串联链，绝不硬凑步数。',
    '- `## 4. 隐性约束与踩坑记录`（≤ 450 字）：最多 6 条，每条 1 句话 ≤ 60 字；只写「不看必踩坑」或「改这里必须联动改哪里」的硬约束（协议格式、精度/安全边界、跨文件联动），删掉常规参数校验。'
  ]
  if (density === 'illustrated') {
    return [
      '- `## 0. 背景与结构图`（≤ 300 字）：1 句背景 + 1 张 4–8 节点的精简 Mermaid 流程图（节点文字用双引号包裹，不用 HTML 标签和 \\n 转义）。',
      ...core
    ].join('\n')
  }
  return core.join('\n')
}

const CONCISE_STYLE_RULES = [
  '去重与裁剪硬规则（必须严格执行）：',
  '1. 禁止跨章节重复：同一规则只允许出现在最合适的 1 个章节；第 4 节写过的约束，第 2/3 节不再展开；第 2 节写过的文件职责，第 3 节只写串联关系不重讲内部逻辑。',
  '2. 必须略去（AI 改代码前会自读源码）：具体魔数/常量、超时计算公式、字段数量上限、枚举逐项罗列、单文件内部常规校验、长修饰从句及「未提供代码摘录」占位语。',
  '3. 用大白话和短句直接讲事实，不用比喻，不编造不存在的文件路径，不包含任何密钥或令牌。'
].join('\n')

const CONCISE_OUTPUT_EXAMPLE = [
  'TITLE: 认证与会话共享层',
  'SUMMARY: 提供跨端令牌签发校验、会话刷新与请求鉴权中间件。',
  '',
  '## 1. 职责与边界',
  '- **负责**：令牌签发校验、会话态刷新与鉴权上下文构造。',
  '- **不负责**：不直接写用户表、不处理登录 UI 渲染。',
  '',
  '## 2. 关键文件表',
  '| 相对路径 | 职责 |',
  '|---|---|',
  '| `src/auth/tokens.ts` | 令牌签名、过期校验与载荷结构定义 |',
  '| `src/auth/session.ts` | 会话创建、刷新轮换与吊销状态管理 |',
  '',
  '## 3. 核心流程与状态流转',
  '1. 请求鉴权：`middleware.ts` 取请求头 → `tokens.ts` 验签 → `session.ts` 核对吊销态。',
  '2. 令牌续期：`session.ts` 校验刷新令牌 → 吊销旧令牌并签发新对。',
  '',
  '## 4. 隐性约束与踩坑记录',
  '- **载荷结构变更必联动**：调整 `tokens.ts` 载荷字段时，须同步更新 `session.ts` 与网关解析器。',
  '- **吊销优先于过期时间**：校验会话必须查吊销表，不可仅凭签名未过期放行。'
].join('\n')

function buildMaintenancePrompt(params: {
  pageId: WikiPageId
  isNew: boolean
  density: WikiDensity
  existingBody: string | null
  existingIsDraft?: boolean
  sources: readonly string[]
  diffSnippet: string
  excerpts: string
  contextNote?: string
  titleHint?: string
}): string {
  const promptTarget = wikiPromptTargetChars(params.density)
  const softCeiling = wikiTargetCharsFor(params.density)
  const sectionSpec = buildSectionSpec(params.density)

  return [
    '重要硬约束：这是一次无工具的纯文本后台汇总请求，严禁调用任何文件读取、搜索、命令或外部工具（即使下方源码摘录有截断，也绝对不要再读文件）；请仅基于已提供的代码摘录和上下文，直接输出纯 Markdown 章节内容，不要输出任何开场白、结束语或最外层代码块围栏。',
    '你是 Antumi 项目 Wiki 的增量维护器。Wiki 只负责帮 AI 快速「找文件、看主链、避硬坑」，绝不写成源码说明书。',
    `目标页面：${params.pageId}（${params.isNew ? '新建' : '局部更新已有页面'}），档位：${params.density}。`,
    `篇幅硬目标：正文控制在约 ${promptTarget} 字以内（大模块也尽量不超过 ${softCeiling} 字），宁可高密度提炼，不要堆砌细节。`,
    CONCISE_STYLE_RULES,
    '章节配额规范：',
    sectionSpec,
    '',
    `输出格式与密度示范（严格使用纯 Markdown，不要套 JSON，不要加最外层 \`\`\`markdown 围栏；${params.isNew ? '新建页必须给出全部必填章节' : '更新已有页时只需给出需要修改的章节，确认无需修改则只输出一行 `NO_CHANGE`'}）：`,
    CONCISE_OUTPUT_EXAMPLE,
    '',
    `允许引用的真实源码路径：${params.sources.join(', ')}`,
    params.titleHint ? `建议标题：${params.titleHint}` : '',
    params.contextNote ? `补充背景（来自任务/讨论定稿）：\n${params.contextNote}` : '',
    params.existingBody ? `${params.existingIsDraft ? '当前待审核草稿正文（在它基础上只改需要修改的章节）' : '当前旧页面正文'}：\n${params.existingBody}` : '',
    params.diffSnippet ? `近期代码改动 (git diff)：\n${params.diffSnippet}` : '',
    params.excerpts ? `关键源码摘录：\n${params.excerpts}` : ''
  ].filter(Boolean).join('\n\n')
}

function buildCondensePrompt(params: {
  pageId: WikiPageId
  density: WikiDensity
  sourceBody: string
  sources: readonly string[]
  titleHint?: string
}): string {
  const promptTarget = wikiPromptTargetChars(params.density)
  const softCeiling = wikiTargetCharsFor(params.density)
  const compressedCap = Math.min(promptTarget, Math.max(900, Math.round(params.sourceBody.length * 0.55)))
  const minDropPct = params.sourceBody.length > promptTarget
    ? Math.max(35, Math.min(60, Math.round((1 - compressedCap / params.sourceBody.length) * 100)))
    : 30
  const sectionSpec = buildSectionSpec(params.density)

  return [
    '重要硬约束：这是一次无工具的纯文本后台精简任务，严禁调用任何文件读取、搜索、命令或外部工具；请仅基于下方已有文档正文直接输出纯 Markdown 章节内容，不要输出任何开场白、结束语或最外层代码块围栏。',
    '你是 Antumi 项目 Wiki 的精简优化器。请大刀阔斧压缩下方篇幅偏长的 Wiki 正文，删掉重复与过细实现细节，只留 AI 定位源码与避坑必需的高密度信息。',
    `目标页面：${params.pageId}（档位：${params.density}），当前正文字数：${params.sourceBody.length} 字；精简硬目标：至少删减 ${minDropPct}% 篇幅，压到约 ${compressedCap} 字以内（不超过 ${softCeiling} 字）。`,
    [
      '精简必删清单（不要手软）：',
      '1. 合并第 2/3/4 节里重复出现的同一函数、校验或流程描述，同一规则只保留 1 处。',
      '2. 删掉具体魔数/常量、超时算式、字段上限、枚举逐项罗列、单文件内部常规判断及「未提供代码摘录」占位语。',
      '3. 把第 2 节表格每行职责压到 ≤ 25 字（同类辅助文件可合为一行）；把第 3 节压成 2–5 条 `A → B` 短链；第 4 节只留最关键的 ≤ 6 条真坑点，每条压成 1 句话。',
      '4. 保留真实源码相对路径与核心联动/安全/精度坑点，所有源码路径与文件名继续单独用反引号包裹（如 `` `src/a.ts` / `b.ts` ``），不得编造路径，不得包含密钥或令牌。'
    ].join('\n'),
    '必须完整输出以下章节（严格遵守各节配额）：',
    sectionSpec,
    '',
    '输出格式与密度示范（严格使用纯 Markdown，不要套 JSON，不要加最外层 ```markdown 围栏）：',
    CONCISE_OUTPUT_EXAMPLE,
    '',
    `允许引用的真实源码路径：${params.sources.join(', ')}`,
    params.titleHint ? `建议标题：${params.titleHint}` : '',
    `待精简的当前文档正文：\n${params.sourceBody}`
  ].filter(Boolean).join('\n\n')
}

function buildFormatRepairPrompt(originalPrompt: string, failureDetail: string, requireFullTemplate: boolean, density: WikiDensity): string {
  const requiredList = density === 'illustrated'
    ? '`## 0. 背景与结构图`、`## 1. 职责与边界`、`## 2. 关键文件表`、`## 3. 核心流程与状态流转`、`## 4. 隐性约束与踩坑记录`'
    : '`## 1. 职责与边界`、`## 2. 关键文件表`、`## 3. 核心流程与状态流转`、`## 4. 隐性约束与踩坑记录`'
  const templateHint = requireFullTemplate
    ? `请直接输出纯 Markdown，首部写 \`TITLE: ...\` 和 \`SUMMARY: ...\`，随后完整输出 ${requiredList}；不要套 JSON，也不要加任何开场白或最外层代码块围栏。`
    : '请直接输出纯 Markdown，只需输出需要修改的 `## N. ...` 编号章节（例如 `## 1. 职责与边界`），可选在首部写 `TITLE:` 和 `SUMMARY:`；确认无需修改则只输出一行 `NO_CHANGE`。不要套 JSON，也不要加任何开场白或最外层代码块围栏。'
  return [
    `重要硬约束（格式重试）：你上一次的输出未通过格式校验（原因：${failureDetail}）。这是一次无工具的纯文本后台汇总请求，严禁调用任何文件读取、搜索、命令或外部工具。`,
    templateHint,
    '',
    originalPrompt
  ].join('\n\n')
}

// Single-writer per-repo maintenance queue: 80% deterministic local code (locking, diff, reverse-index,
// 3 free validations, atomic persistence) + 20% single stateless call to whichever model the user picked.
export class WikiMaintainer {
  private readonly chains = new Map<string, Promise<unknown>>()
  private readonly states = new Map<string, WikiJobState>()
  private readonly now: () => number

  constructor(private readonly deps: WikiMaintainerDeps) {
    this.now = deps.now ?? Date.now
  }

  jobState(repoKey: string): WikiJobState {
    const live = this.states.get(repoKey)
    if (live) return live
    const persisted = this.deps.store.getProject(repoKey)?.lastError ?? null
    return {
      repoKey,
      running: false,
      action: null,
      startedAt: null,
      lastError: persisted?.message ?? null,
      lastErrorDetail: persisted
    }
  }

  clearError(repoKey: string): void {
    this.deps.store.setProjectError(repoKey, null)
    const prev = this.states.get(repoKey)
    if (prev && !prev.running) {
      this.setState({ ...prev, lastError: null, lastErrorDetail: null })
    } else if (!prev) {
      this.deps.onJobChanged({ repoKey, running: false, action: null, startedAt: null, lastError: null, lastErrorDetail: null })
    }
  }

  enqueue(req: WikiMaintenanceRequest): Promise<WikiMaintenanceOutcome> {
    const epoch = this.deps.epochOf?.(req.repoKey) ?? 0
    const prev = this.chains.get(req.repoKey) ?? Promise.resolve()
    const next = prev.catch(() => {}).then(() => this.execute(req, epoch))
    this.chains.set(req.repoKey, next)
    return next
  }

  async whenIdle(repoKey: string): Promise<void> {
    const pending = this.chains.get(repoKey)
    if (pending) await pending.catch(() => {})
  }

  private setState(state: WikiJobState): void {
    this.states.set(state.repoKey, state)
    this.deps.onJobChanged(state)
  }

  private isCancelled(repoKey: string, epoch: number): boolean {
    if (!this.deps.isStillActive) return false
    return !this.deps.isStillActive(repoKey, epoch)
  }

  private async execute(req: WikiMaintenanceRequest, epoch: number): Promise<WikiMaintenanceOutcome> {
    if (this.isCancelled(req.repoKey, epoch)) {
      return { targetPageId: req.targetPageId ?? 'modules/root', draft: null, autoCommitted: false }
    }
    const startedAt = this.now()
    this.setState({ repoKey: req.repoKey, running: true, action: `${req.origin}:${req.targetPageId ?? 'auto'}`, startedAt, lastError: null })
    let lastReply: string | null = null
    try {
      const store = this.deps.store
      const existingPages = store.listPages(req.repoKey)
      const activePageCount = existingPages.filter((p) => p.status !== 'archived').length
      const reverse = store.reverseIndex(req.repoKey)
      const normalizedInput = [
        ...new Set(req.files.map((raw) => toRepoRelativeOrNull(raw, req.projectPath)).filter((item): item is string => item !== null))
      ]

      // Deduplicate against reverse index unless caller explicitly targeted an existing page or decision page.
      let targetPageId: WikiPageId
      let existingMeta = req.targetPageId ? store.getPage(req.repoKey, req.targetPageId) : null
      if (req.targetPageId) {
        targetPageId = req.targetPageId
      } else {
        const resolved = resolveTargetWikiPage(normalizedInput, reverse)
        targetPageId = resolved.action === 'update' ? resolved.pageId : resolved.suggestedPageId
        existingMeta = store.getPage(req.repoKey, targetPageId)
      }

      const isPopulatedExisting = existingMeta !== null && existingMeta.status !== 'empty' && existingMeta.status !== 'archived'
      const willDraft =
        req.writePolicy === 'draft' ||
        !isPopulatedExisting ||
        targetPageId.startsWith('decisions/') ||
        req.tainted ||
        req.origin === 'discussion'
      if (req.skipIfPendingDraft && willDraft) {
        const alreadyPending = store.listDrafts(req.repoKey, 'pending').some((d) => d.targetPageId === targetPageId)
        if (alreadyPending) {
          this.setState({ repoKey: req.repoKey, running: false, action: null, startedAt: null, lastError: null, lastErrorDetail: null })
          return { targetPageId, draft: null, autoCommitted: false }
        }
      }
      // A proposal replaces the draft still waiting for review instead of piling up a second one, and builds on
      // that draft so nothing the user has not reviewed yet is lost.
      const pendingDraft = req.replaceDraftId || !willDraft
        ? null
        : store.listDrafts(req.repoKey, 'pending').find((draft) => draft.targetPageId === targetPageId) ?? null
      const replaceDraftId = req.replaceDraftId ?? pendingDraft?.id ?? null

      if ((!existingMeta || existingMeta.status === 'archived') && activePageCount >= req.maxPages) {
        throw new Rejection('wiki-page-limit', `该项目 Wiki 已达到 ${req.maxPages} 页上限，请优先更新或合并已有页面`)
      }

      // Put newly edited/added files first so slice(0, 12) / slice(0, 8) never drops fresh changes.
      const candidateSources = [...new Set([...normalizedInput, ...(existingMeta?.sources ?? [])])]
      const verifiedSet = await existingRepoPaths(req.projectPath, candidateSources)
      const verifiedSources = [...verifiedSet].slice(0, 30)
      if (verifiedSources.length === 0 && !targetPageId.startsWith('decisions/')) {
        throw new Rejection('wiki-no-valid-sources', '未在项目中找到真实存在的关联源码文件，已取消生成')
      }

      const pageBody = isPopulatedExisting ? await store.readPageBody(req.repoKey, targetPageId) : null
      const existingBody = pendingDraft?.proposedMarkdown.trim() ? pendingDraft.proposedMarkdown : pageBody
      const headCommit = await this.deps.gitHead(req.projectPath)
      const condenseSource = req.condense ? (req.overrideBody ?? existingBody ?? '').trim() : ''

      let diffSnippet = ''
      let excerpts = ''
      if (!req.condense || !condenseSource) {
        diffSnippet = existingMeta?.lastVerifiedCommit
          ? await readGitDiffSnippet(req.projectPath, existingMeta.lastVerifiedCommit, verifiedSources)
          : ''
        const unverifiedInput = normalizedInput.filter((rel) => verifiedSet.has(rel))
        const pendingUnverified = store.unverifiedSources(req.repoKey, targetPageId).filter((rel) => verifiedSet.has(rel))
        const newlyAddedNotInDiff = [...new Set([...unverifiedInput, ...pendingUnverified])]
          .filter((rel) => !diffSnippet.includes(rel))

        if (!existingMeta?.lastVerifiedCommit || !existingBody) {
          excerpts = await readSourceExcerpts(req.projectPath, verifiedSources)
        } else if (!diffSnippet.trim()) {
          // Existing page updated with untracked/uncommitted files or no git diff: read touched files directly.
          const targets = newlyAddedNotInDiff.length > 0 ? newlyAddedNotInDiff : verifiedSources
          excerpts = await readSourceExcerpts(req.projectPath, targets)
        } else if (newlyAddedNotInDiff.length > 0) {
          // Mixed case: tracked files have git diff AND new untracked files also need excerpts.
          excerpts = await readSourceExcerpts(req.projectPath, newlyAddedNotInDiff)
        }
      }

      const prompt = req.condense && condenseSource
        ? buildCondensePrompt({
            pageId: targetPageId,
            density: req.density,
            sourceBody: condenseSource,
            sources: verifiedSources,
            titleHint: req.titleHint ?? existingMeta?.title
          })
        : buildMaintenancePrompt({
            pageId: targetPageId,
            isNew: !existingBody,
            density: req.density,
            existingBody,
            existingIsDraft: existingBody !== null && existingBody !== pageBody,
            sources: verifiedSources,
            diffSnippet,
            excerpts,
            contextNote: req.contextNote,
            titleHint: req.titleHint ?? existingMeta?.title
          })

      const requireFullTemplate = Boolean(req.condense || !existingBody)
      const parseOptions = { allowNoChange: !requireFullTemplate }
      const assemble = (parsedReply: Extract<ParsedWikiModelReply, { ok: true }>) => {
        const base = req.condense || !existingBody ? '' : existingBody
        return applyWikiSectionPatches(base, parsedReply.sections)
      }

      let reply: { text: string; model: string | null } | null = null
      let parsedReply: Extract<ParsedWikiModelReply, { ok: true }> | null = null
      let finalBody = ''
      let changedSections: string[] = []
      let retryReason: string | null = null

      for (let attempt = 0; attempt < 2; attempt++) {
        if (this.isCancelled(req.repoKey, epoch)) {
          this.setState({ repoKey: req.repoKey, running: false, action: null, startedAt: null, lastError: null, lastErrorDetail: null })
          return { targetPageId, draft: null, autoCommitted: false }
        }
        const currentPrompt = attempt === 0
          ? prompt
          : buildFormatRepairPrompt(prompt, retryReason ?? '格式不符合要求', requireFullTemplate, req.density)
        reply = await this.deps.runModel(req.modelChoice, currentPrompt)
        lastReply = reply.text
        // Abort cleanly if the project was cleared or Wiki was disabled while the model was running.
        if (this.isCancelled(req.repoKey, epoch)) {
          this.setState({ repoKey: req.repoKey, running: false, action: null, startedAt: null, lastError: null, lastErrorDetail: null })
          return { targetPageId, draft: null, autoCommitted: false }
        }

        const attemptParsed = parseWikiModelReply(reply.text, parseOptions)
        // Nothing to change is a normal outcome for an incremental update, not a format failure.
        if (!attemptParsed.ok && attemptParsed.reason === 'no-change') {
          await store.appendLog(req.repoKey, `no-change(${req.origin})`, targetPageId).catch(() => {})
          store.setProjectError(req.repoKey, null)
          this.setState({ repoKey: req.repoKey, running: false, action: null, startedAt: null, lastError: null, lastErrorDetail: null })
          return { targetPageId, draft: null, autoCommitted: false }
        }
        if (!attemptParsed.ok) {
          if (attempt === 0) {
            retryReason = attemptParsed.detail
            continue
          }
          throw new Rejection('wiki-invalid-output', attemptParsed.detail)
        }

        const patched = assemble(attemptParsed)
        const normalizedBody = ensureWikiFileCodeSpans(patched.body, verifiedSources)
        // 3 free deterministic local checks (0 token):
        // 1. Secret check (redact)  2. 4-section template & char cap  3. Real path existence.
        if (redact(normalizedBody).redacted) {
          throw new Rejection('wiki-secret-detected', '生成内容包含疑似密钥或令牌，已拒绝落盘')
        }
        const validation = validateWikiBody({
          body: normalizedBody,
          density: req.density,
          sources: verifiedSources,
          existingPaths: verifiedSet,
          requireTemplate: true
        })
        const missingSectionsOnly = !validation.ok && validation.errors.every((msg) => msg.startsWith('缺少必填章节') || msg === '文档正文不能为空')
        if (missingSectionsOnly && attempt === 0) {
          retryReason = validation.errors.join('；')
          continue
        }
        if (!validation.ok) {
          throw new Rejection('wiki-validation-failed', `质检未通过：${validation.errors.join('；')}`)
        }
        if (parseWikiSections(normalizedBody).sections.length < 4) {
          if (attempt === 0) {
            retryReason = '生成的 Wiki 缺少必需的 4 个基础章节'
            continue
          }
          throw new Rejection('wiki-validation-failed', '生成的 Wiki 缺少必需的 4 个基础章节')
        }

        parsedReply = attemptParsed
        finalBody = normalizedBody
        changedSections = patched.changedSections
        break
      }

      if (!reply || !parsedReply) {
        throw new Rejection('wiki-invalid-output', '汇总模型未按规定的 Wiki 章节格式输出，已取消写入')
      }

      const title = parsedReply.title ?? existingMeta?.title ?? req.titleHint ?? targetPageId
      const summary = parsedReply.summary ?? existingMeta?.summary ?? `${title} 模块说明`
      const isDecision = targetPageId.startsWith('decisions/')
      const mustHoldForReview =
        req.writePolicy === 'draft' ||
        !isPopulatedExisting ||
        isDecision ||
        req.tainted ||
        req.origin === 'discussion'

      if (mustHoldForReview) {
        if (this.isCancelled(req.repoKey, epoch)) {
          this.setState({ repoKey: req.repoKey, running: false, action: null, startedAt: null, lastError: null, lastErrorDetail: null })
          return { targetPageId, draft: null, autoCommitted: false }
        }
        const updated = replaceDraftId
          ? store.updatePendingDraft(replaceDraftId, {
              title,
              summary,
              proposedMarkdown: finalBody,
              changedSections,
              modelUsed: reply.model,
              baseCommit: headCommit,
              sources: verifiedSources
            })
          : null
        const draft = updated ?? store.createDraft({
          repoKey: req.repoKey,
          projectPath: req.projectPath,
          targetPageId,
          action: isPopulatedExisting ? 'update' : 'create',
          origin: req.origin,
          sourceConversationId: req.sourceConversationId,
          tainted: req.tainted,
          modelUsed: reply.model,
          density: req.density,
          title,
          summary,
          sources: verifiedSources,
          baseCommit: headCommit,
          previousMarkdown: existingBody,
          proposedMarkdown: finalBody,
          changedSections
        })
        if (updated && req.condense) {
          await store.appendLog(req.repoKey, 'condense-draft', `${targetPageId}（${condenseSource.length} → ${finalBody.length} 字）`).catch(() => {})
        }
        store.setProjectError(req.repoKey, null)
        this.deps.onDraftsChanged(req.repoKey)
        this.setState({ repoKey: req.repoKey, running: false, action: null, startedAt: null, lastError: null, lastErrorDetail: null })
        return { targetPageId, draft, autoCommitted: false }
      }

      if (this.isCancelled(req.repoKey, epoch)) {
        this.setState({ repoKey: req.repoKey, running: false, action: null, startedAt: null, lastError: null, lastErrorDetail: null })
        return { targetPageId, draft: null, autoCommitted: false }
      }
      await store.savePage({
        repoKey: req.repoKey,
        pageId: targetPageId,
        title,
        summary,
        sources: verifiedSources,
        lastVerifiedCommit: headCommit,
        density: req.density,
        status: 'fresh',
        body: finalBody,
        logAction: `auto-update(${req.origin})`
      })
      store.setProjectError(req.repoKey, null)
      this.deps.onChanged(req.repoKey)
      this.setState({ repoKey: req.repoKey, running: false, action: null, startedAt: null, lastError: null, lastErrorDetail: null })
      return { targetPageId, draft: null, autoCommitted: true }
    } catch (error) {
      if (this.isCancelled(req.repoKey, epoch)) {
        this.setState({ repoKey: req.repoKey, running: false, action: null, startedAt: null, lastError: null, lastErrorDetail: null })
        return { targetPageId: req.targetPageId ?? 'modules/root', draft: null, autoCommitted: false }
      }
      const classified = classifyWikiError(error)
      const action = `${req.origin}:${req.targetPageId ?? 'auto'}`
      const detail: WikiLastError = {
        category: classified.category,
        message: classified.message,
        action,
        at: this.now()
      }
      try {
        this.deps.store.setProjectError(req.repoKey, detail)
      } catch {
        // Ignore persistence errors when reporting maintenance failure.
      }
      const logDetail = `${req.targetPageId ?? 'auto'} — ${classified.message}${
        classified.category === 'invalid-output' || classified.category === 'validation-failed' ? failedReplyHead(lastReply) : ''
      }`
      await this.deps.store.appendLog(req.repoKey, `failed(${req.origin})`, logDetail).catch(() => {})
      this.setState({
        repoKey: req.repoKey,
        running: false,
        action: null,
        startedAt: null,
        lastError: classified.message,
        lastErrorDetail: detail
      })
      this.deps.onChanged(req.repoKey)
      const reason = error instanceof Rejection ? error.reason : 'wiki-maintenance-failed'
      throw new Rejection(reason, classified.message)
    }
  }
}
