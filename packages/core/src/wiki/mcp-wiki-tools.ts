import { z } from 'zod'
import {
  WIKI_MAX_READS_PER_TURN,
  WikiPageId,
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
  includeIllustration: z.boolean().optional()
})

const ProposeArgs = z.object({
  targetPageId: WikiPageId.optional(),
  relatedFiles: z.array(z.string().trim().min(1)).min(1).max(30),
  summaryOfChanges: z.string().trim().min(1).max(2_000),
  notes: z.string().trim().max(4_000).optional()
})

const DESCRIPTIONS: Record<WikiToolKind, string> = {
  index:
    '查看当前项目的本地 Wiki 目录（仅含页面 ID、标题、一句话摘要与 fresh/stale 新鲜度状态，极省 Token）。' +
    '问技术栈、架构、模块职责或文件位置时优先调用。',
  read:
    `按页面 ID 读取 1 页高密度项目 Wiki（每轮最多读 ${WIKI_MAX_READS_PER_TURN} 页），适合快速了解模块概况和定位文件。` +
    '返回前会实时校验关联源码是否有新提交；如提示过时或与源码冲突，一律以真实源码为准。',
  propose:
    '改完代码或读完某模块源码后，若它的 Wiki 页面缺失、为空或与源码不符，用本工具回写补充或更正要点（不会直接覆写正式文档）。' +
    '回写 Wiki 是本职工作，即使用户没有要求也要做；只是解答问题、没有读透某个模块时不要调用。' +
    '传入真实读过或改动的项目相对路径和要点；页面与源码一致时不要调用，同一页面一次任务只提交一次。'
}

const SCHEMAS: Record<WikiToolKind, object> = {
  index: { type: 'object', properties: {}, additionalProperties: false },
  read: {
    type: 'object',
    properties: {
      pageId: { type: 'string', description: '目录里返回的 pageId，如 modules/core-coding-rules' },
      includeIllustration: { type: 'boolean', description: '默认 false（剥离仅给人看的结构图与背景以省 Token）' }
    },
    required: ['pageId'],
    additionalProperties: false
  },
  propose: {
    type: 'object',
    properties: {
      targetPageId: { type: 'string', description: '可选，已有页面 pageId；不填由系统按文件反向索引自动匹配防重复' },
      relatedFiles: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 30, description: '本次真正读过或改动的仓库相对文件路径列表' },
      summaryOfChanges: { type: 'string', description: '一句话说明需要补充或更正的内容：模块职责、关键文件、流程或隐性约束（≤2000字）' },
      notes: { type: 'string', description: '可选补充：踩坑点、设计权衡（≤4000字）' }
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
  // Tracks reads within a rolling 30-second burst so a single turn cannot loop endlessly over wiki_read.
  let burstStart = 0
  let burstReads = 0

  const run = async (kind: WikiToolKind, raw: Record<string, unknown>): Promise<ToolResult> => {
    try {
      return await withCore(async (rpc) => {
        const refusal = await turnedOff(rpc, 'wikiEnabled')
        if (refusal) return okResult(refusal)
        if (kind === 'index') {
          const res = await rpc.call('wiki.index', { conversationId })
          const populated = res.entries.filter((entry) => entry.status !== 'empty' && entry.status !== 'archived')
          const emptyCount = res.entries.filter((entry) => entry.status === 'empty').length
          if (populated.length === 0) {
            return okResult(emptyCount > 0
              ? `当前项目 Wiki 尚无已整理页面（另有 ${emptyCount} 个待整理模块骨架），请直接阅读源码；读完某模块源码后，用 wiki_propose 回写该模块草稿，无需用户另行要求。`
              : '当前项目 Wiki 暂无可查阅页面，请直接阅读源码。')
          }
          const lines = populated.map((entry) => {
            const staleMark = entry.changedSources.length > 0
              ? ` [stale:${entry.changedSources.length} files changed]`
              : entry.unverifiedSources.length > 0
              ? ` [stale:${entry.unverifiedSources.length} new files]`
              : ` [${entry.status}]`
            return `- ${entry.pageId}${staleMark} — ${entry.title}：${entry.summary}`
          })
          const footer = emptyCount > 0 ? `\n（另有 ${emptyCount} 个未整理模块骨架未列出，按需可通过 wiki_propose 补充）` : ''
          return okResult(`项目 Wiki 目录（HEAD: ${res.headCommit ?? 'unknown'}，已整理 ${populated.length} 页）：\n${lines.join('\n')}${footer}`)
        }
        if (kind === 'read') {
          const parsed = ReadArgs.safeParse(raw)
          if (!parsed.success) return errResult(`参数错误：${parsed.error.issues.map((i) => i.message).join('；')}`)
          const now = Date.now()
          if (now - burstStart > 30_000) { burstStart = now; burstReads = 0 }
          if (burstReads >= WIKI_MAX_READS_PER_TURN) {
            return okResult(`本轮已达到项目 Wiki 查阅上限（${WIKI_MAX_READS_PER_TURN} 页），请直接阅读真实源码继续任务。`)
          }
          const res = await rpc.call('wiki.readPage', {
            conversationId,
            pageId: parsed.data.pageId,
            includeIllustration: parsed.data.includeIllustration ?? false,
            recordRead: true
          })
          burstReads++
          const header = [
            `# ${res.page.title} (${res.page.pageId})`,
            res.page.sources.length > 0 ? `关联源码：${res.page.sources.join(', ')}` : '',
            res.staleWarning ? `\n⚠️ ${res.staleWarning}\n` : ''
          ].filter(Boolean).join('\n')
          return okResult(`${header}\n\n${res.agentMarkdown}`)
        }
        if (access !== 'propose') {
          return errResult('当前会话仅允许只读查阅项目 Wiki，不允许提交更新草稿。')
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

  const kinds: readonly WikiToolKind[] = access === 'propose' ? ['index', 'read', 'propose'] : ['index', 'read']
  return kinds.map((kind) => ({
    spec: {
      name: wikiToolName(kind),
      title: kind === 'index' ? '查看项目 Wiki 目录' : kind === 'read' ? '读取项目 Wiki 页面' : '提交项目 Wiki 更新草稿',
      description: DESCRIPTIONS[kind],
      inputSchema: SCHEMAS[kind],
      annotations: { readOnlyHint: kind !== 'propose', destructiveHint: false, idempotentHint: kind !== 'propose', openWorldHint: false }
    },
    run: (raw: Record<string, unknown>) => run(kind, raw)
  }))
}
