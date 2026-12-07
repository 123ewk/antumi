import { execFile } from 'node:child_process'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import {
  applyWikiSectionPatches,
  classifyWikiError,
  normalizeWikiRelPath,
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
const MAX_DIFF_CHARS = 16_000
const MAX_FILE_EXCERPT_CHARS = 4_500
const MAX_SOURCE_EXCERPTS = 8

const ModelPatchResponse = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  summary: z.string().trim().min(1).max(240).optional(),
  sections: z.array(z.object({
    heading: z.string().trim().min(1).max(120),
    content: z.string().trim().min(1).max(100_000)
  })).min(1).max(6)
})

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

function extractJsonObject(raw: string): unknown {
  const trimmed = raw.trim()
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed)
  const candidate = fenced ? fenced[1]!.trim() : trimmed
  const first = candidate.indexOf('{')
  const last = candidate.lastIndexOf('}')
  if (first === -1 || last === -1 || last <= first) return null
  try {
    return JSON.parse(candidate.slice(first, last + 1))
  } catch {
    return null
  }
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
      ['-c', 'core.quotepath=false', '--no-optional-locks', 'diff', '--unified=2', baseCommit, '--', ...relPaths.slice(0, 12)],
      { cwd: projectPath, timeout: 10_000, maxBuffer: 512 * 1024, windowsHide: true }
    )
    return stdout.length > MAX_DIFF_CHARS ? `${stdout.slice(0, MAX_DIFF_CHARS)}\n...(diff truncated)` : stdout
  } catch {
    return ''
  }
}

async function readSourceExcerpts(projectPath: string, relPaths: readonly string[]): Promise<string> {
  const parts: string[] = []
  const root = path.resolve(projectPath)
  for (const rel of relPaths.slice(0, MAX_SOURCE_EXCERPTS)) {
    const target = path.resolve(root, rel)
    const relative = path.relative(root, target)
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) continue
    const raw = await readFile(target, 'utf8').catch(() => null)
    if (!raw) continue
    const clipped = raw.length > MAX_FILE_EXCERPT_CHARS ? `${raw.slice(0, MAX_FILE_EXCERPT_CHARS)}\n...(file truncated)` : raw
    parts.push(`### ${rel}\n\`\`\`\n${clipped}\n\`\`\``)
  }
  return parts.join('\n\n')
}

