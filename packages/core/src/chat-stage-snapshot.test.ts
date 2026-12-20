import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ChatItem } from '@antumi/protocol'
import { AGENT_ADAPTERS } from './agents'
import { ChatLog } from './chat-log'
import { CHAT_REPLAY_VERSION, ChatStageSnapshot, type StageSummary } from './chat-stage-snapshot'

const ITEMS: ChatItem[] = [
  { id: 'u:1', stageId: 'stage-1', revision: 1, at: 100, kind: 'user', text: 'hello', images: [] },
  { id: 'a:1', stageId: 'stage-1', revision: 1, at: 200, kind: 'assistant', text: 'hi', streaming: false }
]
const SUMMARY: StageSummary = { items: ITEMS, messageIds: new Set(['u:1']), unfinishedTurn: false }

// What replaying every agent's recorded fixtures gives, one entry per CHAT_REPLAY_VERSION. When
// this test fails, replay now gives other items: bump CHAT_REPLAY_VERSION and append the new
// fingerprint, never edit an old one. (A new fixture changes it too.)
const REPLAY_FINGERPRINTS = ['3aeea51a4a0ebdfb57cc685aa0480a68d4add19c2e57d685ccca7f0c4e075dd4']

describe('ChatStageSnapshot', () => {
  let root: string
  let log: string
  let snapshot: ChatStageSnapshot

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'antumi-stage-snapshot-'))
    log = path.join(root, 'conv', 'stages', 'stage-1.jsonl')
    snapshot = ChatStageSnapshot.of(root, 'conv', 'stage-1')
    mkdirSync(path.dirname(log), { recursive: true })
    writeFileSync(log, '{"dir":"exit","at":1,"code":0,"stderr":""}\n')
  })

  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('round-trips what opening a stage needs', () => {
    expect(snapshot.read(log)).toBeNull()
    snapshot.write(log, SUMMARY)
    expect(snapshot.read(log)).toEqual(SUMMARY)
    expect(snapshot.file).toBe(path.join(root, 'conv', 'stages', 'stage-1.items.json'))
    expect(readdirSync(path.dirname(snapshot.file)).some((name) => name.endsWith('.tmp'))).toBe(false)
  })

  it('falls back when the log grows', () => {
    snapshot.write(log, SUMMARY)
    writeFileSync(log, '{"dir":"exit","at":1,"code":0,"stderr":""}\n{"dir":"note","at":2,"level":"info","text":"later"}\n')
    expect(snapshot.read(log)).toBeNull()
  })

  it('falls back when only the mtime changes', () => {
    snapshot.write(log, SUMMARY)
    const later = new Date(Date.now() + 120_000)
    utimesSync(log, later, later)
    expect(snapshot.read(log)).toBeNull()
  })

  it('falls back on a snapshot another replay wrote', () => {
    new ChatStageSnapshot(snapshot.file, CHAT_REPLAY_VERSION + 1).write(log, SUMMARY)
    expect(snapshot.read(log)).toBeNull()
  })

  it('falls back on a corrupt snapshot', () => {
    writeFileSync(snapshot.file, '{"version":2,"items":[]}')
    expect(snapshot.read(log)).toBeNull()
    writeFileSync(snapshot.file, 'not json')
    expect(snapshot.read(log)).toBeNull()
  })

  it('writes nothing, and throws nothing, without a log', () => {
    rmSync(log)
    snapshot.write(log, SUMMARY)
    expect(readdirSync(path.dirname(snapshot.file))).toEqual([])
  })
})

describe('CHAT_REPLAY_VERSION', () => {
  it('changes whenever replaying a log gives other items', () => {
    const agents = path.join(path.dirname(fileURLToPath(import.meta.url)), 'agents')
    const hash = createHash('sha256')
    for (const [kind, adapter] of Object.entries(AGENT_ADAPTERS)) {
      const fixtures = path.join(agents, kind, 'fixtures')
      if (!existsSync(fixtures)) continue
      for (const file of readdirSync(fixtures).filter((name) => name.endsWith('.jsonl')).sort()) {
        const driver = adapter.createDriver('stage', { cwd: '/work', extraDirs: [], resume: null })
        for (const record of new ChatLog(path.join(fixtures, file)).read().records) driver.apply(record)
        hash.update(`${kind}/${file}\n${JSON.stringify(driver.items.list())}\n`)
      }
    }
    expect(REPLAY_FINGERPRINTS).toHaveLength(CHAT_REPLAY_VERSION)
    expect(hash.digest('hex')).toBe(REPLAY_FINGERPRINTS[CHAT_REPLAY_VERSION - 1])
  })
})
