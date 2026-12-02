import { z } from 'zod'
import {
  AgentKind,
  DanmakuCorpusPolicy,
  DanmakuTone,
  MAX_DANMAKU_CUSTOM_PROMPT,
  ModelProviderId
} from '@antumi/protocol'

export const DANMAKU_SKINS = ['glass', 'neon', 'cinema', 'sticker'] as const
export type DanmakuItemSkin = (typeof DANMAKU_SKINS)[number]
export const DANMAKU_SKIN_MODES = ['mixed', ...DANMAKU_SKINS] as const
export type DanmakuSkinMode = (typeof DANMAKU_SKIN_MODES)[number]

export const DANMAKU_SCOPES = ['current', 'global'] as const
export type DanmakuScope = (typeof DANMAKU_SCOPES)[number]

export const DANMAKU_DENSITIES = ['quiet', 'medium', 'lively', 'flood'] as const
export type DanmakuDensity = (typeof DANMAKU_DENSITIES)[number]

export const DANMAKU_FIXED_SIZES = ['sm', 'md', 'lg', 'xl'] as const
export type DanmakuFixedSize = (typeof DANMAKU_FIXED_SIZES)[number]
export const DANMAKU_SIZES = ['mixed', ...DANMAKU_FIXED_SIZES] as const
export type DanmakuSizePreset = (typeof DANMAKU_SIZES)[number]

export const DANMAKU_SOURCES = ['local', 'hybrid', 'ai'] as const
export type DanmakuSource = (typeof DANMAKU_SOURCES)[number]

export const DANMAKU_SIZE_SCALE: Record<DanmakuFixedSize, number> = {
  sm: 0.86,
  md: 1,
  lg: 1.18,
  xl: 1.36
}

const DanmakuPreferencesShape = z.object({
  enabled: z.boolean().catch(false),
  paused: z.boolean().catch(false),
  scope: z.enum(DANMAKU_SCOPES).catch('global'),
  tone: DanmakuTone.catch('roast'),
  customPrompt: z.string().max(MAX_DANMAKU_CUSTOM_PROMPT).catch(''),
  skin: z.enum(DANMAKU_SKIN_MODES).catch('mixed'),
  // Default top 55% of the window; adjustable between 20% and 90%.
  areaPercent: z.number().int().min(20).max(90).catch(55),
  // Hard cap on concurrent on-screen scrolling danmaku items.
  maxVisible: z.number().int().min(2).max(24).catch(8),
  density: z.enum(DANMAKU_DENSITIES).catch('medium'),
  sizePreset: z.enum(DANMAKU_SIZES).catch('mixed'),
  fontSize: z.number().int().min(12).max(28).catch(16),
  opacity: z.number().int().min(40).max(100).catch(94),
  speed: z.number().int().min(60).max(170).catch(100),
  // Default hybrid keeps AI commentary on for live relevance while saving tokens.
  source: z.enum(DANMAKU_SOURCES).catch('hybrid'),
  hourlyAiLimit: z.number().int().min(5).max(60).catch(20),
  // Local AI corpus folder cap in KB (default 512 KB, ~5,000+ saved lines).
  corpusMaxKb: z.number().int().min(64).max(10_240).catch(512),
  // auto-clean keeps live AI flowing by pruning oldest lines; stop-ai freezes AI at cap.
  corpusPolicy: DanmakuCorpusPolicy.catch('auto-clean'),
  agent: AgentKind.nullable().catch(null),
  providerId: ModelProviderId.nullable().catch(null),
  model: z.string().max(200).catch('')
})

export const DEFAULT_DANMAKU_PREFERENCES = DanmakuPreferencesShape.parse({})

// Every field falls back on its own, and an unreadable outer object falls back to defaults.
export const DanmakuPreferences = DanmakuPreferencesShape.catch(() => ({ ...DEFAULT_DANMAKU_PREFERENCES }))
export type DanmakuPreferences = z.infer<typeof DanmakuPreferences>
