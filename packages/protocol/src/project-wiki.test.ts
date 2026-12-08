import { describe, expect, it } from 'vitest'
import {
  WIKI_START_NOTE_MAX_PAGES,
  applyWikiSectionPatches,
  buildWikiStartNote,
  classifyWikiError,
  deriveDecisionPageId,
  deriveModulePageId,
  ensureWikiFileCodeSpans,
  isWikiStartNoteParagraph,
  normalizeWikiRelPath,
  parseWikiFrontmatter,
  renderWikiMarkdown,
  resolveTargetWikiPage,
  stripWikiForAgent,
  validateWikiBody,
  type WikiPageId
} from './project-wiki'

describe('project-wiki protocol pure functions', () => {
  it('normalizes repo-relative paths and rejects traversal or absolute paths', () => {
    expect(normalizeWikiRelPath('./packages\\core\\src\\main.ts')).toBe('packages/core/src/main.ts')
    expect(normalizeWikiRelPath('../secret.txt')).toBeNull()
    expect(normalizeWikiRelPath('a/../../b.ts')).toBeNull()
    expect(normalizeWikiRelPath('/etc/passwd')).toBeNull()
    expect(normalizeWikiRelPath('C:/Windows/win.ini')).toBeNull()
  })

  it('derives deterministic module page IDs and prevents duplicate pages via reverse index', () => {
    expect(deriveModulePageId('packages/core/src/wiki')).toBe('modules/packages-core-src-wiki')
    // Non-ASCII (e.g. Chinese) folder & decision names get deterministic hash suffixes so distinct folders never collide.
    expect(deriveModulePageId('src/订单')).not.toBe(deriveModulePageId('src/支付'))
    expect(deriveModulePageId('订单模块')).not.toBe(deriveModulePageId('支付模块'))
    expect(deriveModulePageId('src/订单')).toBe(deriveModulePageId('src/订单'))
    expect(deriveDecisionPageId('API 鉴权决策')).not.toBe(deriveDecisionPageId('API 限流决策'))
    const reverse = new Map<string, WikiPageId>([
      ['packages/core/src/a.ts', 'modules/core-auth'],
      ['packages/core/src/b.ts', 'modules/core-auth']
    ])
    // 2 of 3 files already belong to modules/core-auth (>= 50%) -> lock update to existing page.
    expect(resolveTargetWikiPage(['packages/core/src/a.ts', 'packages/core/src/b.ts', 'packages/core/src/c.ts'], reverse)).toEqual({
      action: 'update',
      pageId: 'modules/core-auth',
      overlapRatio: 2 / 3
    })
    // 1 of 3 files (< 50%) -> allow creating a new page.
    const fresh = resolveTargetWikiPage(['packages/core/src/a.ts', 'packages/ui/x.ts', 'packages/ui/y.ts'], reverse)
    expect(fresh.action).toBe('create')
  })

  it('round-trips frontmatter and applies targeted section patches', () => {
    const rendered = renderWikiMarkdown({
      title: '核心模块',
      summary: '负责规则与快照',
      sources: ['packages/core/src/a.ts'],
      lastVerifiedCommit: 'abc1234',
      density: 'compact',
      updatedAt: 1700000000000
    }, '## 1. 职责与边界\n\n旧边界\n\n## 2. 关键文件表\n\n| 路径 | 职责 |\n|---|---|\n| a.ts | 核心 |')

    const parsed = parseWikiFrontmatter(rendered)
    expect(parsed.title).toBe('核心模块')
    expect(parsed.sources).toEqual(['packages/core/src/a.ts'])
    expect(parsed.lastVerifiedCommit).toBe('abc1234')

    const patched = applyWikiSectionPatches(parsed.body, [
      { heading: '## 1. 职责与边界', content: '新边界说明' },
      { heading: '## 3. 核心流程与状态流转', content: '1. 启动\n2. 落库' }
    ])
    expect(patched.changedSections).toEqual(['1. 职责与边界', '3. 核心流程与状态流转'])
    expect(patched.body).toContain('新边界说明')
    expect(patched.body).toContain('## 2. 关键文件表')
    expect(patched.body).toContain('## 3. 核心流程与状态流转')

    // Chinese section punctuation (e.g. `## 1、...` or `## 2：...`) resolves to the same numbered section key.
    const cnBody = [
      '## 1、职责与边界', '边界说明',
      '## 2：关键文件表', '| packages/core/src/a.ts | 核心 |',
      '## 3 流程说明', '1. 启动',
      '## 4) 隐性约束与踩坑记录', '无'
    ].join('\n\n')
    expect(validateWikiBody({ body: cnBody, density: 'compact', sources: ['packages/core/src/a.ts'], existingPaths: new Set(['packages/core/src/a.ts']) }).ok).toBe(true)
  })

  it('strips section 0 and mermaid blocks for AI consumption in illustrated mode', () => {
    const body = [
      '## 0. 背景与结构图',
      '',
      '给人类看的背景介绍。',
      '',
      '```mermaid',
      'flowchart LR',
      '  A --> B',
      '```',
      '',
      '## 1. 职责与边界',
      '',
      '- 只做核心计算。'
    ].join('\n')

    const forAgent = stripWikiForAgent(body, 'illustrated', false)
    expect(forAgent).not.toContain('给人类看的背景介绍')
    expect(forAgent).not.toContain('flowchart LR')
    expect(forAgent).toContain('## 1. 职责与边界')
    expect(forAgent).toContain('只做核心计算')
    expect(stripWikiForAgent(body, 'illustrated', true)).toContain('flowchart LR')
  })

  it('validates 4 required sections, char budget, and real source paths', () => {
    const validBody = [
      '## 1. 职责与边界', '边界',
      '## 2. 关键文件表', '| a.ts | 核心 |',
      '## 3. 核心流程与状态流转', '1. 读 2. 写',
      '## 4. 隐性约束与踩坑记录', '不能改旧迁移'
    ].join('\n\n')
    const existing = new Set(['packages/core/src/a.ts'])
    expect(validateWikiBody({ body: validBody, density: 'compact', sources: ['packages/core/src/a.ts'], existingPaths: existing })).toEqual({ ok: true, warnings: [] })

    const badPath = validateWikiBody({ body: validBody, density: 'compact', sources: ['packages/core/src/missing.ts'], existingPaths: existing })
    expect(badPath.ok).toBe(false)

    const missingSec = validateWikiBody({ body: '## 1. 职责与边界\n\n只有一节', density: 'compact', sources: [] })
    expect(missingSec.ok).toBe(false)

    // Large multi-file module docs (> 2,500 chars) are never rejected — they pass with an advisory length warning.
    const richBody = [
      '## 1. 职责与边界', '边界说明。'.repeat(180),
      '## 2. 关键文件表', '| packages/core/src/a.ts | 核心模块详细说明 |',
      '## 3. 核心流程与状态流转', '流程步骤。'.repeat(180),
      '## 4. 隐性约束与踩坑记录', '踩坑说明。'.repeat(180)
    ].join('\n\n')
    expect(richBody.length).toBeGreaterThan(2_500)
    const richResult = validateWikiBody({ body: richBody, density: 'compact', sources: ['packages/core/src/a.ts'], existingPaths: existing })
    expect(richResult.ok).toBe(true)
    expect(richResult.warnings.length).toBeGreaterThan(0)
    expect(richResult.warnings[0]).toContain('建议篇幅')
  })

  it('classifies maintenance failures clearly by root cause', () => {
    expect(classifyWikiError(Object.assign(new Error('workbuddy takes no one-off requests'), { reason: 'quick-unsupported' })).category).toBe('model-unsupported')
    const toolErr = classifyWikiError(new Error('the agent called a tool: read_file'))
    expect(toolErr.category).toBe('tool-blocked')
    expect(toolErr.message).toContain('【模型尝试调工具被中止】')
    expect(toolErr.message).toContain('read_file')
    expect(classifyWikiError(new Error('request timed out after 120000ms')).category).toBe('timeout')
    expect(classifyWikiError(new Error('120 秒内没有回应')).category).toBe('timeout')
    expect(classifyWikiError(new Error('the agent took too long')).category).toBe('timeout')
    expect(classifyWikiError(Object.assign(new Error('bad json'), { reason: 'wiki-invalid-output' })).category).toBe('invalid-output')
    expect(classifyWikiError(Object.assign(new Error('secret'), { reason: 'wiki-secret-detected' })).category).toBe('secret-blocked')
    expect(classifyWikiError(Object.assign(new Error('missing section'), { reason: 'wiki-validation-failed' })).category).toBe('validation-failed')
    expect(classifyWikiError(new Error('HTTP 429 rate limited')).category).toBe('model-failed')
  })

  it('identifies fixed wiki start note paragraphs cleanly', () => {
    const readOnly = buildWikiStartNote(false)
    const writable = buildWikiStartNote(true)
    const coldStart = buildWikiStartNote(true, false)
    expect(isWikiStartNoteParagraph(readOnly)).toBe(true)
    expect(isWikiStartNoteParagraph(writable)).toBe(true)
    expect(isWikiStartNoteParagraph(coldStart)).toBe(true)
    expect(coldStart.length).toBeLessThan(180)
    // The hint sits in every prompt, so its fixed part stays close to the original 187-character note.
    expect(readOnly.length).toBeLessThanOrEqual(230)
    expect(writable).toContain('wiki_propose')
    expect(coldStart).toContain('wiki_propose')
    expect(coldStart).toContain('暂无需调用')
    expect(readOnly).not.toContain('wiki_propose')
    expect(readOnly).not.toContain('已整理页面')
  })

  it('guides agents to the wiki first for orientation while keeping source code authoritative', () => {
    const note = buildWikiStartNote(false)
    expect(note).toContain('优先查 Wiki')
    expect(note).toContain('直接 wiki_read')
    expect(note).toContain('wiki_index')
    expect(note).toContain('fresh 页可直接用于回答')
    expect(note).toContain('遇到 stale 页时必须核对源码')
    expect(note).toContain('冲突以源码为准')
    expect(note).toContain('单文件小修直接读改源码')
    expect(note).not.toContain('不要查 Wiki')
  })

  it('lists populated pages in the start note and truncates long lists with the total', () => {
    const pages = [
      { pageId: deriveModulePageId('zeta'), title: '泽塔模块' },
      { pageId: deriveModulePageId('alpha'), title: '阿尔法模块' },
      { pageId: deriveDecisionPageId('use postgres'), title: '数据库选型' }
    ]
    const listed = buildWikiStartNote(true, true, pages)
    expect(isWikiStartNoteParagraph(listed)).toBe(true)
    expect(listed).toContain('已整理页面：modules/zeta(泽塔模块)、modules/alpha(阿尔法模块)、decisions/use-postgres(数据库选型)。')
    expect(listed).not.toContain('等共')
    const longTitle = buildWikiStartNote(false, true, [{ pageId: deriveModulePageId('long'), title: '一二三四五六七八九十一二三四五六七八九十〇' }])
    expect(longTitle).toContain('modules/long(一二三四五六七八九十一二三四五六…)')

    const many = Array.from({ length: WIKI_START_NOTE_MAX_PAGES + 4 }, (_, index) => ({ pageId: deriveModulePageId(`page-${index}`), title: `模块 ${index}` }))
    const truncated = buildWikiStartNote(false, true, many)
    expect(isWikiStartNoteParagraph(truncated)).toBe(true)
    expect(truncated).toContain(`modules/page-${WIKI_START_NOTE_MAX_PAGES - 1}(`)
    expect(truncated).not.toContain(`modules/page-${WIKI_START_NOTE_MAX_PAGES}(`)
    expect(truncated).toContain(`等共 ${many.length} 页`)
    expect(truncated.endsWith('。')).toBe(true)
  })

  it('wraps bare known source paths/basenames and splits grouped code spans without touching fenced blocks', () => {
    const sources = ['apps/ext/src/main.tsx', 'apps/ext/src/AuthPage.tsx', 'apps/ext/src/Settings.tsx']
    const raw = [
      '## 2. 关键文件表',
      '',
      '| 相对路径 | 职责 |',
      '|---|---|',
      '| apps/ext/src/main.tsx | 入口 |',
      '| `apps/ext/src/AuthPage.tsx / Settings.tsx` | 认证与设置 |',
      '',
      '## 3. 核心流程与状态流转',
      '',
      '1. AuthPage.tsx → main.tsx 登录。',
      '2. 跳过已有链接 [Settings.tsx](apps/ext/src/Settings.tsx) 与外链 https://example.com/main.tsx。',
      '',
      '```mermaid',
      'flowchart LR',
      '  A["AuthPage.tsx"] --> B["main.tsx"]',
      '```'
    ].join('\n')

    const linked = ensureWikiFileCodeSpans(raw, sources)
    expect(linked).toContain('| `apps/ext/src/main.tsx` | 入口 |')
    expect(linked).toContain('| `apps/ext/src/AuthPage.tsx` / `Settings.tsx` | 认证与设置 |')
    expect(linked).toContain('1. `AuthPage.tsx` → `main.tsx` 登录。')
    expect(linked).toContain('[Settings.tsx](apps/ext/src/Settings.tsx)')
    expect(linked).toContain('https://example.com/main.tsx')
    // Fenced mermaid code block stays untouched.
    expect(linked).toContain('A["AuthPage.tsx"] --> B["main.tsx"]')
    // Idempotent when applied again on render.
    expect(ensureWikiFileCodeSpans(linked, sources)).toBe(linked)
  })
})
