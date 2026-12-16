import { z } from 'zod'
import {
  WIKI_MAX_READS_PER_TURN,
  WikiPageId,
  WikiPendingNoteKind,
  formatWikiIndexText,
  wikiToolName,
  type RpcConnection,
  type WikiAccess,
  type WikiScope,
  type WikiToolKind
} from '@antumi/protocol'
import { turnedOff } from '../mcp-setting-gate'

type ToolResult = { content: Array<{ type: 'text'; text: string }>; isError: boolean }
const okResult = (text: string): ToolResult => ({ content: [{ type: 'text', text }], isError: false })
const errResult = (text: string): ToolResult => ({ content: [{ type: 'text', text }], isError: true })

const ReadArgs = z.object({
  pageId: WikiPageId,
  includeIllustration: z.boolean().optional(),
  includeSources: z.boolean().optional()
})

const FACT_LIMIT = 2_000
const NOTES_LIMIT = 4_000
const NoteArgs = z.object({
  kind: WikiPendingNoteKind.default('module'),
  targetPageId: WikiPageId.optional(),
  fact: z.string().trim().min(1).max(FACT_LIMIT),
  evidenceFiles: z.array(z.string().trim().min(1)).max(30).default([])
})

const ProposeArgs = z.object({
  targetPageId: WikiPageId.optional(),
  relatedFiles: z.array(z.string().trim().min(1)).min(1).max(30),
  summaryOfChanges: z.string().trim().min(1).max(FACT_LIMIT),
  notes: z.string().trim().max(NOTES_LIMIT).optional()
})

const DESCRIPTIONS: Record<WikiToolKind, string> = {
  index: '按目录选页，分组用 group，已知页直接 wiki_read。',
  read: `查调用链、决策和坑点，修改前核对源码。同页每30秒限${WIKI_MAX_READS_PER_TURN}次。`,
  note: '合批记录已核实的模块事实、跨模块链路(topic)或取舍(decision)。排障写「现象｜无效方案及原因｜有效处理｜验证依据」。勿含密钥，附已查源码相对路径。',
  propose: '据已查源码相对路径和差异立即请求模型整理，每任务每页一次。一般线索用 wiki_note。'
}

const SCHEMAS: Record<WikiToolKind, object> = {
  index: { type: 'object', properties: { group: { type: 'integer', minimum: 1 } }, additionalProperties: false },
  read: {
    type: 'object',
    properties: {
      pageId: { type: 'string' },
      includeSources: { type: 'boolean' },
      includeIllustration: { type: 'boolean' }
    },
    required: ['pageId'],
    additionalProperties: false
  },
  note: {
    type: 'object',
    properties: {
      kind: { type: 'string', enum: WikiPendingNoteKind.options },
      targetPageId: { type: 'string' },
      fact: { type: 'string', maxLength: FACT_LIMIT },
      evidenceFiles: { type: 'array', items: { type: 'string' }, maxItems: 30 }
    },
    required: ['fact'],
    additionalProperties: false
  },
  propose: {
    type: 'object',
    properties: {
      targetPageId: { type: 'string' },
      relatedFiles: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 30 },
      summaryOfChanges: { type: 'string', maxLength: FACT_LIMIT },
      notes: { type: 'string', maxLength: NOTES_LIMIT }
    },
    required: ['relatedFiles', 'summaryOfChanges'],
    additionalProperties: false
  }
}

export async function conversationWikiScope(rpc: Pick<RpcConnection, 'call' | 'features'>, conversationId: string): Promise<WikiScope | null> {
  if (!rpc.features.includes('project-wiki')) return null
  const scope = await rpc.call('wiki.scope', { conversationId }).catch(() => null)
  return scope && scope.access !== 'none' ? scope : null
}

