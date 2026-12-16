// Entry point: node --import tsx scripts/wiki-benchmark.mjs --journey [--tokens]
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const core = 'packages/core/src/wiki/'
const protocol = 'packages/protocol/src/project-wiki.ts'
const tasks = [
  ['parseWikiModelReply 定义在哪？', 'parseWikiModelReply', core + 'wiki-maintainer.ts'],
  ['Where is diffOutputHasStructuralChange defined?', 'diffOutputHasStructuralChange', core + 'wiki-service.ts'],
  ['类 WikiFileTracker 在哪里定义？', 'WikiFileTracker', core + 'wiki-file-tracker.ts'],
  ['renderOverviewMarkdown 这个函数在哪里实现？', 'renderOverviewMarkdown', core + 'wiki-topology.ts'],
  ['wikiToolsOverCore 的定义在哪？', 'wikiToolsOverCore', core + 'mcp-wiki-tools.ts'],
  ['availableWikiSummaryAgents 在哪里？', 'availableWikiSummaryAgents', core + 'wiki-model-runner.ts'],
  ['谁调用了 buildModuleTopology？', 'buildModuleTopology', core + 'wiki-topology.ts', [core + 'wiki-service.ts']],
  ['谁调用了 classifyWikiFreshness？', 'classifyWikiFreshness', protocol, [core + 'wiki-service.ts']],
  ['谁调用了 formatWikiIndexText？', 'formatWikiIndexText', protocol,
    [core + 'mcp-wiki-tools.ts', 'packages/desktop/src/renderer/src/wiki/WikiPanel.tsx']]
]
const descriptions = [
  ['Wiki 的模型输出无法解析时在哪里重试？', 'wiki-maintainer.ts'],
  ['Wiki 按什么规则判断文件是不是测试文件？', 'wiki-file-tracker.ts'],
  ['Wiki 概览里的开发脚本列表是怎么生成的？', 'wiki-topology.ts'],
  ['Wiki 草稿被用户接受的入口在哪？', 'wiki-service.ts'],
  ['Wiki 的 MCP 读取工具定义在哪里？', 'mcp-wiki-tools.ts'],
  ['Wiki 整理时怎样选择可用的智能体？', 'wiki-model-runner.ts']
]
const options = { encoding: 'utf8', windowsHide: true, timeout: 10000 }

async function checkTarget(root, [question, name, file, callers = []]) {
  const lines = (await readFile(join(root, file), 'utf8')).split(/\r?\n/)
  const definition = new RegExp('^export (?:async )?(?:class|function) ' + name + '\\b')
  const line = lines.findIndex(text => definition.test(text)) + 1
  assert.ok(line && question.includes(name), 'Update fixture: ' + name)
  for (const caller of callers) {
    const source = await readFile(join(root, caller), 'utf8')
    assert.ok(source.includes(name + '('), 'Missing caller: ' + caller)
  }
  return { question, name, file, line, callers }
}

async function ask(svc, conv, render, question) {
  const result = await svc.matchHintForMessage(conv, question)
  if (!result) return ''
  for (const hint of result.hints) if (hint.filePath) hint.filePath = '/wiki/' + hint.pageId + '.md'
  const text = render(result.hints, question).slice(0, -question.length)
  // The earlier PR only recorded page IDs. Current conversations record the rendered targets.
  svc.markHintsSent(result.repoKey, conv.id, 'direct' in result.hints[0] ? result.hints : result.pageIds)
  return text
}

function countTokens(texts) {
  const script = fileURLToPath(new URL('./wiki-budget.py', import.meta.url))
  const counts = JSON.parse(execFileSync(process.env.PYTHON || 'python', ['-X', 'utf8', script, '--count'],
    { ...options, input: JSON.stringify(texts), timeout: 30000 }))
  assert.equal(counts.length, texts.length)
  return counts
}

export async function runJourney(svc, conversation, inputs, render) {
  const root = conversation.workspacePath
  const targets = await Promise.all(tasks.map(task => checkTarget(root, task)))
  const modes = { off: [], on: [] }
  const report = {}
  for (let round = 0; round < 3; round++) {
    for (const mode of round % 2 ? ['on', 'off'] : ['off', 'on']) {
      const enabled = mode === 'on'
      svc.setEnabled(enabled)
      const conv = { ...conversation, id: randomUUID() }
      const rows = []
      const prefixes = []
      const searches = []
      const start = performance.now()
      for (const { question, name, file, line, callers } of targets) {
        const prefix = await ask(svc, conv, render, question)
        const exact = prefix.includes(file + ':' + line + ' ' + name)
        const pair = callers.length ? exact && callers.every(caller => prefix.includes(caller)) : undefined
        const direct = pair ?? exact
        prefixes.push(prefix)
        if (!direct) {
          // Only the name in the question goes to Git. Gold paths are for scoring only.
          const hits = execFileSync('git', ['--no-pager', 'grep', '--no-color', '-n', '-w', '-F', '-e', name,
            '--', 'packages/**/*.ts', 'packages/**/*.tsx', ':!*.test.*', ':!*.spec.*'],
          { ...options, cwd: root }).replaceAll('\r\n', '\n')
          assert.ok(hits.includes(file + ':' + line + ':'), 'Missing definition: ' + name)
          for (const caller of callers) {
            assert.ok(hits.split('\n').some(hit => hit.startsWith(caller + ':') && hit.includes(name + '(')))
          }
          searches.push(hits)
        }
        rows.push({ name, file, line, callers, exact, pair, searched: !direct })
      }
      modes[mode].push(Math.round(performance.now() - start))
      if (round) {
        assert.deepEqual(rows, report[mode].rows, 'Results varied across repetitions')
        continue
      }
      const summary = {
        definitions: rows.filter(row => !row.callers.length && row.exact).length,
        pairs: rows.filter(row => row.pair).length,
        extraSearches: searches.length
      }
      if (process.argv.includes('--tokens')) {
        const [startNote, tools, ...rest] = countTokens([
          enabled ? inputs.start : '', enabled ? inputs.allTools : '', ...prefixes, ...searches
        ])
        let hints = 0
        let results = 0
        let searchIndex = prefixes.length
        const cumulative = rows.map((row, i) => {
          hints += rest[i]
          if (row.searched) results += rest[searchIndex++]
          return startNote + tools + hints + results
        })
        summary.tokens = { startNote, tools, hints, results, total: cumulative.at(-1), cumulative }
      }
      report[mode] = { summary, rows }
    }
  }
  for (const [mode, times] of Object.entries(modes)) {
    report[mode].summary.ms = times
    report[mode].summary.medianMs = [...times].sort((a, b) => a - b)[1]
  }
  svc.setEnabled(true)
  report.descriptions = []
  for (const [question, filename] of descriptions) {
    const prefix = await ask(svc, { ...conversation, id: randomUUID() }, render, question)
    report.descriptions.push({ question, file: core + filename, direct: prefix.includes(core + filename) })
  }
  return report
}
