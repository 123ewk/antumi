// Run from the repository root. The fake runner records counts only, with no network requests.
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ProjectWikiService } from '../packages/core/src/wiki/wiki-service.ts'
import { ProjectWikiStore } from '../packages/core/src/wiki/wiki-store.ts'

const home = await mkdtemp(join(tmpdir(), 'wiki-maintenance-'))
process.env.ANTUMI_HOME = home
const root = join(home, 'repo')
const store = new ProjectWikiStore(join(home, 'wiki'))
const git = (...args) => execFileSync('git', ['-c', 'core.autocrlf=false', ...args], {
  cwd: root, timeout: 10000, windowsHide: true, encoding: 'utf8'
}).trim()
const noop = () => {}
let attempts = []
let malformed = false
let head
const svc = new ProjectWikiService(store, {
  changed: noop, draftsChanged: noop, jobChanged: noop,
  resolveProject: async folder => folder, gitHead: async () => head,
  runModel: async (_choice, prompt, options) => {
    attempts.push({ phase: options?.wikiRun?.phase ?? null, chars: prompt.length,
      includedUnrelated: prompt.includes('OTHER_SECTION'), actualUsage: null })
    return { text: malformed && attempts.length === 1 ? '## Empty' : 'NO_CHANGE', model: 'stub' }
  }
})
try {
  await mkdir(join(root, 'src', 'catalog'), { recursive: true })
  git('init', '--quiet')
  const paths = Array.from({ length: 8 }, (_, i) => 'src/catalog/part-' + i + '.ts')
  const source = id => 'export const item' + id + ' = 1\n' + '// extra context for fixture only\n'.repeat(100)
  for (const [idx, file] of paths.entries()) await writeFile(join(root, file), source(idx))
  git('add', '--', 'src')
  const tree = git('write-tree')
  await writeFile(join(root, paths[0]), source(0).replace('= 1', '= 2'))
  git('add', '--', paths[0])
  head = git('write-tree')
  svc.setEnabled(true)
  const { repoKey } = await svc.setProject({ projectPath: root, enabled: true })
  const pageId = 'modules/src-catalog'
  const rows = []
  for (const mode of ['small', 'repair', 'missing-base', 'truncated']) {
    attempts = []
    malformed = mode === 'repair'
    if (mode === 'truncated') await writeFile(join(root, paths[0]), '// payload line\n'.repeat(2000))
    const base = mode === 'missing-base' ? '000000000000' : tree
    await store.savePage({
      repoKey, pageId, sources: paths, title: '目录服务', summary: '商品目录',
      density: 'compact', lastVerifiedCommit: base, status: 'fresh',
      body: '## 入口\n\nsrc/catalog/part-0.ts\n\n## 记录\n\nOTHER_SECTION\n' + 'other evidence\n'.repeat(50)
    })
    await svc.refresh({ projectPath: root, pageId })
    const verified = store.getPage(repoKey, pageId).lastVerifiedCommit
    rows.push({ mode, attempts, totalChars: attempts.reduce((n, a) => n + a.chars, 0),
      baselineAdvanced: verified === head, retainedOriginal: verified === base })
  }
  console.log(JSON.stringify(rows, null, 2))
} finally {
  svc.close()
  await rm(home, { recursive: true, force: true })
}
