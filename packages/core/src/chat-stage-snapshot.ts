import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { z } from 'zod'
import { ChatItemList, type ChatItem } from '@antumi/protocol'
import type { ChatDriver } from './chat-driver'

// Bump whenever replaying a log can give different items than before (a driver, chat-items or
// the protocol's items): every snapshot written earlier is then replayed again. The replay
// fingerprint test fails until it is bumped.
export const CHAT_REPLAY_VERSION = 1

// What opening an ended stage needs, kept so a restart does not replay its whole log.
export type StageSummary = {
  items: ChatItem[]
  messageIds: Set<string>
  // The stage ended mid-turn (ChatHost.endedWithUnfinishedTurn).
  unfinishedTurn: boolean
}

const Snapshot = z.object({
  version: z.literal(1),
  replay: z.number(),
  sourceBytes: z.number(),
  sourceMtimeMs: z.number(),
  items: ChatItemList,
  messageIds: z.array(z.string()),
  unfinishedTurn: z.boolean()
})

export function summarize(driver: ChatDriver): StageSummary {
  const items = driver.items.list()
  const turn = items.findLast((item) => item.kind === 'turn')
  return {
    items,
    messageIds: driver.items.messageIds(),
    unfinishedTurn: driver.activeTurnRef?.() != null || (turn !== undefined && turn.state !== 'completed')
  }
}

// A cache beside a stage's log: reading and replaying a long log is what makes opening an old
// chat slow, and its items are a fraction of its size.
export class ChatStageSnapshot {
  static of(sessionsRoot: string, conversationId: string, stageId: string): ChatStageSnapshot {
    return new ChatStageSnapshot(path.join(sessionsRoot, conversationId, 'stages', `${stageId}.items.json`))
  }

  constructor(readonly file: string, private readonly replayVersion = CHAT_REPLAY_VERSION) {}

  // Valid only for the exact log it was written from, by the same replay: an append changes the
  // log's size or mtime. Anything else, missing or corrupt, means replaying the log.
  read(logFile: string): StageSummary | null {
    try {
      const source = statSync(logFile)
      const parsed = Snapshot.safeParse(JSON.parse(readFileSync(this.file, 'utf8')))
      if (!parsed.success) return null
      const snapshot = parsed.data
      if (snapshot.replay !== this.replayVersion || snapshot.sourceBytes !== source.size || snapshot.sourceMtimeMs !== source.mtimeMs) return null
      return { items: snapshot.items, messageIds: new Set(snapshot.messageIds), unfinishedTurn: snapshot.unfinishedTurn }
    } catch {
      return null
    }
  }

  // Best effort: a snapshot is only a cache, so failing to write one never fails the caller.
  write(logFile: string, summary: StageSummary): void {
    const temporary = `${this.file}.${randomUUID()}.tmp`
    try {
      const source = statSync(logFile)
      const content = JSON.stringify({
        version: 1, replay: this.replayVersion, sourceBytes: source.size, sourceMtimeMs: source.mtimeMs,
        items: summary.items, messageIds: [...summary.messageIds], unfinishedTurn: summary.unfinishedTurn
      })
      mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 })
      writeFileSync(temporary, content, { mode: 0o600, flag: 'wx' })
      renameSync(temporary, this.file)
    } catch {
      // Left to replay.
    } finally {
      rmSync(temporary, { force: true })
    }
  }
}
