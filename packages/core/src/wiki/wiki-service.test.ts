import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Conversation, type Conversation as ConversationType, type WikiModelChoice } from '@antumi/protocol'
import { ProjectWikiService } from './wiki-service'
import { parseWikiModelReply } from './wiki-maintainer'
import { ProjectWikiStore } from './wiki-store'

function makeConversation(repoPath: string, overrides: Partial<ConversationType> = {}): ConversationType {
  return Conversation.parse({
    id: '11111111-1111-4111-8111-111111111111',
    title: '测试会话',
    titleLocked: false,
    managedWorkspace: false,
    agent: 'claude',
    workspacePath: repoPath,
    projectPaths: [repoPath],
    sessionId: null,
    starting: false,
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  })
}

function validModelJson(title = '核心模块', secret = ''): string {
  return JSON.stringify({
    title,
    summary: '负责核心流程和边界',
    sections: [
      { heading: '## 1. 职责与边界', content: `只处理核心业务，不碰外围逻辑。${secret}` },
      { heading: '## 2. 关键文件表', content: '| 相对路径 | 职责 |\n|---|---|\n| src/auth/index.ts | 核心入口 |' },
      { heading: '## 3. 核心流程与状态流转', content: '1. 校验输入\n2. 写入状态' },
      { heading: '## 4. 隐性约束与踩坑记录', content: '修改接口时同步更新协议校验。' }
    ]
  })
}

