import { z } from 'zod'
import type { DiffRow } from './unified-diff'

// Unsubmitted inline diff comments are keyed by conversation and diffKey and anchored by stable
// diffRowId values so switching files, panels, or reloading does not lose half-written notes.
const DiffCommentDraftSchema = z.object({
  originId: z.string().min(1),
  reachId: z.string().min(1),
  note: z.string()
})

export type DiffCommentDraft = z.infer<typeof DiffCommentDraftSchema>
export type ResolvedDiffLinePick = { hunk: number; origin: number; reach: number }

const STORAGE_KEY = 'antumi.diff-comment-drafts'

function keyOf(conversationId: string, diffKey: string): string {
  return JSON.stringify([conversationId, diffKey])
}

function load(): Record<string, DiffCommentDraft> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')
    const record = z.record(z.string(), z.unknown()).safeParse(raw)
    if (!record.success) return {}
    const parsed: Record<string, DiffCommentDraft> = {}
    for (const [key, value] of Object.entries(record.data)) {
      const entry = DiffCommentDraftSchema.safeParse(value)
      if (entry.success && entry.data.note !== '') parsed[key] = entry.data
    }
    return parsed
  } catch {
    return {}
  }
}

let drafts = load()

export function diffCommentDraft(conversationId: string, diffKey: string): DiffCommentDraft | null {
  return drafts[keyOf(conversationId, diffKey)] ?? null
}

export function saveDiffCommentDraft(conversationId: string, diffKey: string, draft: DiffCommentDraft | null): void {
  const key = keyOf(conversationId, diffKey)
  const { [key]: _removed, ...next } = drafts
  if (draft && draft.note !== '') {
    next[key] = draft
  }
  drafts = next
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  } catch {
    // Keep the in-memory copy when storage is unavailable or full.
  }
}

export function resolveDiffCommentDraft(
  draft: Pick<DiffCommentDraft, 'originId' | 'reachId'> | null,
  rows: readonly Pick<DiffRow, 'hunk'>[],
  ids: readonly (string | null)[]
): ResolvedDiffLinePick | null {
  if (!draft) return null
  const origin = ids.indexOf(draft.originId)
  const reach = ids.indexOf(draft.reachId)
  if (origin < 0 || reach < 0) return null
  const originHunk = rows[origin]?.hunk
  const reachHunk = rows[reach]?.hunk
  if (originHunk === null || originHunk === undefined || originHunk !== reachHunk) return null
  return { hunk: originHunk, origin, reach }
}
