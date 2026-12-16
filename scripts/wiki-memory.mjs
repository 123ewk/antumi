import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Conversation, wikiLessons } from '../packages/protocol/src/index.ts'
import { ProjectWikiService } from '../packages/core/src/wiki/wiki-service.ts'
import { ProjectWikiStore } from '../packages/core/src/wiki/wiki-store.ts'
import { wikiToolsOverCore } from '../packages/core/src/wiki/mcp-wiki-tools.ts'
import { search, tokenize } from './wiki-comparison.mjs'

const revision = '0a90b37a7910a72e9849f87d70bbd735f52c656f'
const files = ['main.ts', 'conversation-auto-archive.ts', 'conversation-store.ts'].map(name => 'packages/core/src/' + name)
const question = '刚恢复的旧对话怎样既不被马上收走，又不改变列表顺序？说明触发路径、失败方案和验证办法。'
const home = await mkdtemp(join(tmpdir(), 'wiki-memory-'))
process.env.ANTUMI_HOME = home
const root = join(home, 'antumi')
const storage = join(home, 'wikis')
const git = (cwd, ...args) => execFileSync('git', ['-c', 'core.autocrlf=false', ...args],
  { cwd, encoding: 'utf8', windowsHide: true, timeout: 60000 }).trim()

function checkRestored(updated, restored) {
  const db = new DatabaseSync(':memory:')
  try {
    db.exec('CREATE TABLE conversations(id TEXT, updated_at INTEGER, restored_at INTEGER)')
    const add = db.prepare('INSERT INTO conversations VALUES(?, ?, ?)')
    add.run('restored', updated, restored)
    add.run('recent', 80, null)
    const eligible = db.prepare('SELECT id FROM conversations WHERE MAX(updated_at, COALESCE(restored_at, 0)) < ?').all(50)
    const first = db.prepare('SELECT id FROM conversations ORDER BY updated_at DESC LIMIT 1').get().id
    return { staysVisible: eligible.length === 0, keepsOrder: first === 'recent' }
  } finally {
    db.close()
  }
}

function conversation() {
  return Conversation.parse({ id: randomUUID(), title: '恢复对话', titleLocked: false, managedWorkspace: false, agent: 'claude',
    workspacePath: root, projectPaths: [root], sessionId: null, starting: false, createdAt: 1, updatedAt: 1 })
}

const author = conversation()
const calls = []
const noop = () => {}
const symptom = '旧对话刚恢复又被归档'
const attempts = ['只清归档标记会再次命中', '改更新时间会打乱排序']
const fix = '单记 restored_at，按两个时间的较大值筛闲置'
const verification = '确认恢复后仍可见且列表顺序不变'
const lesson = [symptom, attempts.join('；'), fix, verification].join('｜')
const flow = 'main.ts → ConversationAutoArchive.run → ConversationStore.idleSince → setArchived'
const decision = '恢复不等于新消息，不能改变按 updated_at 排列的顺序'

function createService() {
  const store = new ProjectWikiStore(storage)
  const service = new ProjectWikiService(store, {
    resolveProject: async folder => folder, conversationFor: id => id === author.id ? author : null,
    changed: noop, draftsChanged: noop, jobChanged: noop, pageCooldownMs: 0,
    runModel: async (_, prompt) => {
      const fact = [symptom, ...attempts, fix, verification].every(value => prompt.includes(value))
        ? lesson : [flow, decision].find(value => prompt.includes(value))
      assert.ok(fact, 'The maintenance input lost the historical evidence')
      const heading = fact === lesson ? '排障经验' : fact === flow ? '核心链路' : '决策结论'
      calls.push(heading)
      const title = fact === lesson ? '旧对话的恢复' : fact === flow ? '闲置归档链路' : '恢复时间和消息时间分离'
      const sources = fact === flow ? files : files.slice(-1)
      const text = 'TITLE: ' + title + '\nSUMMARY: ' + title + '\n\n## ' + heading + '\n\n- ' + fact +
        '\n\n## 关键文件\n\n' + sources.map(source => '- `' + source + '`').join('\n')
      return { text, model: 'fixture' }
    }
  })
  return { store, service }
}