describe('ProjectWikiService end-to-end', () => {
  let tmpDir: string
  let wikiRoot: string
  let repoDir: string
  let store: ProjectWikiStore

  beforeEach(async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'antumi-wiki-test-'))
    wikiRoot = path.join(tmpDir, 'wikis')
    repoDir = path.join(tmpDir, 'repo')
    await mkdir(path.join(repoDir, 'src', 'auth'), { recursive: true })
    await writeFile(path.join(repoDir, 'src', 'auth', 'index.ts'), 'export function login() { return true }\n', 'utf8')
    store = new ProjectWikiStore(wikiRoot)
  })

  afterEach(async () => {
    store.close()
    await rm(tmpDir, { recursive: true, force: true })
  })

  it('keeps zero disk/prompt overhead while globally disabled', async () => {
    const svc = new ProjectWikiService(store, {
      changed: () => {},
      draftsChanged: () => {},
      jobChanged: () => {},
      runModel: async () => ({ text: validModelJson(), model: 'test-model' }),
      resolveProject: async (folder) => folder,
      gitHead: async () => 'aaa1111',
      gitChangedFiles: async () => []
    })
    const conv = makeConversation(repoDir)
    expect(svc.isEnabled()).toBe(false)
    expect(await svc.startNoteFor(conv)).toBeNull()
    expect((await svc.scopeForConversation(conv)).access).toBe('none')
    // Independent wiki.sqlite must not even exist on disk while disabled.
    expect(existsSync(path.join(wikiRoot, 'wiki.sqlite'))).toBe(false)
    svc.close()
  })

  it('builds a 0-token skeleton, enforces multi-agent access matrix, and flags real-time git staleness', async () => {
    let modelCalls = 0
    let currentHead = 'aaa1111'
    let changedFiles: string[] = []
    const svc = new ProjectWikiService(store, {
      changed: () => {},
      draftsChanged: () => {},
      jobChanged: () => {},
      runModel: async () => {
        modelCalls++
        return { text: validModelJson(), model: 'gpt-5-mini' }
      },
      resolveProject: async (folder) => folder,
      gitHead: async () => currentHead,
      gitChangedFiles: async () => changedFiles
    })
    svc.setEnabled(true)

    const proj = await svc.setProject({ projectPath: repoDir, enabled: true })
    expect(proj.enabled).toBe(true)
    expect(modelCalls).toBe(0) // Cold-start skeleton uses 0 tokens.

    const idx = await svc.index({ projectPath: repoDir })
    expect(idx.entries.some((e) => e.pageId === 'modules/src-auth' && e.status === 'empty')).toBe(true)

    // Access matrix: ordinary dev -> propose; sub-delegation / squad / group chat / read-only -> read; helper -> none.
    expect((await svc.scopeForConversation(makeConversation(repoDir))).access).toBe('propose')
    expect((await svc.scopeForConversation(makeConversation(repoDir, { agentCallId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }))).access).toBe('read')
    expect((await svc.scopeForConversation(makeConversation(repoDir, { squadRunId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' }))).access).toBe('read')
    expect((await svc.scopeForConversation(makeConversation(repoDir, { discussionId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' }))).access).toBe('read')
    expect((await svc.scopeForConversation(makeConversation(repoDir, { workspaceReadOnly: true }))).access).toBe('read')
    expect((await svc.scopeForConversation(makeConversation(repoDir, { helperOf: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' }))).access).toBe('none')

    // Empty skeleton skips read-only sessions (0 tokens), but gives propose-capable sessions
    // a short cold-start wiki_propose hint so Wiki does not deadlock at 0 pages.
    expect(await svc.startNoteFor(makeConversation(repoDir, { workspaceReadOnly: true }))).toBeNull()
    const coldNote = await svc.startNoteFor(makeConversation(repoDir))
    expect(coldNote).toContain('wiki_propose')
    expect(coldNote).toContain('暂无需调用')
    await svc.savePageManual({
      projectPath: repoDir,
      pageId: 'modules/src-auth',
      title: '认证模块',
      summary: '登录与会话鉴权',
      sources: ['src/auth/index.ts'],
      markdown: '## 1. 职责与边界\n\n处理登录。\n\n## 2. 关键文件表\n\n| src/auth/index.ts | 入口 |\n\n## 3. 核心流程与状态流转\n\n1. 登录\n\n## 4. 隐性约束与踩坑记录\n\n无。'
    })
    const note = await svc.startNoteFor(makeConversation(repoDir))
    expect(note).toContain('wiki_index')

    // Simulate a newer git commit touching src/auth/index.ts -> immediate stale warning on read.
    currentHead = 'bbb2222'
    changedFiles = ['src/auth/index.ts']
    const staleRead = await svc.readPage({ projectPath: repoDir, pageId: 'modules/src-auth', recordRead: true })
    expect(staleRead.page.status).toBe('stale')
    expect(staleRead.staleWarning).toContain('src/auth/index.ts')
    const afterRead = (await svc.index({ projectPath: repoDir })).entries.find((entry) => entry.pageId === 'modules/src-auth')
    expect(afterRead?.readCount).toBe(1)
    expect(afterRead?.lastReadAt).toEqual(expect.any(Number))

    // If all linked source files are deleted from disk, agent read is refused as archived.
    await unlink(path.join(repoDir, 'src', 'auth', 'index.ts'))
    await expect(svc.readPage({ projectPath: repoDir, pageId: 'modules/src-auth', recordRead: true })).rejects.toThrow(/已作废/)
    svc.close()
  })

  it('lists only populated pages in the start note, in pageId order, never skeletons or archived pages', async () => {
    await mkdir(path.join(repoDir, 'src', 'billing'))
    await writeFile(path.join(repoDir, 'src', 'billing', 'index.ts'), 'export function charge() { return 1 }\n', 'utf8')
    await writeFile(path.join(repoDir, 'src', 'auth', 'legacy.ts'), 'export const legacy = true\n', 'utf8')
    const svc = new ProjectWikiService(store, {
      changed: () => {},
      draftsChanged: () => {},
      jobChanged: () => {},
      runModel: async () => ({ text: validModelJson(), model: 'test-model' }),
      resolveProject: async (folder) => folder,
      gitHead: async () => 'aaa1111',
      gitChangedFiles: async () => []
    })
    svc.setEnabled(true)
    await svc.setProject({ projectPath: repoDir, enabled: true })
    const markdown = '## 1. 职责与边界\n\n处理登录。\n\n## 2. 关键文件表\n\n| 相对路径 | 职责 |\n\n## 3. 核心流程与状态流转\n\n1. 登录\n\n## 4. 隐性约束与踩坑记录\n\n无。'
    // Saved out of pageId order on purpose: the note must come out sorted either way.
    await svc.savePageManual({ projectPath: repoDir, pageId: 'modules/src-auth', title: '认证模块', summary: '登录与会话鉴权', sources: ['src/auth/index.ts'], markdown })
    await svc.savePageManual({ projectPath: repoDir, pageId: 'decisions/session-design', title: '会话设计', summary: '为什么用会话', sources: ['src/auth/legacy.ts'], markdown })
    await svc.savePageManual({ projectPath: repoDir, pageId: 'modules/src-billing', title: '计费模块', summary: '旧计费', sources: ['src/billing/index.ts'], markdown })
    await unlink(path.join(repoDir, 'src', 'billing', 'index.ts'))
    await expect(svc.readPage({ projectPath: repoDir, pageId: 'modules/src-billing', recordRead: true })).rejects.toThrow(/已作废/)

    const note = await svc.startNoteFor(makeConversation(repoDir))
    const listed = note?.slice(note.indexOf('已整理页面：')) ?? ''
    expect(listed).toBe('已整理页面：decisions/session-design(会话设计)、modules/src-auth(认证模块)。')
    expect(note).not.toContain('modules/src-billing')
    expect(note).not.toContain('src-billing')
    expect(note).not.toContain('等共')
    svc.close()
  })

  it('respects user-chosen model override, draft vs auto-fact policy, secret rejection, and external taint isolation', async () => {
    const seenChoices: WikiModelChoice[] = []
    let nextReply = validModelJson('认证模块')
    let tainted = false
    const conv = makeConversation(repoDir)
    const svc = new ProjectWikiService(store, {
      changed: () => {},
      draftsChanged: () => {},
      jobChanged: () => {},
      runModel: async (choice) => {
        seenChoices.push(choice)
        return { text: nextReply, model: choice.mode === 'provider' ? choice.model : 'auto-model' }
      },
      isConversationTainted: () => tainted,
      conversationFor: (id) => (id === conv.id ? conv : null),
      resolveProject: async (folder) => folder,
      gitHead: async () => 'ccc3333',
      gitChangedFiles: async () => []
    })
    svc.setEnabled(true)
    await svc.setProject({
      projectPath: repoDir,
      enabled: true,
      model: { mode: 'provider', providerId: 'custom-p1', model: 'claude-sonnet-4-6' },
      writePolicy: 'draft'
    })

    // First refresh in draft mode -> creates pending draft using the project's chosen model.
    const first = await svc.refresh({ projectPath: repoDir, pageId: 'modules/src-auth' })
    expect(first.draftIds).toHaveLength(1)
    expect(seenChoices[0]).toEqual({ mode: 'provider', providerId: 'custom-p1', model: 'claude-sonnet-4-6' })
    await svc.acceptDraft({ draftId: first.draftIds[0]! })

    // Switch project to auto-fact: untainted update auto-commits directly.
    await svc.setProject({ projectPath: repoDir, writePolicy: 'auto-fact' })
    const second = await svc.refresh({ projectPath: repoDir, pageId: 'modules/src-auth' })
    expect(second.updatedPageIds).toEqual(['modules/src-auth'])
    expect(second.draftIds).toHaveLength(0)

    // External taint overrides auto-fact and forces pending draft with tainted=true (queued asynchronously).
    tainted = true
    const proposed = await svc.proposeFromConversation({
      conversationId: conv.id,
      relatedFiles: ['src/auth/index.ts'],
      summaryOfChanges: '来自网页的建议'
    })
    expect(proposed.queued).toBe(true)
    expect(proposed.targetPageId).toBe('modules/src-auth')
    await svc.whenIdle(repoDir)
    const drafts = await svc.listDrafts({ projectPath: repoDir, status: 'pending' })
    expect(drafts.some((d) => d.targetPageId === 'modules/src-auth' && d.tainted)).toBe(true)

    // Secret detection rejects output containing an API key token.
    tainted = false
    nextReply = validModelJson('认证模块', ' token=sk-ant-api03-1234567890abcdef1234567890abcdef')
    await expect(svc.refresh({ projectPath: repoDir, pageId: 'modules/src-auth' })).rejects.toThrow(/密钥或令牌/)
    svc.close()
  })

  it('tracks file heat deduplicated per conversation and surfaces heat candidates', async () => {
    const svc = new ProjectWikiService(store, {
      changed: () => {},
      draftsChanged: () => {},
      jobChanged: () => {},
      runModel: async () => ({ text: validModelJson(), model: 'm1' }),
      resolveProject: async (folder) => folder,
      gitHead: async () => 'ddd4444',
      gitChangedFiles: async () => []
    })
    svc.setEnabled(true)
    await svc.setProject({ projectPath: repoDir, enabled: true })

    // Simulate 3 separate conversations reading src/auth/index.ts (plus duplicate reads inside conv 1).
    const c1 = '11111111-1111-4111-8111-111111111111'
    const c2 = '22222222-2222-4222-8222-222222222222'
    const c3 = '33333333-3333-4333-8333-333333333333'
    for (const cid of [c1, c1, c2, c3]) {
      svc.observeToolItem(makeConversation(repoDir, { id: cid }), {
        id: `t-${cid}`,
        stageId: 's1',
        revision: 1,
        at: Date.now(),
        kind: 'tool',
        name: 'Read',
        title: path.join(repoDir, 'src', 'auth', 'index.ts'),
        input: JSON.stringify({ file_path: path.join(repoDir, 'src', 'auth', 'index.ts') }),
        status: 'done',
        output: null,
        diffs: []
      })
    }

    const stats = await svc.stats(repoDir)
    expect(stats.heatCandidates).toHaveLength(1)
    expect(stats.heatCandidates[0]!.moduleDir).toBe('src/auth')
    expect(stats.heatCandidates[0]!.readSessions).toBe(3)
    svc.close()
  })

  it('auto-maintains drafts on settled turns according to off / on-edit / on-activity modes and deduplicates pending drafts', async () => {
    let modelCalls = 0
    const conv = makeConversation(repoDir)
    const svc = new ProjectWikiService(store, {
      changed: () => {},
      draftsChanged: () => {},
      jobChanged: () => {},
      runModel: async () => {
        modelCalls++
        return { text: validModelJson('认证模块'), model: 'm1' }
      },
      conversationFor: () => conv,
      resolveProject: async (folder) => folder,
      gitHead: async () => 'eee5555',
      gitChangedFiles: async () => []
    })
    svc.setEnabled(true)
    await svc.setProject({ projectPath: repoDir, enabled: true, autoMaintain: 'off' })

    const editTool = {
      id: 't-edit-1',
      stageId: 's1',
      revision: 1,
      at: Date.now(),
      kind: 'tool' as const,
      name: 'Edit',
      title: path.join(repoDir, 'src', 'auth', 'index.ts'),
      input: null,
      status: 'done' as const,
      output: null,
      diffs: [{ path: path.join(repoDir, 'src', 'auth', 'index.ts'), change: 'update' as const, patch: '+login()' }]
    }

    // Mode 'off' triggers nothing on turn end.
    svc.observeToolItem(conv, editTool)
    expect(await svc.onTurnDone(conv)).toEqual({ triggered: 0 })
    expect(modelCalls).toBe(0)

    // Mode 'on-edit' respects custom minEditedFiles threshold (raising to 2 filters out 1-file tweaks).
    svc.updateGlobalSettings({ autoThresholds: { minEditedFiles: 2 } })
    await svc.setProject({ projectPath: repoDir, autoMaintain: 'on-edit' })
    svc.observeToolItem(conv, editTool)
    expect(await svc.onTurnDone(conv)).toEqual({ triggered: 0 })
    expect(modelCalls).toBe(0)

    svc.updateGlobalSettings({ autoThresholds: { minEditedFiles: 1 } })
    svc.observeToolItem(conv, editTool)
    expect(await svc.onTurnDone(conv)).toEqual({ triggered: 1 })
    expect(modelCalls).toBe(1)
    expect((await svc.listDrafts({ projectPath: repoDir, status: 'pending' }))).toHaveLength(1)

    // Second edit turn while the same page already has a pending draft skips duplicate draft creation.
    svc.observeToolItem(conv, editTool)
    expect(await svc.onTurnDone(conv)).toEqual({ triggered: 0 })
    expect(modelCalls).toBe(1)

    // Read-only subagent session never triggers auto-maintain even with edits.
    const subagentConv = makeConversation(repoDir, {
      id: '22222222-2222-4222-8222-222222222222',
      agentCallId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    })
    svc.observeToolItem(subagentConv, editTool)
    expect(await svc.onTurnDone(subagentConv)).toEqual({ triggered: 0 })

    // Mode 'on-activity' triggers on read-only exploration when >= 3 files in an undocumented module are read.
    await mkdir(path.join(repoDir, 'src', 'billing'), { recursive: true })
    for (const f of ['a.ts', 'b.ts', 'c.ts']) {
      await writeFile(path.join(repoDir, 'src', 'billing', f), `export const ${f[0]} = 1\n`, 'utf8')
    }
    await svc.setProject({ projectPath: repoDir, autoMaintain: 'on-activity' })
    for (const f of ['a.ts', 'b.ts', 'c.ts']) {
      svc.observeToolItem(conv, {
        id: `t-read-${f}`,
        stageId: 's1',
        revision: 1,
        at: Date.now(),
        kind: 'tool',
        name: 'Read',
        title: path.join(repoDir, 'src', 'billing', f),
        input: null,
        status: 'done',
        output: null,
        diffs: []
      })
    }
    expect(await svc.onTurnDone(conv)).toEqual({ triggered: 1 })
    expect(modelCalls).toBe(2)
    svc.close()
  })

  it('forbids tool calls in maintenance prompts and persists categorized errors across restarts', async () => {
    let receivedPrompt = ''
    let shouldFail = true
    const conv = makeConversation(repoDir)
    const svc1 = new ProjectWikiService(store, {
      runModel: async (_choice, prompt) => {
        receivedPrompt = prompt
        if (shouldFail) throw new Error('the agent called a tool: view_file')
        return { text: validModelJson('认证模块'), model: 'test-model' }
      },
      resolveProject: async (folder) => folder,
      gitHead: async () => 'aaa1111',
      gitChangedFiles: async () => [],
      changed: () => {},
      draftsChanged: () => {},
      jobChanged: () => {},
      conversationFor: () => conv
    })
    svc1.setEnabled(true)
    await svc1.setProject({ projectPath: repoDir, enabled: true, autoMaintain: 'on-edit' })

    const editTool = {
      id: 't-edit-err',
      stageId: 's1',
      revision: 1,
      at: Date.now(),
      kind: 'tool' as const,
      name: 'Edit',
      title: path.join(repoDir, 'src', 'auth', 'index.ts'),
      input: null,
      status: 'done' as const,
      output: null,
      diffs: [{ path: path.join(repoDir, 'src', 'auth', 'index.ts'), change: 'update' as const, patch: '+login()' }]
    }

    svc1.observeToolItem(conv, editTool)
    expect(await svc1.onTurnDone(conv)).toEqual({ triggered: 0 })
    expect(receivedPrompt).toContain('严禁调用任何文件读取、搜索、命令或外部工具')

    const failedProject = svc1.listProjects()[0]
    expect(failedProject?.lastError?.category).toBe('tool-blocked')
    expect(failedProject?.lastError?.message).toContain('【模型尝试调工具被中止】')
    expect(failedProject?.lastError?.message).toContain('view_file')
    svc1.close()
    store.close()

    // Reopen fresh store/service to confirm the persisted error survives restarts and clears via clearError.
    const store2 = new ProjectWikiStore(wikiRoot)
    const svc2 = new ProjectWikiService(store2, {
      runModel: async () => ({ text: validModelJson('认证模块'), model: 'test-model' }),
      resolveProject: async (folder) => folder,
      gitHead: async () => 'aaa1111',
      gitChangedFiles: async () => [],
      changed: () => {},
      draftsChanged: () => {},
      jobChanged: () => {},
      conversationFor: () => conv
    })
    svc2.setEnabled(true)
    try {
      const persistedJob = await svc2.jobState(repoDir)
      expect(persistedJob.lastErrorDetail?.category).toBe('tool-blocked')
      expect(persistedJob.lastError).toContain('【模型尝试调工具被中止】')

      const cleared = await svc2.setProject({ projectPath: repoDir, clearError: true })
      expect(cleared.lastError).toBeNull()
      expect((await svc2.jobState(repoDir)).lastError).toBeNull()

      // Successful run also leaves lastError null.
      shouldFail = false
      svc2.observeToolItem(conv, editTool)
      expect(await svc2.onTurnDone(conv)).toEqual({ triggered: 1 })
      expect(svc2.listProjects()[0]?.lastError).toBeNull()
    } finally {
      svc2.close()
      store2.close()
    }
  })

  it('allows long drafts without rejecting and supports in-place AI condensation', async () => {
    const conv = makeConversation(repoDir)
    let callCount = 0
    let lastPrompt = ''
    const longContent = '详细业务流程与字段说明。'.repeat(260)
    const svc = new ProjectWikiService(store, {
      runModel: async (_choice, prompt) => {
        callCount++
        lastPrompt = prompt
        if (callCount === 1) {
          return {
            text: JSON.stringify({
              title: '认证模块',
              summary: '认证与登录流程',
              sections: [
                { heading: '## 1. 职责与边界', content: longContent },
                { heading: '## 2. 关键文件表', content: '| 相对路径 | 职责 |\n|---|---|\n| src/auth/index.ts | 核心入口 |' },
                { heading: '## 3. 核心流程与状态流转', content: '1. 校验输入\n2. 写入状态' },
                { heading: '## 4. 隐性约束与踩坑记录', content: '保持单点定义。' }
              ]
            }),
            model: 'test-model'
          }
        }
        return { text: validModelJson('认证模块'), model: 'test-model' }
      },
      resolveProject: async (folder) => folder,
      gitHead: async () => 'aaa1111',
      gitChangedFiles: async () => [],
      changed: () => {},
      draftsChanged: () => {},
      jobChanged: () => {},
      conversationFor: () => conv
    })
    svc.setEnabled(true)
    await svc.setProject({ projectPath: repoDir, enabled: true, density: 'compact', writePolicy: 'draft' })

    const created = await svc.refresh({ projectPath: repoDir, pageId: 'modules/src-auth', files: ['src/auth/index.ts'] })
    expect(created.draftIds).toHaveLength(1)
    const draftId = created.draftIds[0]!
    const draftBefore = (await svc.listDrafts({ projectPath: repoDir, status: 'pending' }))[0]!
    expect(draftBefore.proposedMarkdown.length).toBeGreaterThan(2_400)

    // Condense the same pending draft in-place without creating duplicate drafts.
    const condensed = await svc.refresh({ projectPath: repoDir, draftId, condense: true })
    expect(condensed.draftIds).toEqual([draftId])
    expect(lastPrompt).toContain('精简优化器')
    expect(lastPrompt).toContain('严禁调用任何文件读取、搜索、命令或外部工具')
    const pendingAfter = await svc.listDrafts({ projectPath: repoDir, status: 'pending' })
    expect(pendingAfter).toHaveLength(1)
    expect(pendingAfter[0]!.id).toBe(draftId)
    expect(pendingAfter[0]!.proposedMarkdown.length).toBeLessThan(draftBefore.proposedMarkdown.length)
    svc.close()
  })

  it('incrementally syncs new directories and files with 0 tokens on cooldown, HEAD change, and lint without overwriting curated bodies', async () => {
    await mkdir(path.join(repoDir, 'src', 'utils'), { recursive: true })
    await writeFile(path.join(repoDir, 'src', 'utils', 'format.ts'), 'export const fmt = () => ""\n', 'utf8')

    let nowMs = 1_700_000_000_000
    let currentHead = 'aaa1111'
    let modelCalls = 0
    const changedRepos: Array<string | null> = []

    const svc = new ProjectWikiService(store, {
      now: () => nowMs,
      runModel: async () => {
        modelCalls++
        return { text: validModelJson(), model: 'test-model' }
      },
      resolveProject: async (folder) => folder,
      gitHead: async () => currentHead,
      gitChangedFiles: async () => [],
      changed: (repoKey) => changedRepos.push(repoKey),
      draftsChanged: () => {},
      jobChanged: () => {}
    })
    svc.setEnabled(true)
    await svc.setProject({ projectPath: repoDir, enabled: true })

    // Populate modules/src-auth so it has a curated body and status = 'fresh', while modules/src-utils stays 'empty'.
    const curatedBody = '## 1. 职责与边界\n\nCURATED_AUTH_BODY_DO_NOT_OVERWRITE。\n\n## 2. 关键文件表\n\n| src/auth/index.ts | 入口 |\n\n## 3. 核心流程与状态流转\n\n1. 登录\n\n## 4. 隐性约束与踩坑记录\n\n无。'
    await svc.savePageManual({
      projectPath: repoDir,
      pageId: 'modules/src-auth',
      title: '认证模块',
      summary: '登录与会话鉴权',
      sources: ['src/auth/index.ts'],
      markdown: curatedBody
    })

    // Add a brand-new module directory, a new file in the empty module, and a new file in the curated module.
    await mkdir(path.join(repoDir, 'src', 'payments'), { recursive: true })
    await writeFile(path.join(repoDir, 'src', 'payments', 'checkout.ts'), 'export const pay = () => true\n', 'utf8')
    await writeFile(path.join(repoDir, 'src', 'utils', 'parse.ts'), 'export const parse = () => ({})\n', 'utf8')
    await writeFile(path.join(repoDir, 'src', 'auth', 'oauth.ts'), 'export const oauth = () => true\n', 'utf8')

    // Within 10-minute cooldown and same HEAD -> index() fast-paths without rescanning.
    const cachedIdx = await svc.index({ projectPath: repoDir })
    expect(cachedIdx.entries.some((e) => e.pageId === 'modules/src-payments')).toBe(false)
    expect(cachedIdx.entries.find((e) => e.pageId === 'modules/src-auth')?.sources).toEqual(['src/auth/index.ts'])
    expect(modelCalls).toBe(0)

    // After cooldown expires (> 10 min), index() runs 0-token additive sync across all 3 cases.
    nowMs += 11 * 60_000
    const syncedIdx = await svc.index({ projectPath: repoDir })
    const payments = syncedIdx.entries.find((e) => e.pageId === 'modules/src-payments')
    expect(payments?.status).toBe('empty')
    expect(payments?.sources).toEqual(['src/payments/checkout.ts'])

    const utils = syncedIdx.entries.find((e) => e.pageId === 'modules/src-utils')
    expect(utils?.status).toBe('empty')
    expect(utils?.sources).toEqual(expect.arrayContaining(['src/utils/format.ts', 'src/utils/parse.ts']))

    const auth = syncedIdx.entries.find((e) => e.pageId === 'modules/src-auth')
    expect(auth?.status).toBe('stale')
    expect(auth?.sources).toEqual(['src/auth/index.ts', 'src/auth/oauth.ts'])

    // Reading the curated page preserves its untouched Markdown body and keeps the stale warning.
    const authRead = await svc.readPage({ projectPath: repoDir, pageId: 'modules/src-auth', recordRead: false })
    expect(authRead.markdown).toContain('CURATED_AUTH_BODY_DO_NOT_OVERWRITE')
    expect(authRead.page.status).toBe('stale')
    expect(authRead.staleWarning).toContain('新增源码文件')

    // When git HEAD changes inside cooldown, index() immediately rescans with 0 tokens.
    await mkdir(path.join(repoDir, 'src', 'orders'), { recursive: true })
    await writeFile(path.join(repoDir, 'src', 'orders', 'cart.ts'), 'export const cart = []\n', 'utf8')
    currentHead = 'bbb2222'
    const headChangedIdx = await svc.index({ projectPath: repoDir })
    expect(headChangedIdx.entries.some((e) => e.pageId === 'modules/src-orders' && e.status === 'empty')).toBe(true)

    // lint() always forces a 0-token resync regardless of cooldown or unchanged HEAD.
    await mkdir(path.join(repoDir, 'src', 'reporting'), { recursive: true })
    await writeFile(path.join(repoDir, 'src', 'reporting', 'report.ts'), 'export const report = () => null\n', 'utf8')
    const lintReport = await svc.lint(repoDir)
    expect(lintReport.addedPages).toBe(1)
    expect(lintReport.addedFiles).toBe(1)
    expect(lintReport.issues.some((i) => i.pageId === 'modules/src-auth' && i.kind === 'stale' && i.detail.includes('src/auth/oauth.ts'))).toBe(true)
    expect(modelCalls).toBe(0)
    expect(changedRepos.length).toBeGreaterThan(0)

    // Deleting the newly added uncommitted file recovers modules/src-auth back to 'fresh' immediately.
    await unlink(path.join(repoDir, 'src', 'auth', 'oauth.ts'))
    const recoveredIdx = await svc.index({ projectPath: repoDir })
    expect(recoveredIdx.entries.find((e) => e.pageId === 'modules/src-auth')?.status).toBe('fresh')
    svc.close()
  })

  it('includes uncommitted source excerpts on updates, supports absolute/empty captureConversation, aborts cleared in-flight runs, and keeps page density on condense', async () => {
    await writeFile(path.join(repoDir, 'index.ts'), 'export const rootEntry = 1\n', 'utf8')
    await writeFile(path.join(repoDir, 'src', 'main.ts'), 'export const srcEntry = 2\n', 'utf8')

    let lastPrompt = ''
    const gate: { started?: () => void; release?: () => void } = {}
    const modelStarted = new Promise<void>((resolve) => { gate.started = resolve })
    let holdModel = false
    const conv = makeConversation(repoDir)

    const svc = new ProjectWikiService(store, {
      runModel: async (_choice, prompt) => {
        lastPrompt = prompt
        if (holdModel) {
          gate.started?.()
          await new Promise<void>((resolve) => { gate.release = resolve })
        }
        return { text: validModelJson('认证模块'), model: 'test-model' }
      },
      resolveProject: async (folder) => folder,
      gitHead: async () => 'aaa1111',
      gitChangedFiles: async () => [],
      changed: () => {},
      draftsChanged: () => {},
      jobChanged: () => {},
      conversationFor: () => conv,
      conversationSummaryFor: (id) => id === conv.id
        ? { title: '认证改造讨论', text: '讨论了绝对路径与纯讨论沉淀', files: [path.join(repoDir, 'src', 'auth', 'index.ts')] }
        : { title: '纯架构方案讨论', text: '没有改代码但产出了重要架构决定', files: [] }
    })
    svc.setEnabled(true)
    await svc.setProject({ projectPath: repoDir, enabled: true, density: 'compact', writePolicy: 'auto-fact' })

    // P1-1: Root file and direct src/main.ts are both scanned alongside src/auth/index.ts.
    const initialIdx = await svc.index({ projectPath: repoDir })
    expect(initialIdx.entries.some((e) => e.pageId === 'modules/root' && e.sources.includes('index.ts'))).toBe(true)
    expect(initialIdx.entries.some((e) => e.pageId === 'modules/src' && e.sources.includes('src/main.ts'))).toBe(true)

    // Populate modules/src-auth as compact fresh at commit aaa1111.
    await svc.savePageManual({
      projectPath: repoDir,
      pageId: 'modules/src-auth',
      title: '认证模块',
      summary: '认证入口',
      sources: ['src/auth/index.ts'],
      density: 'compact',
      markdown: '## 1. 职责与边界\n\n旧内容。\n\n## 2. 关键文件表\n\n| src/auth/index.ts | 入口 |\n\n## 3. 核心流程与状态流转\n\n1. 登录\n\n## 4. 隐性约束与踩坑记录\n\n无。'
    })

    // P0-1: Updating an existing populated page with a newly created uncommitted file still feeds its source excerpt to the model.
    await writeFile(path.join(repoDir, 'src', 'auth', 'sso.ts'), 'export function ssoUniqueMarker() { return 42 }\n', 'utf8')
    await svc.refresh({ projectPath: repoDir, pageId: 'modules/src-auth', files: ['src/auth/sso.ts'] })
    expect(lastPrompt).toContain('ssoUniqueMarker')

    // P1-4: Condensing a compact page after switching project default density to illustrated keeps compact AND forces draft review even under auto-fact.
    await svc.setProject({ projectPath: repoDir, density: 'illustrated', writePolicy: 'auto-fact' })
    const condensed = await svc.refresh({ projectPath: repoDir, pageId: 'modules/src-auth', condense: true })
    expect(condensed.draftIds).toHaveLength(1)
    expect(condensed.updatedPageIds).toHaveLength(0)
    expect(lastPrompt).toContain('档位：compact')

    // P0-2: captureConversation normalizes absolute paths AND captures pure-discussion (0-file) chats as decisions/.
    const capAbs = await svc.captureConversation({ projectPath: repoDir, conversationId: conv.id })
    expect(capAbs.draftId).not.toBeNull()
    expect(capAbs.targetPageId).toBe('modules/src-auth')

    const capPure = await svc.captureConversation({ projectPath: repoDir, conversationId: '99999999-9999-4999-8999-999999999999' })
    expect(capPure.draftId).not.toBeNull()
    expect(capPure.targetPageId.startsWith('decisions/')).toBe(true)

    // P0-3: Clearing project while a model call is in flight discards zombie writes cleanly.
    holdModel = true
    const inFlight = svc.refresh({ projectPath: repoDir, pageId: 'modules/src-auth' })
    await modelStarted
    await svc.clearProject(repoDir)
    gate.release?.()
    const aborted = await inFlight
    expect(aborted.draftIds).toEqual([])
    expect(aborted.updatedPageIds).toEqual([])
    expect(store.listPages((await svc.canonicalRepo(repoDir)).repoKey)).toEqual([])
    expect(store.listDrafts((await svc.canonicalRepo(repoDir)).repoKey)).toEqual([])
    svc.close()
  })

  it('parses native Markdown, fenced Markdown with inner mermaid, fenced JSON with inner mermaid, repaired JSON, and oversized metadata', () => {
    // 1. Native Markdown wrapped in ```markdown with conversational filler and inner ```mermaid block.
    const mdReply = [
      '好的，这是精简后的 Wiki 文档：',
      '```markdown',
      'TITLE: "扩展核心模块"',
      `SUMMARY: ${'这是一段超过两百四十字的摘要说明'.repeat(25)}`,
      '',
      '## 0、背景与结构图',
      '```mermaid',
      'flowchart LR',
      '  A["扩展页"] --> B["草稿合并"]',
      '```',
      '',
      '## 1. 职责与边界',
      '- 处理扩展端消息与 `sessionState && !sessionState.token` 校验。',
      '',
      '## 2：关键文件表',
      '| 相对路径 | 职责 |',
      '|---|---|',
      '| src/auth/index.ts | 核心入口 |',
      '',
      '## 核心流程与状态流转',
      '1. 读取快照 2. 提交合并',
      '',
      '## 4. 隐性约束与踩坑记录',
      '- `AuthDialog` 捕获 `not found` 错误。',
      '```',
      '希望以上精简结果有帮助！'
    ].join('\n')
    const parsedMd = parseWikiModelReply(mdReply)
    expect(parsedMd.ok).toBe(true)
    if (parsedMd.ok) {
      expect(parsedMd.format).toBe('markdown')
      expect(parsedMd.title).toBe('扩展核心模块')
      expect(parsedMd.summary?.length).toBeLessThanOrEqual(240)
      expect(parsedMd.sections).toHaveLength(5)
      expect(parsedMd.sections[0]!.heading).toBe('## 0. 背景与结构图')
      expect(parsedMd.sections[0]!.content).toContain('```mermaid')
      expect(parsedMd.sections[0]!.content).toContain('flowchart LR')
      expect(parsedMd.sections[3]!.heading).toBe('## 3. 核心流程与状态流转')
      expect(parsedMd.sections[4]!.content).not.toContain('希望以上精简结果有帮助')
    }

    // 2. JSON wrapped in ```json containing inner ```mermaid code block (previously truncated by non-greedy regex).
    const fencedJsonWithMermaid = [
      '```json',
      JSON.stringify({
        title: '图文认证模块',
        summary: '含 Mermaid 流程图的 JSON 输出',
        sections: [
          { heading: '## 0. 背景与结构图', content: '```mermaid\nflowchart TD\n  A["输入"] --> B["输出"]\n```' },
          { heading: '## 1. 职责与边界', content: '负责登录。' },
          { heading: '## 2. 关键文件表', content: '| src/auth/index.ts | 入口 |' },
          { heading: '## 3. 核心流程与状态流转', content: '1. 登录' },
          { heading: '## 4. 隐性约束与踩坑记录', content: '无' }
        ]
      }, null, 2),
      '```'
    ].join('\n')
    const parsedJson = parseWikiModelReply(fencedJsonWithMermaid)
    expect(parsedJson.ok).toBe(true)
    if (parsedJson.ok) {
      expect(parsedJson.format).toBe('json')
      expect(parsedJson.sections).toHaveLength(5)
      expect(parsedJson.sections[0]!.content).toContain('flowchart TD')
    }

    // 3. JSON with minor LLM slips: trailing comma, unescaped newline inside string, and Windows backslash path.
    const sloppyJson = [
      '{',
      '  "title": "容错测试",',
      '  "sections": [',
      '    { "heading": "1. 职责与边界", "content": "第一行',
      '路径 D:\\repo\\src\\auth.ts", },',
      '  ],',
      '}'
    ].join('\n')
    const parsedSloppy = parseWikiModelReply(sloppyJson)
    expect(parsedSloppy.ok).toBe(true)
    if (parsedSloppy.ok) {
      expect(parsedSloppy.sections[0]!.heading).toBe('## 1. 职责与边界')
      expect(parsedSloppy.sections[0]!.content).toContain('src\\auth.ts')
    }

    // 4. Truncated JSON reports specific truncation sub-reason instead of generic error.
    const truncated = parseWikiModelReply('```json\n{"title":"半截","sections":[{"heading":"## 1. 职责","content":"未闭合')
    expect(truncated.ok).toBe(false)
    if (!truncated.ok) {
      expect(truncated.reason).toBe('json-truncated')
      expect(truncated.detail).toContain('截断')
    }
  })

  it('automatically retries once on bad format or missing sections and succeeds with native Markdown output', async () => {
    const prompts: string[] = []
    let attempt = 0
    const svc = new ProjectWikiService(store, {
      runModel: async (_choice, prompt) => {
        prompts.push(prompt)
        attempt++
        if (attempt === 1) {
          // Attempt 1: pure conversational reply with no Wiki sections -> triggers 1 format-repair retry.
          return { text: '好的，我先看一下这部分代码再给你总结。', model: 'gemini-4-hydrogen' }
        }
        // Attempt 2: clean native Markdown output.
        return {
          text: [
            'TITLE: 认证模块',
            'SUMMARY: 负责登录校验与令牌管理',
            '',
            '## 1. 职责与边界',
            '- 只负责认证，不管权限配置。',
            '',
            '## 2. 关键文件表',
            '| 相对路径 | 职责 |',
            '|---|---|',
            '| src/auth/index.ts | 登录入口 |',
            '',
            '## 3. 核心流程与状态流转',
            '1. 接收凭据 2. 校验返回',
            '',
            '## 4. 隐性约束与踩坑记录',
            '- 不要绕过统一校验。'
          ].join('\n'),
          model: 'gemini-4-hydrogen'
        }
      },
      resolveProject: async (folder) => folder,
      gitHead: async () => 'fff6666',
      gitChangedFiles: async () => [],
      changed: () => {},
      draftsChanged: () => {},
      jobChanged: () => {}
    })
    svc.setEnabled(true)
    await svc.setProject({ projectPath: repoDir, enabled: true, writePolicy: 'draft' })

    const res = await svc.refresh({ projectPath: repoDir, pageId: 'modules/src-auth' })
    expect(res.draftIds).toHaveLength(1)
    expect(attempt).toBe(2)
    expect(prompts[0]).toContain('直接输出纯 Markdown')
    expect(prompts[1]).toContain('格式重试')
    expect(prompts[1]).toContain('严禁调用任何文件读取、搜索、命令或外部工具')

    const draft = (await svc.listDrafts({ projectPath: repoDir, status: 'pending' }))[0]!
    expect(draft.title).toBe('认证模块')
    expect(draft.summary).toBe('负责登录校验与令牌管理')
    expect(draft.proposedMarkdown).toContain('## 1. 职责与边界')
    expect(draft.proposedMarkdown).toContain('## 4. 隐性约束与踩坑记录')

    // When both attempts fail format check, surface the specific categorized error.
    let badCalls = 0
    const svcFail = new ProjectWikiService(store, {
      runModel: async () => {
        badCalls++
        return { text: '{"title":"截断","sections":[{"heading":"## 1. 职责","content":"半截内容', model: 'bad-model' }
      },
      resolveProject: async (folder) => folder,
      gitHead: async () => 'fff6666',
      gitChangedFiles: async () => [],
      changed: () => {},
      draftsChanged: () => {},
      jobChanged: () => {}
    })
    svcFail.setEnabled(true)
    await expect(svcFail.refresh({ projectPath: repoDir, pageId: 'modules/src-auth' })).rejects.toThrow(/截断/)
    expect(badCalls).toBe(2)
    expect(svcFail.listProjects()[0]?.lastError?.category).toBe('invalid-output')

    svcFail.close()
    svc.close()
  })

  it('treats NO_CHANGE as a normal outcome and logs the head of a reply that fails the format check', async () => {
    const replies: string[] = []
    const svc = new ProjectWikiService(store, {
      runModel: async () => ({ text: replies.shift() ?? '', model: 'test-model' }),
      resolveProject: async (folder) => folder,
      gitHead: async () => 'fff6666',
      gitChangedFiles: async () => [],
      changed: () => {},
      draftsChanged: () => {},
      jobChanged: () => {}
    })
    svc.setEnabled(true)
    await svc.setProject({ projectPath: repoDir, enabled: true, writePolicy: 'auto-fact' })
    await svc.savePageManual({
      projectPath: repoDir,
      pageId: 'modules/src-auth',
      title: '认证模块',
      summary: '登录与会话鉴权',
      sources: ['src/auth/index.ts'],
      markdown: '## 1. 职责与边界\n\n处理登录。\n\n## 2. 关键文件表\n\n| 相对路径 | 职责 |\n\n## 3. 核心流程与状态流转\n\n1. 登录\n\n## 4. 隐性约束与踩坑记录\n\n无。'
    })
    const repoKey = svc.listProjects()[0]!.repoKey

    // A prose refusal on the first attempt is retried once; the sentinel then ends the run without an error.
    replies.push('这次改动与页面内容无关。', 'NO_CHANGE')
    const unchanged = await svc.refresh({ projectPath: repoDir, pageId: 'modules/src-auth' })
    expect(unchanged.draftIds).toHaveLength(0)
    expect(unchanged.updatedPageIds).toHaveLength(0)
    expect(svc.listProjects()[0]!.lastError).toBeNull()

    // Two replies without sections still fail, and log.md keeps enough of the reply to tell why.
    replies.push('好的，我先看一下这部分代码。', '好的，我先看一下这部分代码。')
    await expect(svc.refresh({ projectPath: repoDir, pageId: 'modules/src-auth' })).rejects.toThrow(/输出格式不符/)
    expect(svc.listProjects()[0]!.lastError?.category).toBe('invalid-output')
    const log = await readFile(path.join(store.repoDir(repoKey), 'log.md'), 'utf8')
    expect(log).toContain('no-change(manual) | modules/src-auth')
    expect(log).toContain('模型回复开头：好的，我先看一下这部分代码。')
    svc.close()
  })

  it('counts catalog reads asked for by an agent and not the panel ones', async () => {
    const conv = makeConversation(repoDir)
    let changeNotices = 0
    const svc = new ProjectWikiService(store, {
      runModel: async () => ({ text: validModelJson(), model: 'test-model' }),
      resolveProject: async (folder) => folder,
      gitHead: async () => 'aaa1111',
      gitChangedFiles: async () => [],
      changed: () => { changeNotices++ },
      draftsChanged: () => {},
      jobChanged: () => {},
      conversationFor: () => conv
    })
    svc.setEnabled(true)
    await svc.setProject({ projectPath: repoDir, enabled: true })

    const panel = await svc.index({ projectPath: repoDir })
    expect(panel.indexReadCount).toBe(0)
    expect(panel.lastIndexReadAt).toBeNull()
    // The first call builds the skeleton and announces that; it is the baseline, not a catalog read.
    const baseline = changeNotices

    const asked = await svc.index({ conversationId: conv.id })
    expect(asked.indexReadCount).toBe(1)
    expect(asked.lastIndexReadAt).toEqual(expect.any(Number))
    // The panel learns of the call so it reloads the overview.
    expect(changeNotices).toBe(baseline + 1)
    expect((await svc.index({ projectPath: repoDir })).indexReadCount).toBe(1)
    expect(changeNotices).toBe(baseline + 1)
    expect((await svc.index({ conversationId: conv.id })).indexReadCount).toBe(2)
    svc.close()
  })

  it('updates the draft still waiting for review instead of adding a second one', async () => {
    const prompts: string[] = []
    const conv = makeConversation(repoDir)
    const svc = new ProjectWikiService(store, {
      runModel: async (_choice, prompt) => {
        prompts.push(prompt)
        return {
          text: prompts.length === 1
            ? validModelJson('认证模块')
            : '## 4. 隐性约束与踩坑记录\n\n- 改接口时同步更新协议校验和调用方。',
          model: 'test-model'
        }
      },
      resolveProject: async (folder) => folder,
      gitHead: async () => 'aaa1111',
      gitChangedFiles: async () => [],
      changed: () => {},
      draftsChanged: () => {},
      jobChanged: () => {},
      conversationFor: () => conv
    })
    svc.setEnabled(true)
    await svc.setProject({ projectPath: repoDir, enabled: true, writePolicy: 'draft' })
    const propose = () => svc.proposeFromConversation({ conversationId: conv.id, relatedFiles: ['src/auth/index.ts'], summaryOfChanges: '补充认证模块说明' })

    const first = await propose()
    await svc.whenIdle(repoDir)
    const original = (await svc.listDrafts({ projectPath: repoDir, status: 'pending' }))[0]!
    expect(original.proposedMarkdown).toContain('只处理核心业务，不碰外围逻辑。')

    await propose()
    await svc.whenIdle(repoDir)
    const pending = await svc.listDrafts({ projectPath: repoDir, status: 'pending' })
    expect(pending).toHaveLength(1)
    expect(pending[0]!.id).toBe(original.id)
    // The second proposal starts from the first draft, so its untouched sections carry over.
    expect(prompts[1]).toContain('当前待审核草稿正文')
    expect(prompts[1]).toContain('只处理核心业务，不碰外围逻辑。')
    expect(pending[0]!.proposedMarkdown).toContain('只处理核心业务，不碰外围逻辑。')
    expect(pending[0]!.proposedMarkdown).toContain('改接口时同步更新协议校验和调用方。')
    expect(first.queued).toBe(true)
    svc.close()
  })

  it('dynamically distributes excerpt budget across >8 files and applies per-section concise quotas + compression targets', async () => {
    await mkdir(path.join(repoDir, 'packages', 'shared'), { recursive: true })
    const sharedFiles: string[] = []
    for (let i = 1; i <= 16; i++) {
      const name = `mod-${String(i).padStart(2, '0')}.ts`
      const rel = `packages/shared/${name}`
      sharedFiles.push(rel)
      await writeFile(
        path.join(repoDir, 'packages', 'shared', name),
        `export const MARKER_${String(i).padStart(2, '0')} = ${i}\n${'// detail line\n'.repeat(250)}`,
        'utf8'
      )
    }

    const prompts: string[] = []
    const verboseBody = [
      '## 1. 职责与边界', '冗余背景说明。'.repeat(120),
      '## 2. 关键文件表', '| packages/shared/mod-01.ts | 很长的重复说明 |'.repeat(40),
      '## 3. 核心流程与状态流转', '重复流程说明。'.repeat(120),
      '## 4. 隐性约束与踩坑记录', '核心约束说明。'.repeat(120)
    ].join('\n\n')
    const svc = new ProjectWikiService(store, {
      runModel: async (_choice, prompt) => {
        prompts.push(prompt)
        if (prompts.length === 1) {
          return { text: `TITLE: 共享包\nSUMMARY: 跨端共享模块\n\n${verboseBody}`, model: 'test-model' }
        }
        // Return condensed Markdown WITHOUT backticks around filenames to prove ensureWikiFileCodeSpans restores clickable links.
        return {
          text: [
            'TITLE: 共享包',
            'SUMMARY: 跨端共享模块',
            '',
            '## 1. 职责与边界',
            '- 负责共享契约。',
            '',
            '## 2. 关键文件表',
            '| 相对路径 | 职责 |',
            '|---|---|',
            '| packages/shared/mod-01.ts / mod-02.ts | 核心入口与辅助 |',
            '',
            '## 3. 核心流程与状态流转',
            '1. mod-01.ts → mod-02.ts',
            '',
            '## 4. 隐性约束与踩坑记录',
            '- 改契约同步 mod-02.ts。'
          ].join('\n'),
          model: 'test-model'
        }
      },
      resolveProject: async (folder) => folder,
      gitHead: async () => 'ggg7777',
      gitChangedFiles: async () => [],
      changed: () => {},
      draftsChanged: () => {},
      jobChanged: () => {}
    })
    svc.setEnabled(true)
    await svc.setProject({ projectPath: repoDir, enabled: true, density: 'compact', writePolicy: 'draft' })

    const created = await svc.refresh({ projectPath: repoDir, pageId: 'modules/packages-shared', files: sharedFiles })
    expect(created.draftIds).toHaveLength(1)
    // All 16 files (beyond the previous 8-file cap) are covered in excerpts while keeping prompt size bounded.
    expect(prompts[0]).toContain('MARKER_01')
    expect(prompts[0]).toContain('MARKER_16')
    expect(prompts[0]).toContain('篇幅硬目标：正文控制在约 1600 字以内')
    expect(prompts[0]).toContain('禁止跨章节重复')
    expect(prompts[0]!.length).toBeLessThan(32_000)

    // Condensing the verbose draft enforces explicit percentage drop + deletion checklist and keeps file links backticked.
    const condensed = await svc.refresh({ projectPath: repoDir, draftId: created.draftIds[0]!, condense: true })
    expect(prompts[1]).toContain('精简必删清单')
    expect(prompts[1]).toContain('至少删减')
    expect(prompts[1]).toContain('约 1600 字以内')
    const condensedDraft = (await svc.listDrafts({ projectPath: repoDir, status: 'pending' })).find((d) => d.id === condensed.draftIds[0])
    expect(condensedDraft?.proposedMarkdown).toContain('| `packages/shared/mod-01.ts` / `mod-02.ts` |')
    expect(condensedDraft?.proposedMarkdown).toContain('1. `mod-01.ts` → `mod-02.ts`')
    svc.close()
  })
})
