// node --import tsx scripts/wiki-navigation.mjs [--tokens]
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { buildWikiMap, renderWikiMarkdown, stripWikiForAgent, WIKI_MAP_BYTES } from '../packages/protocol/src/index.ts'
import previous from '../docs/project-wiki-evidence/followup.json' with { type: 'json' }

const script = name => fileURLToPath(new URL(name, import.meta.url))
const replay = JSON.parse(execFileSync(process.execPath, ['--import', 'tsx', script('wiki-benchmark.mjs'), '--prefixes'],
  { encoding: 'utf8', timeout: 60000, windowsHide: true }))
const prompted = rows => rows.filter(row => row.chars).map(row => row.id)
assert.deepEqual(previous.rows.map(row => row.id), replay.rows.map(row => row.id))
assert.deepEqual(prompted(replay.rows), [34])
assert.equal(replay.rows[33].sourceRank, 1)

function directory(count) {
  const pages = Array.from({ length: count }, (_, i) => {
    const id = String(i + 1).padStart(2, '0')
    const scope = 'packages/core/src/unit-' + id
    return {
      pageId: 'modules/unit-' + id, status: 'fresh', scopePaths: [scope], sources: [scope + '/index.ts'],
      title: '任务调度 ' + id, summary: '任务排队、并发上限、取消后释放资源与恢复条件'
    }
  })
  const { root, groups } = buildWikiMap(pages, 'native')
  const entries = (groups.length ? groups : [root]).join('\n')
  const ids = [...entries.matchAll(/`ai\/([^`]+)\.md`/g)].map(m => m[1])
  assert.deepEqual(ids.sort(), pages.map(p => p.pageId).sort())
  assert.equal((root.match(/`MAP-\d+\.md`/g) ?? []).length, groups.length)
  const sizes = [root, ...groups].map(text => Buffer.byteLength(text))
  assert.ok(sizes.every(size => size <= WIKI_MAP_BYTES))
  return { pages: count, listedOnce: ids.length, groupCount: groups.length, rootBytes: sizes[0], largestFileBytes: Math.max(...sizes) }
}

const facts = ['panel.ts → queue.ts → save.ts', '已归档时丢弃迟到结果，否则旧页可能被恢复。']
const body = [
  '## 0. 图解', '```mermaid', 'flowchart LR', 'A["panel.ts"] -->|提交| B["queue.ts"]',
  'B -->|保存| C["save.ts"]', '```', '## 核心链路', facts[0], '## 踩坑', facts[1]
].join('\n')
const meta = { title: '手动刷新', summary: '排队、保存和归档冲突', density: 'illustrated',
  updatedAt: 1700000000000, lastVerifiedCommit: null, sources: ['panel.ts', 'queue.ts', 'save.ts'] }
const full = renderWikiMarkdown(meta, body)
const agent = '# ' + meta.title + '\n\n' + stripWikiForAgent(body, meta.density) + '\n'
assert.ok(full.includes('mermaid') && !agent.includes('mermaid') && !agent.includes('sources:'))
assert.ok(facts.every(fact => agent.includes(fact)))
const result = {
  questions: replay.rows.length, previousPromptIds: prompted(previous.rows), currentPromptIds: prompted(replay.rows),
  paths: replay.rows.flatMap(row => row.paths), directoryBudgetBytes: WIKI_MAP_BYTES, directories: [4, 30, 80].map(directory),
  example: { fullBytes: Buffer.byteLength(full), agentBytes: Buffer.byteLength(agent), retained: facts }
}
if (process.argv.includes('--tokens')) {
  const texts = [replay.inputs.start, replay.inputs.map, full, agent, ...replay.rows.map(row => row.prefix)]
  const [start, map, fullPage, agentPage, ...prefixes] = JSON.parse(execFileSync(process.env.PYTHON || 'python',
    ['-X', 'utf8', script('wiki-budget.py'), '--count'],
    { input: JSON.stringify(texts), encoding: 'utf8', timeout: 60000, windowsHide: true }))
  result.o200k_base = { start, map, fullPage, agentPage, allPrefixes: prefixes.reduce((a, b) => a + b, 0) }
}
console.log(JSON.stringify(result, null, 2))
