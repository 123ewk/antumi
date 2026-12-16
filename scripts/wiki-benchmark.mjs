// pnpm exec tsx scripts/wiki-benchmark.mjs
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Conversation, buildWikiStartNote, formatWikiIndexText, wikiHintMessage } from '../packages/protocol/src/index.ts'
import { ProjectWikiStore } from '../packages/core/src/wiki/wiki-store.ts'
import { ProjectWikiService } from '../packages/core/src/wiki/wiki-service.ts'
import { wikiToolsOverCore } from '../packages/core/src/wiki/mcp-wiki-tools.ts'
import pages from './wiki-pages.json' with { type: 'json' }
import cases from './wiki-cases.json' with { type: 'json' }

const journey = process.argv.includes('--journey')
const live = journey && !process.argv.includes('--fixed')
const root = resolve(process.argv.find(arg => arg.startsWith('--corpus='))?.slice('--corpus='.length) || '.')
const head = live ? execFileSync('git', ['rev-parse', '--short=12', 'HEAD'],
  { cwd: root, encoding: 'utf8', timeout: 5000, windowsHide: true }).trim() : '492742b6'
const home = await mkdtemp(join(tmpdir(), 'wiki-bench-'))
process.env.ANTUMI_HOME = home
const store = new ProjectWikiStore(home)
const noop = () => {}
const svc = new ProjectWikiService(store, {
  resolveProject: async folder => folder,
  ...(!live && { gitHead: async () => head, gitChangedFiles: async () => [], gitDiffNumstat: async () => [] }),
  changed: noop, draftsChanged: noop, jobChanged: noop,
  runModel: async () => { throw new Error('unexpected model request') }
})
try {
  svc.setEnabled(true)
  const { repoKey } = await svc.canonicalRepo(root)
  for (const page of pages) {
    await store.savePage({ repoKey, ...page, lastVerifiedCommit: head, density: 'compact', status: 'fresh', body: '## Fixture' })
  }
  await svc.setProject({ projectPath: root, enabled: true })
  const conv = Conversation.parse({
    id: '11111111-1111-4111-8111-111111111111', title: 'fixture', titleLocked: false,
    managedWorkspace: false, agent: 'claude', workspacePath: root, projectPaths: [root],
    sessionId: null, starting: false, createdAt: 1, updatedAt: 1
  })
  if (cases.some(([, page, source]) => (page != null && !pages[page]) || (source && !existsSync(join(root, source))))) {
    throw new Error('Fixture references a missing page or source file')
  }
  const rows = []
  for (const [question, target, file] of journey ? [] : cases) {
    const start = performance.now()
    const result = await svc.matchHintForMessage(conv, question)
    const ms = +(performance.now() - start).toFixed(2)
    const hints = result?.hints ?? []
    for (const h of hints) if (h.filePath) h.filePath = '/wiki/' + h.pageId + '.md'
    const prefix = wikiHintMessage(hints, question).slice(0, -question.length)
    const ranked = hints.map(h => pages.findIndex(p => p.pageId === h.pageId))
    const paths = hints.flatMap(h => h.sourcePath ? [h.sourcePath] : [])
    rows.push({ id: rows.length + 1, ranked, paths, pageRank: target === null ? null : ranked.indexOf(target)+1,
      sourceRank: file ? paths.indexOf(file)+1 : null, ms, chars: prefix.length, ...(process.argv.includes('--prefixes') ? { prefix } : {}) })
  }
  function summarize(group) {
    const hits = key => [1,3].map(k => group.filter(r => r[key] > 0 && r[key] <= k).length)
    return { pages: hits('pageRank'), pageN: group.filter(r => r.pageRank !== null).length,
      files: hits('sourceRank'), fileN: group.filter(r => r.sourceRank !== null).length,
      falseTriggers: group.filter(r => r.pageRank === null && r.chars).length,
      controls: group.filter(r => r.pageRank === null).length, chars: group.reduce((n,r) => n+r.chars,0) }
  }
  const toolSpecs = access => JSON.stringify(wikiToolsOverCore(async () => {
    throw new Error('tool invocation is disabled during replay')
  }, conv.id, access).map(tool => tool.spec))
  const inputs = {
    start: buildWikiStartNote(true, true, { wikiDir: '/wiki' }),
    readTools: toolSpecs('read'),
    allTools: toolSpecs('propose'),
    map: await readFile(join(store.repoDir(repoKey), 'MAP.md'), 'utf8'),
    index: formatWikiIndexText({ headCommit: head, entries: store.listPages(repoKey) })
  }
  if (journey) {
    const { runJourney } = await import('./wiki-journey.mjs')
    const data = await runJourney(svc, conv, inputs, wikiHintMessage)
    console.log(JSON.stringify({ live, head, ...data }, null, 2))
  } else {
    console.log(JSON.stringify({
      original: summarize(rows.slice(0, 30)), extra: summarize(rows.slice(30)), rows,
      ...(process.argv.includes('--prefixes') ? { inputs } : {})
    }, null, 2))
  }
} finally {
  svc.close()
  await rm(home, { recursive: true, force: true })
}