// Exposes read-only wiki_index / wiki_read for read-only sessions (sub-delegations, squad members,
// group chats), and adds wiki_propose only for eligible ordinary/coordinator sessions.
export function wikiToolsOverCore(
  withCore: <T>(action: (rpc: RpcConnection) => Promise<T>) => Promise<T>,
  conversationId: string,
  access: Exclude<WikiAccess, 'none'>
) {
  // Limit repeated reads of one page, without blocking a cross-module investigation.
  let burstStart = 0
  let reads = new Map<string, number>()

  const run = async (kind: WikiToolKind, raw: Record<string, unknown>): Promise<ToolResult> => {
    try {
      return await withCore(async (rpc) => {
        const refusal = await turnedOff(rpc, 'wikiEnabled')
        if (refusal) return okResult(refusal)
        if (kind === 'index') {
          const group = z.number().int().positive().optional().safeParse(raw.group)
          if (!group.success) return errResult('group 须为目录列出的正整数')
          const res = await rpc.call('wiki.index', { conversationId })
          return okResult(formatWikiIndexText({ headCommit: res.headCommit, entries: res.entries, group: group.data }))
        }
        if (kind === 'read') {
          const parsed = ReadArgs.safeParse(raw)
          if (!parsed.success) return errResult(`参数错误：${parsed.error.issues.map((i) => i.message).join('；')}`)
          const now = Date.now()
          if (now - burstStart >= 30_000) { burstStart = now; reads = new Map() }
          const window = reads
          const id = parsed.data.pageId
          const count = window.get(id) ?? 0
          if (count >= WIKI_MAX_READS_PER_TURN) return okResult('此页短时重复读取达到上限，请复用已读内容或查阅关联页。')
          window.set(id, count + 1)
          const res = await rpc.call('wiki.readPage', {
            conversationId,
            pageId: id,
            includeIllustration: parsed.data.includeIllustration ?? false,
            recordRead: true
          }).catch(error => {
            const remaining = (window.get(id) ?? 1) - 1
            if (remaining) window.set(id, remaining)
            else window.delete(id)
            throw error
          })
          const extraSources = res.page.sources.filter((source) =>
            !res.page.deletedSources?.includes(source) &&
            !res.agentMarkdown.includes(source) &&
            !res.staleWarning?.includes(source))
          const header = [
            `# ${res.page.title} (${res.page.pageId})`,
            !parsed.data.includeSources && extraSources.length > 2
              ? `另有 ${extraSources.length} 个关联文件（includeSources 可展开）`
              : extraSources.length > 0 ? `关联源码：${extraSources.join(', ')}` : '',
            res.staleWarning ? `\n⚠️ ${res.staleWarning}\n` : ''
          ].filter(Boolean).join('\n')
          return okResult(`${header}\n\n${res.agentMarkdown}`)
        }
        if (access !== 'propose') {
          return errResult('当前会话仅允许只读查阅项目 Wiki，不允许提交更新草稿或线索。')
        }
        if (kind === 'note') {
          const parsed = NoteArgs.safeParse(raw)
          if (!parsed.success) return errResult(`参数错误：${parsed.error.issues.map((i) => i.message).join('；')}`)
          const out = await rpc.call('wiki.note', {
            conversationId,
            kind: parsed.data.kind,
            ...(parsed.data.targetPageId ? { targetPageId: parsed.data.targetPageId } : {}),
            fact: parsed.data.fact,
            evidenceFiles: parsed.data.evidenceFiles
          })
          return okResult(`已记录项目 Wiki 线索（${out.targetPageId ?? parsed.data.kind}），将在静默期或用户点整理时合批融合，无需重复提交。`)
        }
        const parsed = ProposeArgs.safeParse(raw)
        if (!parsed.success) return errResult(`参数错误：${parsed.error.issues.map((i) => i.message).join('；')}`)
        const out = await rpc.call('wiki.propose', {
          conversationId,
          ...(parsed.data.targetPageId ? { targetPageId: parsed.data.targetPageId } : {}),
          relatedFiles: parsed.data.relatedFiles,
          summaryOfChanges: parsed.data.summaryOfChanges,
          ...(parsed.data.notes ? { notes: parsed.data.notes } : {})
        })
        return okResult(out.draftId
          ? `已提交项目 Wiki 更新草稿（页面：${out.targetPageId}，草稿 ID：${out.draftId}），等待用户在项目 Wiki 面板中审核。`
          : `已将项目 Wiki 更新任务加入后台维护队列（目标页面：${out.targetPageId}），整理完成后将在项目 Wiki 面板中呈现。`)
      })
    } catch (error) {
      return errResult(`Wiki 操作失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const kinds: readonly WikiToolKind[] = access === 'propose' ? ['index', 'read', 'note', 'propose'] : ['index', 'read']
  return kinds.map((kind) => ({
    spec: {
      name: wikiToolName(kind),
      title: kind === 'index'
        ? '查看项目 Wiki 目录'
        : kind === 'read'
        ? '读取项目 Wiki 页面'
        : kind === 'note'
        ? '记录项目 Wiki 线索'
        : '提交项目 Wiki 更新草稿',
      description: DESCRIPTIONS[kind],
      inputSchema: SCHEMAS[kind],
      annotations: { readOnlyHint: kind === 'index' || kind === 'read', destructiveHint: false, idempotentHint: kind === 'index' || kind === 'read', openWorldHint: false }
    },
    run: (raw: Record<string, unknown>) => run(kind, raw)
  }))
}
