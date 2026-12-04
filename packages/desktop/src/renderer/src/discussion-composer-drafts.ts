import { z } from 'zod'
import { ChatImage, DiscussionTextFile, MAX_DISCUSSION_FILES } from '@antumi/protocol'

// Unsent group-chat input belongs to its discussion so changing conversations, opening settings,
// or reloading the renderer does not discard typed text, topic mode, or uploaded attachments.
const DiscussionComposerDraftSchema = z.object({
  text: z.string(),
  asTopic: z.boolean().default(false),
  images: z.array(ChatImage).default([]),
  files: z.array(DiscussionTextFile).max(MAX_DISCUSSION_FILES).default([])
})

export type DiscussionComposerDraft = z.infer<typeof DiscussionComposerDraftSchema>

export const EMPTY_DISCUSSION_DRAFT: DiscussionComposerDraft = {
  text: '',
  asTopic: false,
  images: [],
  files: []
}

const STORAGE_KEY = 'antumi.discussion-composer-drafts'

function hasDraftContent(draft: DiscussionComposerDraft): boolean {
  return draft.text !== '' || draft.asTopic || draft.images.length > 0 || draft.files.length > 0
}

function load(): Record<string, DiscussionComposerDraft> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')
    const record = z.record(z.string(), z.unknown()).safeParse(raw)
    if (!record.success) return {}
    const parsed: Record<string, DiscussionComposerDraft> = {}
    for (const [id, value] of Object.entries(record.data)) {
      const entry = DiscussionComposerDraftSchema.safeParse(value)
      if (entry.success && hasDraftContent(entry.data)) parsed[id] = entry.data
    }
    return parsed
  } catch {
    return {}
  }
}

let drafts = load()

export function discussionComposerDraft(discussionId: string): DiscussionComposerDraft {
  return drafts[discussionId] ?? EMPTY_DISCUSSION_DRAFT
}

export function saveDiscussionComposerDraft(discussionId: string, draft: DiscussionComposerDraft): void {
  const { [discussionId]: _removed, ...next } = drafts
  if (hasDraftContent(draft)) {
    next[discussionId] = {
      text: draft.text,
      asTopic: draft.asTopic,
      images: [...draft.images],
      files: [...draft.files]
    }
  }
  drafts = next
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  } catch {
    // Keep the in-memory copy when storage is unavailable or full.
  }
}