function buildMaintenancePrompt(params: {
  pageId: WikiPageId
  isNew: boolean
  density: WikiDensity
  existingBody: string | null
  sources: readonly string[]
  diffSnippet: string
  excerpts: string
  contextNote?: string
  titleHint?: string
}): string {
  const targetChars = wikiTargetCharsFor(params.density)
  const sectionSpec = params.density === 'illustrated'
    ? [
        '- `## 0. 背景与结构图`：简短背景 + 1 张合法 Mermaid 流程图（节点文字用双引号包裹，不用 HTML 标签和 \\n 转义）。',
        '- `## 1. 职责与边界`：写清负责什么、明确不负责什么。',
        '- `## 2. 关键文件表`：Markdown 表格（相对路径 | 职责），只能列已知真实存在的源码路径。',
        '- `## 3. 核心流程与状态流转`：5-10 步精简链路。',
        '- `## 4. 隐性约束与踩坑记录`：改这里必须联动改哪里、历史权衡与踩坑边界。'
      ].join('\n')
    : [
        '- `## 1. 职责与边界`：短句写清负责什么、明确不负责什么。',
        '- `## 2. 关键文件表`：Markdown 表格（相对路径 | 职责），只能列已知真实存在的源码路径。',
        '- `## 3. 核心流程与状态流转`：5-10 步精简链路。',
        '- `## 4. 隐性约束与踩坑记录`：改这里必须联动改哪里、历史权衡与踩坑边界。'
      ].join('\n')

  return [
    '重要硬约束：这是一次无工具的纯文本后台汇总请求，严禁调用任何文件读取、搜索、命令或外部工具（即使下方源码摘录有截断，也绝对不要再读文件）；请仅基于已提供的代码摘录和上下文，直接输出严格 JSON 对象，不要输出任何额外说明。',
    '你是 Antumi 项目 Wiki 的增量维护器。请基于真实代码材料输出严格 JSON。',
    `目标页面：${params.pageId}（${params.isNew ? '新建' : '局部更新已有页面'}），档位：${params.density}。`,
    `篇幅建议：信息高密度表达（建议约 ${targetChars} 字以内；若模块文件较多，优先把关键文件职责、核心流程与隐性约束写清楚，不要为了凑短而遗漏重要细节）。`,
    '写作要求：用大白话、短句、表格直接讲事实，不用比喻，不复述逐行代码，不编造不存在的文件路径，不包含任何密钥或令牌。',
    '章节规范：',
    sectionSpec,
    '',
    '输出必须是如下 JSON 对象（更新已有页时只需在 sections 里给出需要修改的章节；新建页需给出全部必填章节）：',
    '{"title":"页面标题(≤40字)","summary":"一句话摘要(≤120字)","sections":[{"heading":"## 1. 职责与边界","content":"..."}]}',
    '',
    `允许引用的真实源码路径：${params.sources.join(', ')}`,
    params.titleHint ? `建议标题：${params.titleHint}` : '',
    params.contextNote ? `补充背景（来自任务/讨论定稿）：\n${params.contextNote}` : '',
    params.existingBody ? `当前旧页面正文：\n${params.existingBody}` : '',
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
  const targetChars = wikiTargetCharsFor(params.density)
  const sectionSpec = params.density === 'illustrated'
    ? [
        '- `## 0. 背景与结构图`：1-2 句背景 + 精简 Mermaid 流程图（如有）。',
        '- `## 1. 职责与边界`：短句要点写清负责与不负责什么。',
        '- `## 2. 关键文件表`：Markdown 表格（相对路径 | 职责），保留所有重要真实源码路径。',
        '- `## 3. 核心流程与状态流转`：5-8 步精炼主链路。',
        '- `## 4. 隐性约束与踩坑记录`：保留全部关键坑点、联动约束与不可触碰边界。'
      ].join('\n')
    : [
        '- `## 1. 职责与边界`：短句要点写清负责与不负责什么。',
        '- `## 2. 关键文件表`：Markdown 表格（相对路径 | 职责），保留所有重要真实源码路径。',
        '- `## 3. 核心流程与状态流转`：5-8 步精炼主链路。',
        '- `## 4. 隐性约束与踩坑记录`：保留全部关键坑点、联动约束与不可触碰边界。'
      ].join('\n')

  return [
    '重要硬约束：这是一次无工具的纯文本后台精简任务，严禁调用任何文件读取、搜索、命令或外部工具；请仅基于下方已有文档正文直接输出严格 JSON 对象，不要输出任何额外说明。',
    '你是 Antumi 项目 Wiki 的精简优化器。请把下方篇幅偏长的 Wiki 正文提炼压缩，使其更紧凑易读、方便 AI 快速定位源码。',
    `目标页面：${params.pageId}，当前正文字数：${params.sourceBody.length} 字，目标建议字数：约 ${targetChars} 字以内（档位：${params.density}）。`,
    '精简原则：合并重复描述、去掉大段背景铺垫和逐行代码复述、改为高密度短句与表格；绝对不要丢失真实源码相对路径、关键状态流转和隐性踩坑边界，不得编造不存在的路径，不得包含密钥或令牌。',
    '必须完整输出以下章节：',
    sectionSpec,
    '',
    '输出必须是如下严格 JSON 对象：',
    '{"title":"页面标题(≤40字)","summary":"一句话摘要(≤120字)","sections":[{"heading":"## 1. 职责与边界","content":"..."}]}',
    '',
    `允许引用的真实源码路径：${params.sources.join(', ')}`,
    params.titleHint ? `建议标题：${params.titleHint}` : '',
    `待精简的当前文档正文：\n${params.sourceBody}`
  ].filter(Boolean).join('\n\n')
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

      const existingBody = isPopulatedExisting ? await store.readPageBody(req.repoKey, targetPageId) : null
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
            isNew: !isPopulatedExisting,
            density: req.density,
            existingBody,
            sources: verifiedSources,
            diffSnippet,
            excerpts,
            contextNote: req.contextNote,
            titleHint: req.titleHint ?? existingMeta?.title
          })

      if (this.isCancelled(req.repoKey, epoch)) {
        this.setState({ repoKey: req.repoKey, running: false, action: null, startedAt: null, lastError: null, lastErrorDetail: null })
        return { targetPageId, draft: null, autoCommitted: false }
      }
      const reply = await this.deps.runModel(req.modelChoice, prompt)
      // Abort cleanly if the project was cleared or Wiki was disabled while the model was running.
      if (this.isCancelled(req.repoKey, epoch)) {
        this.setState({ repoKey: req.repoKey, running: false, action: null, startedAt: null, lastError: null, lastErrorDetail: null })
        return { targetPageId, draft: null, autoCommitted: false }
      }
      const rawJson = extractJsonObject(reply.text)
      const parsed = ModelPatchResponse.safeParse(rawJson)
      if (!parsed.success) {
        throw new Rejection('wiki-invalid-output', '汇总模型未按规定 JSON 章节格式输出，已取消写入')
      }

      let finalBody: string
      let changedSections: string[]
      if (req.condense) {
        // Condense replaces the full set of sections with the tightened version rather than carrying over verbose old sections.
        const patched = applyWikiSectionPatches('', parsed.data.sections)
        finalBody = patched.body
        changedSections = patched.changedSections
      } else if (existingBody) {
        const patched = applyWikiSectionPatches(existingBody, parsed.data.sections)
        finalBody = patched.body
        changedSections = patched.changedSections
      } else {
        const patched = applyWikiSectionPatches('', parsed.data.sections)
        finalBody = patched.body
        changedSections = patched.changedSections
      }

      // 3 free deterministic local checks (0 token):
      // 1. Secret check (redact)  2. 4-section template & char cap  3. Real path existence.
      if (redact(finalBody).redacted) {
        throw new Rejection('wiki-secret-detected', '生成内容包含疑似密钥或令牌，已拒绝落盘')
      }
      const validation = validateWikiBody({
        body: finalBody,
        density: req.density,
        sources: verifiedSources,
        existingPaths: verifiedSet,
        requireTemplate: true
      })
      if (!validation.ok) {
        throw new Rejection('wiki-validation-failed', `质检未通过：${validation.errors.join('；')}`)
      }
      // Also confirm parsed sections did not lose existing structure.
      if (parseWikiSections(finalBody).sections.length < 4) {
        throw new Rejection('wiki-validation-failed', '生成的 Wiki 缺少必需的 4 个基础章节')
      }

      const title = parsed.data.title ?? existingMeta?.title ?? req.titleHint ?? targetPageId
      const summary = parsed.data.summary ?? existingMeta?.summary ?? `${title} 模块说明`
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
        const updated = req.replaceDraftId
          ? store.updatePendingDraft(req.replaceDraftId, {
              title,
              summary,
              proposedMarkdown: finalBody,
              changedSections,
              modelUsed: reply.model,
              baseCommit: headCommit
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
      await this.deps.store.appendLog(req.repoKey, `failed(${req.origin})`, `${req.targetPageId ?? 'auto'} — ${classified.message}`).catch(() => {})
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
