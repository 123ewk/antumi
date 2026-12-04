import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { SkillRepo } from '@antumi/protocol'
import { parseSkillFrontmatter } from './skill-manifest'
import { buildBundle, bundleKey, removeBundlesOf } from './skill-bundle'

const COMMIT_A = 'a'.repeat(40)
const COMMIT_B = 'b'.repeat(40)

describe('bundleKey', () => {
  it('names a bundle by its skills and their pins, in any order', () => {
    const one = bundleKey([{ repo: 'r', commit: COMMIT_A, skill: 'x' }, { repo: 'r', commit: COMMIT_A, skill: 'y' }])
    expect(one).toMatch(/^[0-9a-f]{16}$/)
    expect(bundleKey([{ repo: 'r', commit: COMMIT_A, skill: 'y' }, { repo: 'r', commit: COMMIT_A, skill: 'x' }])).toBe(one)
    expect(bundleKey([{ repo: 'r', commit: COMMIT_B, skill: 'x' }, { repo: 'r', commit: COMMIT_A, skill: 'y' }])).not.toBe(one)
  })
})

describe('buildBundle', () => {
  let root: string
  const repo = (id: string, commit: string, skills: string[]): SkillRepo => ({
    id, url: `https://example.com/${id}`, commit, previousCommit: null, installedAt: 0, updatedAt: 0, plugin: null,
    skills: skills.map((name) => ({ name, description: `Does ${name}.`, dir: `skills/${name}`, problem: name === 'broken' ? 'bad' : null }))
  })
  const place = (id: string, name: string, files: Record<string, string> = { 'SKILL.md': `---\nname: ${name}\ndescription: Does ${name}.\n---\n` }) => {
    const dir = path.join(root, 'repos', id, 'skills', name)
    mkdirSync(dir, { recursive: true })
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
      writeFileSync(path.join(dir, file), text)
    }
  }

  beforeEach(() => { root = mkdtempSync(path.join(os.tmpdir(), 'antumi-bundle-')) })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('copies the chosen skills twice over, as a plugin and as an agents folder, under one manifest', async () => {
    place('r', 'notes', { 'SKILL.md': '---\nname: notes\n---\n', 'scripts/run.sh': 'echo' })
    place('r', 'other')
    const bundle = await buildBundle(root, [repo('r', COMMIT_A, ['notes', 'other'])], [{ repo: 'r', skill: 'notes' }])
    expect(bundle).toEqual({ dir: path.join(root, 'bundles', bundleKey([{ repo: 'r', commit: COMMIT_A, skill: 'notes' }])), skills: [{ repo: 'r', skill: 'notes' }], missing: [] })
    expect(readFileSync(path.join(bundle!.dir, 'skills', 'notes', 'scripts', 'run.sh'), 'utf8')).toBe('echo')
    expect(readFileSync(path.join(bundle!.dir, '.agents', 'skills', 'notes', 'SKILL.md'), 'utf8')).toContain('name: notes')
    expect(JSON.parse(readFileSync(path.join(bundle!.dir, '.claude-plugin', 'plugin.json'), 'utf8'))).toEqual({ name: 'antumi-skills', version: '1.0.0' })
    expect(existsSync(path.join(bundle!.dir, 'skills', 'other'))).toBe(false)
    expect(readdirSync(path.join(root, 'bundles'))).toEqual([path.basename(bundle!.dir)])
  })

  it('gives the same folder again while nothing moved, and another once a pin did', async () => {
    place('r', 'notes')
    const first = await buildBundle(root, [repo('r', COMMIT_A, ['notes'])], [{ repo: 'r', skill: 'notes' }])
    writeFileSync(path.join(first!.dir, 'marker'), '')
    const again = await buildBundle(root, [repo('r', COMMIT_A, ['notes'])], [{ repo: 'r', skill: 'notes' }])
    expect(again!.dir).toBe(first!.dir)
    expect(existsSync(path.join(first!.dir, 'marker'))).toBe(true)
    const moved = await buildBundle(root, [repo('r', COMMIT_B, ['notes'])], [{ repo: 'r', skill: 'notes' }])
    expect(moved!.dir).not.toBe(first!.dir)
  })

  it('tells of skills it cannot give, and gives nothing for none', async () => {
    place('r', 'notes')
    const bundle = await buildBundle(root, [repo('r', COMMIT_A, ['notes', 'broken'])], [{ repo: 'r', skill: 'notes' }, { repo: 'r', skill: 'broken' }, { repo: 'gone', skill: 'x' }])
    expect(bundle).toMatchObject({ skills: [{ repo: 'r', skill: 'notes' }], missing: [{ repo: 'r', skill: 'broken' }, { repo: 'gone', skill: 'x' }] })
    expect(await buildBundle(root, [repo('r', COMMIT_A, ['notes'])], [{ repo: 'gone', skill: 'x' }])).toBeNull()
  })

  it('refuses two skills of one name, rejects traversal dirs, and leaves links behind', async () => {
    place('r', 'notes')
    place('s', 'notes')
    await expect(buildBundle(root, [repo('r', COMMIT_A, ['notes']), repo('s', COMMIT_B, ['notes'])], [{ repo: 'r', skill: 'notes' }, { repo: 's', skill: 'notes' }])).rejects.toMatchObject({ reason: 'skills-name-conflict' })
    const outside = path.join(root, 'outside')
    mkdirSync(outside)
    writeFileSync(path.join(outside, 'secret.txt'), 'secret')
    symlinkSync(outside, path.join(root, 'repos', 'r', 'skills', 'notes', 'home'), process.platform === 'win32' ? 'junction' : 'dir')
    const bundle = await buildBundle(root, [repo('r', COMMIT_A, ['notes'])], [{ repo: 'r', skill: 'notes' }])
    expect(existsSync(path.join(bundle!.dir, 'skills', 'notes', 'home'))).toBe(false)

    // A linked skill root or ancestor directory must not copy external files either.
    rmSync(path.join(root, 'repos', 's', 'skills', 'notes'), { recursive: true, force: true })
    symlinkSync(outside, path.join(root, 'repos', 's', 'skills', 'notes'), process.platform === 'win32' ? 'junction' : 'dir')
    const linkedRootBundle = await buildBundle(root, [repo('s', COMMIT_B, ['notes'])], [{ repo: 's', skill: 'notes' }])
    expect(existsSync(path.join(linkedRootBundle!.dir, 'skills', 'notes', 'secret.txt'))).toBe(false)

    const badRepo: SkillRepo = {
      ...repo('t', COMMIT_A, ['notes']),
      skills: [{ name: 'notes', description: 'Traversal.', dir: '../../outside', problem: null }]
    }
    await expect(buildBundle(root, [badRepo], [{ repo: 't', skill: 'notes' }])).rejects.toMatchObject({ reason: 'skills-invalid-dir' })
  })

  it('normalizes UTF-16 and CR SKILL.md files to UTF-8 LF inside built bundles', async () => {
    const dir = path.join(root, 'repos', 'r', 'skills', 'notes')
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, 'SKILL.md'), Buffer.concat([
      Buffer.from([0xff, 0xfe]),
      Buffer.from('\r\n---\r\nname: notes\r\ndescription: UTF-16 skill.\r\n...\r\n', 'utf16le')
    ]))
    // A stale v1 manifest at the target key or legacy bundle folder must not bypass v2 normalization.
    const key = bundleKey([{ repo: 'r', commit: COMMIT_A, skill: 'notes' }])
    mkdirSync(path.join(root, 'bundles', key, 'skills', 'notes'), { recursive: true })
    writeFileSync(path.join(root, 'bundles', key, 'skills', 'notes', 'SKILL.md'), 'STALE-V1')
    writeFileSync(path.join(root, 'bundles', key, 'bundle.json'), JSON.stringify({
      version: 1,
      entries: [{ repo: 'r', commit: COMMIT_A, skill: 'notes' }]
    }))
    mkdirSync(path.join(root, 'bundles', 'legacy-v1'), { recursive: true })
    writeFileSync(path.join(root, 'bundles', 'legacy-v1', 'bundle.json'), JSON.stringify({
      version: 1,
      entries: [{ repo: 'r', commit: COMMIT_A, skill: 'notes' }]
    }))

    const bundle = await buildBundle(root, [repo('r', COMMIT_A, ['notes'])], [{ repo: 'r', skill: 'notes' }])
    const bundled = readFileSync(path.join(bundle!.dir, 'skills', 'notes', 'SKILL.md'), 'utf8')
    expect(bundled).toBe('---\nname: notes\ndescription: UTF-16 skill.\n---\n')
    expect(parseSkillFrontmatter(bundled)).toEqual({ name: 'notes', description: 'UTF-16 skill.' })

    await removeBundlesOf(root, 'r')
    expect(existsSync(bundle!.dir)).toBe(false)
    expect(existsSync(path.join(root, 'bundles', 'legacy-v1'))).toBe(false)
  })

  it('removes the bundles a repository is in', async () => {
    place('r', 'notes')
    place('s', 'other')
    const mixed = await buildBundle(root, [repo('r', COMMIT_A, ['notes']), repo('s', COMMIT_B, ['other'])], [{ repo: 'r', skill: 'notes' }, { repo: 's', skill: 'other' }])
    const alone = await buildBundle(root, [repo('s', COMMIT_B, ['other'])], [{ repo: 's', skill: 'other' }])
    await removeBundlesOf(root, 'r')
    expect(existsSync(mixed!.dir)).toBe(false)
    expect(existsSync(alone!.dir)).toBe(true)
  })
})
