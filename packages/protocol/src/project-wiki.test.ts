import { describe, expect, it } from 'vitest'
import {
  applyWikiSectionPatches,
  buildWikiStartNote,
  deriveModulePageId,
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
    expect(validateWikiBody({ body: validBody, density: 'compact', sources: ['packages/core/src/a.ts'], existingPaths: existing })).toEqual({ ok: true })

    const badPath = validateWikiBody({ body: validBody, density: 'compact', sources: ['packages/core/src/missing.ts'], existingPaths: existing })
    expect(badPath.ok).toBe(false)

    const missingSec = validateWikiBody({ body: '## 1. 职责与边界\n\n只有一节', density: 'compact', sources: [] })
    expect(missingSec.ok).toBe(false)
  })

  it('identifies fixed wiki start note paragraphs cleanly', () => {
    const readOnly = buildWikiStartNote(false)
    const writable = buildWikiStartNote(true)
    const coldStart = buildWikiStartNote(true, false)
    expect(isWikiStartNoteParagraph(readOnly)).toBe(true)
    expect(isWikiStartNoteParagraph(writable)).toBe(true)
    expect(isWikiStartNoteParagraph(coldStart)).toBe(true)
    expect(readOnly.length).toBeLessThan(260)
    expect(coldStart.length).toBeLessThan(180)
    expect(writable).toContain('wiki_propose')
    expect(coldStart).toContain('wiki_propose')
    expect(coldStart).toContain('暂无需调用')
    expect(readOnly).not.toContain('wiki_propose')
  })
})
