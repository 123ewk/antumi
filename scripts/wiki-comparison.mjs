import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Conversation, wikiHintMessage } from '../packages/protocol/src/index.ts'
import { ProjectWikiStore } from '../packages/core/src/wiki/wiki-store.ts'
import { ProjectWikiService } from '../packages/core/src/wiki/wiki-service.ts'
import { wikiToolsOverCore } from '../packages/core/src/wiki/mcp-wiki-tools.ts'
import { cases, topics } from './wiki-business.mjs'

const revision = '1b75b5cb8e5332f00b49e68d7fa8f73dca30c901'
const options = { encoding: 'utf8', windowsHide: true, timeout: 60000, maxBuffer: 8 * 1024 * 1024 }
const git = (cwd, ...args) => execFileSync('git', ['-c', 'core.autocrlf=false', ...args], { ...options, cwd }).replaceAll('\r\n', '\n')
const budgets = [1024, 2048, 4096]

export function evidencePrefixes(output, evidence) {
  const lines = output.match(/[^\n]+\n?/g) ?? []
  return evidence.map(([file, fragment]) => {
    const index = lines.findIndex(line => line.startsWith(file) && /^([:-])\d+\1/.test(line.slice(file.length)) && line.includes(fragment))
    assert.ok(index >= 0, `Missing source evidence: ${file} ${fragment}`)
    return lines.slice(0, index + 1).join('')
  })
}

export function summarizeBudget(tasks, fixed, budget) {
  const hits = tasks.map(task => task.filter(cost => fixed + cost <= budget).length)
  return {
    any: hits.filter(Boolean).length,
    complete: hits.filter((count, index) => count === tasks[index].length).length,
    facts: hits.reduce((sum, count) => sum + count, 0)
  }
}

export function tokenize(texts) {
  const script = fileURLToPath(new URL('./wiki-budget.py', import.meta.url))
  const counts = JSON.parse(execFileSync(process.env.PYTHON || 'python', ['-X', 'utf8', script, '--count'],
    { ...options, input: JSON.stringify([...texts]) }))
  assert.equal(counts.length, texts.size)
  const tokens = new Map([...texts].map((text, index) => [text, counts[index]]))
  return text => tokens.get(text)
}

async function snapshot(service, conv) {
  const scope = await service.scopeForConversation(conv)
  const dir = await service.wikiDirFor(conv)
  const note = await service.startNoteFor(conv)
  const tools = scope.access === 'none' ? [] : wikiToolsOverCore(assert.fail, conv.id, scope.access).map(tool => tool.spec)
  const map = dir ? await readFile(join(dir, 'MAP.md'), 'utf8') : ''
  const overview = dir ? await readFile(join(dir, 'ai/flows/project-overview.md'), 'utf8') : ''
  const pages = []
  for (const topic of topics) {
    const path = `ai/flows/${topic.id}.md`
    if (map.includes('`' + path + '`')) pages.push(await readFile(join(dir, path), 'utf8'))
  }
  return { note: note?.replaceAll(dir, '/wiki') ?? '', tools: tools.length ? JSON.stringify(tools) : '', map, pages, overview,
    access: scope.access, published: scope.populatedPages }
}

export function search(root, task, page) {
  const files = page ? [...page.matchAll(/`(packages\/[\w./-]+\.ts)`/g)].map(match => match[1])
    : ['packages/core/src', 'packages/protocol/src', ':!*.test.*', ':!*.spec.*']
  assert.ok(files.length)
  const output = git(root, 'grep', '--no-color', '-n', '-C', '4', '-E', '-e', task.pattern, '--', ...files)
  return { output, prefixes: evidencePrefixes(output, task.evidence) }
}

async function probe(service, conv) {
  const files = ['conversation-auto-archive.ts', 'attachment-sweep.ts', 'chat-host.ts', 'task-service.ts', 'schedule.ts', 'worktree-service.ts']
  const controls = ['main.ts 在哪里？', 'index.ts 在哪里？', '修改 chat-host.ts', 'chat-host.ts 和 schedule.ts 在哪里？', 'missing-file.ts 在哪里？']
  const paths = []
  for (const file of files) {
    const question = file + ' 在哪里？'
    const hints = (await service.matchHintForMessage(conv, question))?.hints ?? []
    const expected = git(conv.workspacePath, 'ls-files', '--', '**/' + file).trim()
    assert.ok(expected && !expected.includes('\n'))
    const prompt = wikiHintMessage(hints, question).slice(0, -question.length)
    if (prompt) assert.ok(prompt.includes(expected))
    paths.push({ file, prompt, lookup: prompt ? '' : expected + '\n' })
  }
  for (const question of [...controls, ...cases.map(task => task.question)]) {
    assert.equal(await service.matchHintForMessage(conv, question), null, question)
  }
  return { paths, silentControls: controls.length, silentQuestions: cases.length }
}

