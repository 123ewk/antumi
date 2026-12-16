// Offline evaluator. Only pass an isolated benchmark database and sanitized observations.
import { readFileSync, statSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ModelMetering } from '../packages/protocol/src/index.ts'
import { createRequire } from 'node:module'

const { z } = createRequire(new URL('../packages/core/package.json', import.meta.url))('zod')

const count = z.number().int().nonnegative()
const trace = z.object({
  id: count, success: z.boolean().nullable(), durationMs: count.nullable(),
  tools: z.array(z.object({
    ms: count, kind: z.enum(['wiki', 'read', 'search', 'other']),
    target: z.boolean().optional(), bytes: count.nullable().optional(),
    wikiTokens: count.nullable().optional(), verifiedReuse: z.boolean().optional()
  }).strict()).max(10000),
  usage: ModelMetering.nullable()
}).strict()

function sum(values) {
  return values.some(value => value == null) ? null : values.reduce((a, b) => a + b, 0)
}

function usageFields(usage) {
  const models = usage?.models.length ? usage.models : null
  const total = key => models && sum(models.map(model => model[key]))
  const input = total('input')
  const cacheRead = total('cacheRead')
  return { input, output: total('output'), cacheRead, cacheWrite: total('cacheWrite'),
    cacheRate: input && cacheRead != null ? cacheRead / input : null, reportedUsd: usage?.reportedCostUsd ?? null }
}

export function measureTrace(raw) {
  const { id, success, durationMs, tools, usage } = trace.parse(raw)
  if (tools.some((tool, i) => i && tool.ms < tools[i-1].ms)) throw new Error('events out of order')
  const reads = tools.filter(tool => tool.kind === 'read')
  if (reads.some(tool => tool.target == null)) throw new Error('missing file annotation')
  const index = tools.findIndex(tool => tool.kind === 'read' && tool.target)
  const exploration = tools.slice(0, index < 0 ? tools.length : index)
  const wiki = tools.filter(tool => tool.kind === 'wiki')
  return { id, success, durationMs, fileRank: reads.findIndex(tool => tool.target) + 1,
    firstCorrectMs: tools[index]?.ms ?? null, toolsToHit: index < 0 ? null : index + 1,
    toolsTotal: tools.length, searchesBeforeHit: exploration.filter(tool => tool.kind === 'search').length,
    unrelatedBytes: sum(exploration.filter(tool => tool.kind === 'read').map(tool => tool.bytes)),
    wikiTokens: sum(wiki.map(tool => tool.wikiTokens)),
    verifiedReuse: success == null || wiki.some(tool => tool.verifiedReuse == null) ? null
      : Number(success && wiki.some(tool => tool.verifiedReuse)),
    ...usageFields(usage) }
}

export function measurePairs(off, on) {
  const index = rows => {
    const tasks = rows.map(measureTrace)
    const byId = new Map(tasks.map(task => [task.id, task]))
    if (tasks.length !== byId.size) throw new Error('duplicate task ID')
    return byId
  }
  const baseline = index(off)
  const enabled = index(on)
  if (!baseline.size || baseline.size !== enabled.size) throw new Error('task count mismatch')
  if (off.some(row => row.tools.some(tool => tool.kind === 'wiki'))) throw new Error('Wiki read in disabled arm')
  const outcomes = { both: 0, onlyOff: 0, onlyOn: 0, neither: 0, ungraded: 0 }
  const pairs = []
  for (const [id, before] of baseline) {
    const after = enabled.get(id)
    if (!after) throw new Error('task ID mismatch')
    if (before.success == null || after.success == null) outcomes.ungraded++
    else if (before.success && after.success) outcomes.both++
    else if (before.success) outcomes.onlyOff++
    else if (after.success) outcomes.onlyOn++
    else outcomes.neither++
    pairs.push({ id, off: before, on: after })
  }
  return { outcomes, pairs }
}

export function attempts(file) {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    const job = z.object({
      state: z.enum(['running', 'completed', 'failed', 'interrupted']),
      wikiRun: z.object({ id: z.string().uuid(), phase: z.enum(['new', 'supplement', 'reconcile', 'composite', 'repair', 'condense']), promptChars: count }).optional(),
      startedAt: count, endedAt: count.nullable(), totalTokens: count.nullable(), metering: ModelMetering.nullable()
    })
    const rows = db.prepare("SELECT data FROM small_model_jobs WHERE json_extract(data,'$.kind') = 'wiki' ORDER BY rowid LIMIT 10001").all()
    if (rows.length > 10000) throw new Error('use a smaller benchmark snapshot')
    return rows.map(row => {
      const value = job.parse(JSON.parse(row.data))
      return { run: value.wikiRun?.id ?? null, phase: value.wikiRun?.phase ?? null,
        promptChars: value.wikiRun?.promptChars ?? null, state: value.state, total: value.totalTokens,
        ms: value.endedAt === null ? null : value.endedAt - value.startedAt, ...usageFields(value.metering) }
    })
  } finally {
    db.close()
  }
}

function readTraces(file) {
  if (!file || statSync(file).size > 8 * 1024 * 1024) throw new Error('expected a trace JSON file up to 8 MiB')
  return z.array(trace).max(10000).parse(JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')))
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [file, second, third] = process.argv.slice(2)
  const result = file === '--pair'
    ? measurePairs(readTraces(second), readTraces(third))
    : { tasks: readTraces(file).map(measureTrace), background: second ? attempts(second) : null }
  console.log(JSON.stringify(result, null, 2))
}
