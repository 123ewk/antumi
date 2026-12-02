import { z } from 'zod'
import { AgentKind } from './agent'
import { ModelProviderId } from './model-provider-id'
import { UiLocale } from './localization'

export const DANMAKU_TONES = ['roast', 'encourage', 'custom'] as const
export const DanmakuTone = z.enum(DANMAKU_TONES)
export type DanmakuTone = z.infer<typeof DanmakuTone>

export const DANMAKU_SCROLL_VARIANTS = ['chatter', 'progress', 'highlight', 'spotlight'] as const
export const DanmakuScrollVariant = z.enum(DANMAKU_SCROLL_VARIANTS)
export type DanmakuScrollVariant = z.infer<typeof DanmakuScrollVariant>

export const DANMAKU_VARIANTS = [...DANMAKU_SCROLL_VARIANTS, 'milestone', 'alert'] as const
export const DanmakuVariant = z.enum(DANMAKU_VARIANTS)
export type DanmakuVariant = z.infer<typeof DanmakuVariant>

export const DANMAKU_MODES = ['conversation', 'task', 'delegation', 'squad', 'discussion'] as const
export const DanmakuMode = z.enum(DANMAKU_MODES)
export type DanmakuMode = z.infer<typeof DanmakuMode>

export const DANMAKU_EVENT_KINDS = ['started', 'progress', 'completed', 'awaiting', 'failed', 'round', 'nudge'] as const
export const DanmakuEventKind = z.enum(DANMAKU_EVENT_KINDS)
export type DanmakuEventKind = z.infer<typeof DanmakuEventKind>

export const DANMAKU_CORPUS_POLICIES = ['stop-ai', 'auto-clean'] as const
export const DanmakuCorpusPolicy = z.enum(DANMAKU_CORPUS_POLICIES)
export type DanmakuCorpusPolicy = z.infer<typeof DanmakuCorpusPolicy>

export const MIN_DANMAKU_CORPUS_BYTES = 32 * 1024
export const MAX_DANMAKU_CORPUS_BYTES = 20 * 1024 * 1024
export const DEFAULT_DANMAKU_CORPUS_BYTES = 512 * 1024

export const MAX_DANMAKU_CUSTOM_PROMPT = 500
export const MAX_DANMAKU_SNAPSHOTS = 4
export const MAX_DANMAKU_BATCH = 8

// Compact activity summary sent to the small model: no code diffs or full transcript ever leaves.
export const DanmakuSnapshot = z.object({
  mode: DanmakuMode,
  title: z.string().trim().min(1).max(80),
  agent: AgentKind.optional(),
  actor: z.string().trim().max(60).optional(),
  recentDone: z.array(z.string().trim().min(1).max(80)).max(2).default([]),
  currentAction: z.string().trim().max(100).optional(),
  elapsedSec: z.number().int().nonnegative().max(86_400).default(0),
  eventKind: DanmakuEventKind,
  extra: z.string().trim().max(80).optional()
})
export type DanmakuSnapshot = z.infer<typeof DanmakuSnapshot>

export const DanmakuGenerateParams = z.object({
  tone: DanmakuTone,
  customPrompt: z.string().trim().max(MAX_DANMAKU_CUSTOM_PROMPT).optional(),
  locale: UiLocale.default('zh-CN'),
  count: z.number().int().min(2).max(MAX_DANMAKU_BATCH).default(6),
  snapshots: z.array(DanmakuSnapshot).min(1).max(MAX_DANMAKU_SNAPSHOTS),
  // Optional routing overrides; omitted uses the conversation's or first quick-capable agent.
  agent: AgentKind.optional(),
  providerId: ModelProviderId.optional(),
  model: z.string().trim().min(1).max(200).optional(),
  conversationId: z.string().uuid().optional(),
  corpusMaxBytes: z.number().int().min(MIN_DANMAKU_CORPUS_BYTES).max(MAX_DANMAKU_CORPUS_BYTES).optional(),
  corpusPolicy: DanmakuCorpusPolicy.optional()
})
export type DanmakuGenerateParams = z.infer<typeof DanmakuGenerateParams>

export const DanmakuGeneratedLine = z.object({
  text: z.string().trim().min(1).max(80),
  variant: DanmakuScrollVariant.default('chatter'),
  badge: z.string().trim().min(1).max(18).optional(),
  sourceIndex: z.number().int().min(0).max(MAX_DANMAKU_SNAPSHOTS - 1).optional()
})
export type DanmakuGeneratedLine = z.infer<typeof DanmakuGeneratedLine>

export const DanmakuGenerateResult = z.object({
  lines: z.array(DanmakuGeneratedLine),
  model: z.string().nullable(),
  corpusBytes: z.number().int().nonnegative().optional(),
  corpusLines: z.number().int().nonnegative().optional(),
  stoppedByCorpusCap: z.boolean().optional()
})
export type DanmakuGenerateResult = z.infer<typeof DanmakuGenerateResult>

export const DanmakuCorpusEntry = z.object({
  text: z.string().trim().min(1).max(80),
  variant: DanmakuScrollVariant.default('chatter'),
  badge: z.string().trim().min(1).max(18).optional(),
  tone: DanmakuTone,
  locale: UiLocale.default('zh-CN'),
  createdAt: z.number().int().nonnegative()
})
export type DanmakuCorpusEntry = z.infer<typeof DanmakuCorpusEntry>

export const DanmakuCorpusInfo = z.object({
  dir: z.string(),
  totalBytes: z.number().int().nonnegative(),
  totalLines: z.number().int().nonnegative(),
  byTone: z.object({
    roast: z.number().int().nonnegative(),
    encourage: z.number().int().nonnegative(),
    custom: z.number().int().nonnegative()
  }),
  entries: z.array(DanmakuCorpusEntry)
})
export type DanmakuCorpusInfo = z.infer<typeof DanmakuCorpusInfo>

export const DanmakuStatusParams = z.object({
  agent: AgentKind.optional(),
  providerId: ModelProviderId.optional(),
  model: z.string().trim().min(1).max(200).optional(),
  conversationId: z.string().uuid().optional()
})
export type DanmakuStatusParams = z.infer<typeof DanmakuStatusParams>

export const DanmakuResolvedRoute = z.object({
  agent: AgentKind,
  providerId: ModelProviderId.optional(),
  providerName: z.string().optional(),
  model: z.string().nullable(),
  modelLabel: z.string().nullable().optional(),
  source: z.enum(['provider', 'conversation', 'agent', 'auto'])
})
export type DanmakuResolvedRoute = z.infer<typeof DanmakuResolvedRoute>

export const DanmakuUsageStats = z.object({
  requests: z.number().int().nonnegative(),
  todayRequests: z.number().int().nonnegative(),
  failedRequests: z.number().int().nonnegative().default(0),
  measuredRequests: z.number().int().nonnegative(),
  totalTokens: z.number().int().nonnegative(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  todayTokens: z.number().int().nonnegative(),
  costUsd: z.number().nonnegative().nullable(),
  lastAgent: AgentKind.nullable(),
  lastModel: z.string().nullable(),
  lastModelLabel: z.string().nullable().optional()
})
export type DanmakuUsageStats = z.infer<typeof DanmakuUsageStats>

export const DanmakuStatus = z.object({
  route: DanmakuResolvedRoute.nullable(),
  usage: DanmakuUsageStats
})
export type DanmakuStatus = z.infer<typeof DanmakuStatus>
