import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import {
  DANMAKU_TONES,
  DEFAULT_DANMAKU_CORPUS_BYTES,
  DanmakuCorpusEntry,
  type DanmakuCorpusInfo,
  type DanmakuCorpusPolicy,
  type DanmakuGeneratedLine,
  type DanmakuTone,
  type UiLocale
} from '@antumi/protocol'

const CorpusFile = z.object({
  version: z.literal(1),
  entries: z.array(DanmakuCorpusEntry)
})

const MAX_DEFAULT_RETURNED = 300

function toneFile(dir: string, tone: DanmakuTone): string {
  return path.join(dir, `${tone}.json`)
}

function dedupeKey(text: string): string {
  return text.trim().toLowerCase()
}

// Persists AI-generated danmaku lines under ~/.antumi/danmaku/<tone>.json so local playback grows
// richer over time and can stop calling AI or auto-prune once the folder reaches its size budget.
export class DanmakuCorpusStore {
  private chain: Promise<unknown> = Promise.resolve()

  constructor(private readonly dir: string, private readonly now: () => number = Date.now) {}

  directory(): string {
    return this.dir
  }

  inspect(options: { tone?: DanmakuTone; limit?: number } = {}): Promise<DanmakuCorpusInfo> {
    return this.serially(() => this.inspectUnlocked(options))
  }

  append(
    tone: DanmakuTone,
    locale: UiLocale,
    lines: readonly DanmakuGeneratedLine[],
    options: { maxBytes?: number; policy?: DanmakuCorpusPolicy } = {}
  ): Promise<{ totalBytes: number; totalLines: number; added: number }> {
    return this.serially(async () => {
      const maxBytes = options.maxBytes ?? DEFAULT_DANMAKU_CORPUS_BYTES
      const policy = options.policy ?? 'stop-ai'
      await mkdir(this.dir, { recursive: true })

      const all = await this.readAllUnlocked()
      const existing = all[tone]
      const seen = new Set(existing.map((entry) => dedupeKey(entry.text)))
      const at = this.now()
      let added = 0
      for (const line of lines) {
        const key = dedupeKey(line.text)
        if (!key || seen.has(key)) continue
        seen.add(key)
        existing.push({
          text: line.text,
          variant: line.variant,
          ...(line.badge ? { badge: line.badge } : {}),
          tone,
          locale,
          createdAt: at
        })
        added += 1
      }

      if (added > 0) {
        await this.writeToneUnlocked(tone, existing)
      }

      let totalBytes = await this.measureBytesUnlocked()
      if (policy === 'auto-clean' && totalBytes > maxBytes) {
        const target = Math.floor(maxBytes * 0.75)
        await this.pruneToTargetUnlocked(all, target)
        totalBytes = await this.measureBytesUnlocked()
      }

      const totalLines = DANMAKU_TONES.reduce((sum, each) => sum + all[each].length, 0)
      return { totalBytes, totalLines, added }
    })
  }

  clear(tone?: DanmakuTone): Promise<DanmakuCorpusInfo> {
    return this.serially(async () => {
      const targets = tone ? [tone] : [...DANMAKU_TONES]
      for (const each of targets) {
        await unlink(toneFile(this.dir, each)).catch(() => {})
      }
      return this.inspectUnlocked({ tone })
    })
  }

  async stats(): Promise<{ totalBytes: number; totalLines: number }> {
    return this.serially(async () => {
      const all = await this.readAllUnlocked()
      const totalBytes = await this.measureBytesUnlocked()
      const totalLines = DANMAKU_TONES.reduce((sum, each) => sum + all[each].length, 0)
      return { totalBytes, totalLines }
    })
  }

  private serially<T>(work: () => Promise<T>): Promise<T> {
    const next = this.chain.then(work, work)
    this.chain = next.then(() => undefined, () => undefined)
    return next
  }

  private async inspectUnlocked(options: { tone?: DanmakuTone; limit?: number }): Promise<DanmakuCorpusInfo> {
    const all = await this.readAllUnlocked()
    const totalBytes = await this.measureBytesUnlocked()
    const byTone = {
      roast: all.roast.length,
      encourage: all.encourage.length,
      custom: all.custom.length
    }
    const totalLines = byTone.roast + byTone.encourage + byTone.custom
    const limit = options.limit ?? MAX_DEFAULT_RETURNED
    const pool = options.tone
      ? all[options.tone]
      : [...all.roast, ...all.encourage, ...all.custom]
    const entries = limit === 0
      ? []
      : [...pool].sort((a, b) => b.createdAt - a.createdAt).slice(0, limit)
    return { dir: this.dir, totalBytes, totalLines, byTone, entries }
  }

  private async readToneUnlocked(tone: DanmakuTone): Promise<DanmakuCorpusEntry[]> {
    try {
      const raw = await readFile(toneFile(this.dir, tone), 'utf8')
      const parsed = CorpusFile.safeParse(JSON.parse(raw))
      return parsed.success ? parsed.data.entries : []
    } catch {
      return []
    }
  }

  private async readAllUnlocked(): Promise<Record<DanmakuTone, DanmakuCorpusEntry[]>> {
    const [roast, encourage, custom] = await Promise.all([
      this.readToneUnlocked('roast'),
      this.readToneUnlocked('encourage'),
      this.readToneUnlocked('custom')
    ])
    return { roast, encourage, custom }
  }

  private async writeToneUnlocked(tone: DanmakuTone, entries: readonly DanmakuCorpusEntry[]): Promise<void> {
    const file = toneFile(this.dir, tone)
    if (entries.length === 0) {
      await unlink(file).catch(() => {})
      return
    }
    const tmp = `${file}.tmp.${process.pid}.${this.now()}`
    await writeFile(tmp, JSON.stringify({ version: 1, entries }), 'utf8')
    await rename(tmp, file)
  }

  private async measureBytesUnlocked(): Promise<number> {
    let total = 0
    for (const tone of DANMAKU_TONES) {
      try {
        const info = await stat(toneFile(this.dir, tone))
        if (info.isFile()) total += info.size
      } catch {
        // Missing tone file contributes 0 bytes.
      }
    }
    return total
  }

  private async pruneToTargetUnlocked(all: Record<DanmakuTone, DanmakuCorpusEntry[]>, targetBytes: number): Promise<void> {
    const dirty = new Set<DanmakuTone>()
    for (let guard = 0; guard < 16; guard++) {
      const current = await this.measureBytesUnlocked()
      if (current <= targetBytes) break

      // Drop oldest entries proportionally across tones so no single tone is wiped unfairly.
      const total = DANMAKU_TONES.reduce((sum, tone) => sum + all[tone].length, 0)
      if (total === 0) break
      const dropRatio = Math.min(0.6, Math.max(0.2, 1 - targetBytes / Math.max(1, current)))
      for (const tone of DANMAKU_TONES) {
        const list = all[tone]
        if (list.length === 0) continue
        list.sort((a, b) => a.createdAt - b.createdAt)
        const dropCount = Math.max(1, Math.ceil(list.length * dropRatio))
        list.splice(0, dropCount)
        dirty.add(tone)
      }
      for (const tone of dirty) {
        await this.writeToneUnlocked(tone, all[tone])
      }
      dirty.clear()
    }
  }
}