function report(state, searches, pages, tokens) {
  const start = tokens(state.note)
  const tools = tokens(state.tools)
  const map = tokens(state.map)
  const fixed = start + tools + map
  const costs = searches.map(({ prefixes }, index) => prefixes.map(text => tokens(text) + tokens(pages[index] ?? '')))
  const budgetResults = overhead => Object.fromEntries(budgets.map(limit => [limit, summarizeBudget(costs, overhead, limit)]))
  const rows = searches.map(({ output }, index) => ({
    topic: cases[index].topic, page: tokens(pages[index] ?? ''), source: tokens(output),
    first: fixed + Math.min(...costs[index]), complete: fixed + Math.max(...costs[index]),
    all: fixed + tokens(pages[index] ?? '') + tokens(output)
  }))
  const { paths, silentControls, silentQuestions } = state.probe
  const filenames = { direct: paths.filter(row => row.prompt).length, searches: paths.filter(row => row.lookup).length,
    hints: paths.reduce((sum, row) => sum + tokens(row.prompt), 0), results: paths.reduce((sum, row) => sum + tokens(row.lookup), 0) }
  return { access: state.access, published: state.published, start, tools, map, filenames, silentControls, silentQuestions,
    byBudget: budgetResults(fixed), excludingToolSchemas: budgetResults(fixed - tools), rows,
    separateStagesFullResults: rows.reduce((sum, row) => sum + row.all, 0),
    sharedStageFullResults: fixed + rows.reduce((sum, row) => sum + row.page + row.source, 0) }
}

async function compare(service, conv, storage) {
  const root = conv.workspacePath
  const states = {}
  for (const mode of ['off', 'cold', 'ready']) {
    if (mode === 'cold') {
      service.setEnabled(true)
      await service.setProject({ projectPath: root, enabled: true, automationMode: 'manual' })
    }
    if (mode === 'ready') {
      for (const { id, title, summary, sources, body } of topics) {
        await service.savePageManual({ projectPath: root, pageId: 'flows/' + id, title, summary, sources, density: 'compact',
          markdown: `## 调用链与边界\n\n${body}\n\n## 关键文件\n\n` + sources.map(path => '- `' + path + '`').join('\n') })
      }
    }
    states[mode] = { ...await snapshot(service, conv), probe: await probe(service, conv) }
    if (mode === 'off') assert.equal(existsSync(storage), false)
  }
  const { off, cold, ready } = states
  assert.equal(off.access, 'none')
  assert.equal(off.probe.paths.some(row => row.prompt), false)
  assert.equal(cold.published, 1)
  assert.equal(cold.probe.paths.some(row => row.prompt), false)
  const commands = ['dev', 'typecheck', 'test', 'build']
  const manifest = await readFile(join(root, 'package.json'), 'utf8')
  const pkg = JSON.parse(manifest)
  for (const command of commands) {
    assert.ok(pkg.scripts[command] && cold.overview.includes('`pnpm ' + command + '`'), command)
  }
  assert.equal(ready.pages.length, topics.length)
  assert.equal(ready.probe.paths.filter(row => row.prompt).length, ready.probe.paths.length)
  const selected = cases.map(task => ready.pages[topics.findIndex(topic => topic.id === task.topic)])
  const wrong = [...selected.slice(1), selected[0]]
  const broad = cases.map(task => search(root, task))
  const scoped = cases.map((task, index) => search(root, task, selected[index]))
  const texts = new Set(['', manifest, cold.overview, ...selected])
  for (const state of Object.values(states)) {
    for (const text of [state.note, state.tools, state.map]) texts.add(text)
    for (const { prompt, lookup } of state.probe.paths) texts.add(prompt).add(lookup)
  }
  for (const { output, prefixes } of [...broad, ...scoped]) {
    texts.add(output)
    for (const prefix of prefixes) texts.add(prefix)
  }
  const tokens = tokenize(texts)
  return { revision, encoding: 'o200k_base', facts: cases.reduce((sum, task) => sum + task.evidence.length, 0),
    setup: { commands, manifest: tokens(manifest), overview: tokens(cold.overview) },
    off: report(off, broad, [], tokens), cold: report(cold, broad, [], tokens),
    ready: report(ready, scoped, selected, tokens), wrongThenFallback: report(ready, broad, wrong, tokens) }
}

async function main() {
  const home = await mkdtemp(join(tmpdir(), 'wiki-ab-'))
  process.env.ANTUMI_HOME = home
  const root = join(home, 'antumi')
  const storage = join(home, 'wikis')
  const noop = () => {}
  let service
  let modelCalls = 0
  try {
    git('.', 'clone', '--quiet', '--shared', '--no-checkout', '--', '.', root)
    git(root, 'checkout', '--quiet', '--detach', revision)
    assert.equal(git(root, 'rev-parse', 'HEAD').trim(), revision)
    assert.equal(existsSync(join(root, 'packages/core/src/wiki')), false)
    service = new ProjectWikiService(new ProjectWikiStore(storage), {
      resolveProject: async folder => folder, changed: noop, draftsChanged: noop, jobChanged: noop,
      runModel: async () => { modelCalls++; assert.fail('Unexpected model request') }
    })
    const conv = Conversation.parse({ id: '11111111-1111-4111-8111-111111111111', title: 'fixture', titleLocked: false,
      managedWorkspace: false, agent: 'claude', workspacePath: root, projectPaths: [root], sessionId: null,
      starting: false, createdAt: 1, updatedAt: 1 })
    const data = await compare(service, conv, storage)
    service.setEnabled(false)
    assert.equal(await service.wikiDirFor(conv), null)
    assert.equal(await service.startNoteFor(conv), null)
    assert.equal(await service.matchHintForMessage(conv, 'chat-host.ts 在哪里？'), null)
    assert.equal(modelCalls, 0)
    if (process.argv.includes('--check')) {
      const saved = new URL('../docs/project-wiki-evidence/comparison.json', import.meta.url)
      assert.deepEqual(data, JSON.parse(await readFile(saved, 'utf8')))
    }
    console.log(JSON.stringify(data, null, 2))
  } finally {
    service?.close()
    await rm(home, { recursive: true, force: true, maxRetries: 3 })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main()