const investigation = {
  pattern: 'autoArchive|idleSince|restored_at|ORDER BY updated_at DESC',
  evidence: [
    [files[0], 'conversationsStore.idleSince(before)'],
    [files[0], 'conversations.setArchived(id, true)'],
    [files[1], 'this.idleSince(this.now() - days * DAY_MS)'],
    [files[1], 'await this.archive(id)'],
    [files[2], 'SET archived_at = NULL, restored_at = ?'],
    [files[2], 'MAX(updated_at, COALESCE(restored_at, 0))'],
    [files[2], 'ORDER BY updated_at DESC']
  ]
}
const readings = {}
async function recall(service, phase) {
  const reader = conversation()
  assert.equal(await service.matchHintForMessage(reader, question), null)
  const dir = await service.wikiDirFor(reader)
  const map = dir ? await readFile(join(dir, 'MAP.md'), 'utf8') : ''
  const pages = []
  for (const [, file] of map.matchAll(/`(ai\/(?:modules|flows|decisions)\/[a-z0-9-]+\.md)`/g)) {
    if (file === 'ai/flows/project-overview.md') continue
    pages.push(await readFile(join(dir, file), 'utf8'))
  }
  const scope = await service.scopeForConversation(reader)
  const tools = scope.access === 'none' ? [] : wikiToolsOverCore(assert.fail, reader.id, scope.access).map(tool => tool.spec)
  const note = await service.startNoteFor(reader)
  const { prefixes } = search(root, investigation, pages.join('\n'))
  const history = pages.some(page => page.includes(decision)) ? '' :
    git(root, 'log', '-1', '--format=%B', '-S', 'restored_at', '--', files[2]).replaceAll('\r\n', '\n')
  if (history) assert.match(history, /not\s+activity for the list's order/)
  readings[phase] = { navigation: [note?.replaceAll(dir, '/wiki') ?? '', tools.length ? JSON.stringify(tools) : '', map, ...pages],
    prefixes, history }
  const text = pages.join('\n').replaceAll('`', '')
  const record = wikiLessons(text)[0]
  return {
    symptomInMap: map.includes('旧对话刚恢复又被归档'),
    chain: text.includes(flow), decision: text.includes(decision),
    failedAttempts: attempts.filter(reason => record?.failed.includes(reason)).length,
    fix: Boolean(record?.fix.includes('restored_at')), verification: Boolean(record?.check.includes('列表顺序不变'))
  }
}

function readingCosts() {
  const texts = new Set(Object.values(readings).flatMap(r => [...r.navigation, ...r.prefixes, r.history]))
  const tokens = tokenize(texts)
  return Object.fromEntries(Object.entries(readings).map(([phase, r]) => {
    const navigation = r.navigation.reduce((sum, part) => sum + tokens(part), 0)
    const costs = r.prefixes.map(prefix => navigation + tokens(prefix))
    const allSource = Math.max(...costs)
    return [phase, { navigation, sourcePointsWithin4096: costs.filter(cost => cost <= 4096).length,
      allSource, history: tokens(r.history), sourceAndDecision: allSource + tokens(r.history) }]
  }))
}

const initial = createService()
let service = initial.service
try {
  git('.', 'clone', '--shared', '--quiet', '--no-checkout', '--', '.', root)
  git(root, 'checkout', '--detach', '--quiet', revision)
  const [main, sweep, source] = await Promise.all(files.map(file => readFile(join(root, file), 'utf8')))
  assert.ok(main.includes('conversationsStore.idleSince(before)') && main.includes('conversations.setArchived(id, true)'))
  assert.ok(sweep.includes('this.idleSince(this.now() - days * DAY_MS)') && sweep.includes('await this.archive(id)'))
  assert.ok(source.includes('MAX(updated_at, COALESCE(restored_at, 0))') && source.includes('ORDER BY updated_at DESC'))
  assert.ok(source.includes('SET archived_at = NULL, restored_at = ?'))
  assert.match(git(root, 'log', '-1', '--format=%B'), /not\s+activity for the list's order/)
  const alternatives = { clearOnly: checkRestored(10, null), changeOrderTime: checkRestored(100, null), separateTime: checkRestored(10, 100) }
  assert.deepEqual(alternatives, {
    clearOnly: { staysVisible: false, keepsOrder: true },
    changeOrderTime: { staysVisible: true, keepsOrder: false },
    separateTime: { staysVisible: true, keepsOrder: true }
  })
  const off = await recall(service, 'off')
  service.setEnabled(true)
  const { repoKey } = await service.setProject({ projectPath: root, enabled: true, automationMode: 'review' })
  const cold = await recall(service, 'cold')
  const check = (id, passed) => service.observeToolItem(author, { kind: 'tool', stageId: 'test', revision: 1, at: 1,
    id, name: 'Bash', title: 'pnpm test', input: 'pnpm test', status: passed ? 'done' : 'failed', diffs: [], output: null })
  const edit = id => service.observeToolItem(author, { kind: 'tool', stageId: 'test', revision: 1, at: 1,
    id, name: 'Edit', input: null, title: files[2], status: 'done', output: null, diffs: [{ path: files[2], change: 'update', patch: '' }] })
  check('original', alternatives.clearOnly.staysVisible)
  service.observeAnswer(author.id, symptom + '，' + attempts[0])
  edit('sort')
  check('order', alternatives.changeOrderTime.keepsOrder)
  service.observeAnswer(author.id, attempts[1])
  edit('separate')
  check('both', alternatives.separateTime.keepsOrder && alternatives.separateTime.staysVisible)
  service.observeAnswer(author.id, fix + '。' + verification)
  await service.onTurnDone(author)
  await service.flushQuietQueue(root)
  await service.recordNote({ kind: 'topic', conversationId: author.id, fact: flow, evidenceFiles: files })
  await service.recordNote({ kind: 'decision', conversationId: author.id, fact: decision, evidenceFiles: files.slice(-1) })
  await service.flushQuietQueue(root)
  const drafts = initial.store.listDrafts(repoKey, 'pending')
  assert.equal(drafts.length, 3)
  const pending = await recall(service, 'pending')
  assert.deepEqual(pending, cold)
  assert.deepEqual(cold, off)
  for (const draft of drafts) await service.acceptDraft({ draftId: draft.id })
  service.close()
  const reopened = createService()
  service = reopened.service
  service.setEnabled(true)
  const warm = await recall(service, 'warm')
  assert.deepEqual(warm, { symptomInMap: true, chain: true, decision: true, failedAttempts: 2, fix: true, verification: true })
  service.setEnabled(false)
  assert.deepEqual(await recall(service, 'disabledAgain'), off)
  assert.deepEqual(readings.disabledAgain, readings.off)
  delete readings.disabledAgain
  assert.equal(calls.length, 3)
  const data = { revision, question, alternatives, model: 'fixture', drafts: drafts.length, calls: calls.length,
    wikiOnly: { off, cold, pending, warm }, sourcePoints: investigation.evidence.length,
    readingTokens: readingCosts(), liveModelSuccess: null }
  if (process.argv.includes('--check')) {
    const path = new URL('../docs/project-wiki-evidence/memory.json', import.meta.url)
    assert.deepEqual(data, JSON.parse(await readFile(path, 'utf8')))
  }
  console.log(JSON.stringify(data, null, 2))
} finally {
  service.close()
  await rm(home, { recursive: true, force: true, maxRetries: 3 })
}
