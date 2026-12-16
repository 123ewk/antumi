import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { measurePairs, measureTrace, attempts } from './wiki-observations.mjs'
import rows from './wiki-trace.example.json' with { type: 'json' }

test('paired observations use IDs, retain failures and do not invent missing data', () => {
  const good = { ...rows[0], tools: rows[0].tools.slice(1) }
  const miss = { ...good, id: 2, success: false, tools: [] }
  const unknown = { ...good, id: 3, success: null }
  const scored = measurePairs([good, miss, unknown], [unknown, { ...rows[0], id: 2 }, { ...miss, id: 1 }])
  assert.deepEqual(scored.outcomes, { both: 0, onlyOff: 1, onlyOn: 1, neither: 0, ungraded: 1 })
  assert.equal(scored.pairs[0].on.firstCorrectMs, null)
  assert.equal(scored.pairs[1].on.input, null)
  assert.throws(() => measurePairs([good], [miss]), /mismatch/)
  assert.throws(() => measurePairs([good, good], [good, miss]), /duplicate/)
  assert.throws(() => measurePairs(rows, rows), /disabled/)
})

test('observed reads, unknown metering, failures and missing annotations', () => {
  const result = measureTrace(rows[0])
  assert.equal(result.firstCorrectMs, 180)
  assert.equal(result.toolsToHit, 4)
  assert.equal(result.unrelatedBytes, 57)
  assert.equal(result.fileRank, 2)
  assert.equal(result.verifiedReuse, 1)
  assert.equal(result.cacheRate, null)
  assert.equal(measureTrace({ ...rows[0], success: false }).verifiedReuse, 0)
  assert.equal(measureTrace({ ...rows[0], tools: [] }).firstCorrectMs, null)
  assert.throws(() => measureTrace({ ...rows[0], tools: [{ kind: 'read', ms: 0 }] }))
})

test('includes failed attempts without estimating unknown usage', () => {
  const home = mkdtempSync(join(tmpdir(), 'wiki-attempt-'))
  try {
    const file = join(home, 'synthetic.db')
    const db = new DatabaseSync(file)
    try {
      db.exec('CREATE TABLE small_model_jobs(data TEXT)')
      const save = db.prepare('INSERT INTO small_model_jobs VALUES(?)')
      const common = { kind: 'wiki', startedAt: 1, endedAt: 3, totalTokens: null, metering: null }
      save.run(JSON.stringify({ ...common, state: 'failed' }))
      save.run(JSON.stringify({ ...common, state: 'completed', metering: {
        models: [{ model: null, input: 100, output: 25, cacheRead: 60, cacheWrite: null, cacheWrite1h: null, costUsd: null }],
        calls: 1, callsEstimated: false, reportedCostUsd: null
      }}))
    } finally { db.close() }
    const data = attempts(file)
    assert.equal(data.length, 2)
    assert.equal(data[0].input, null)
    assert.equal(data[1].cacheRate, 0.6)
    assert.equal(data[1].cacheWrite, null)
  } finally { rmSync(home, { recursive: true, force: true }) }
})
