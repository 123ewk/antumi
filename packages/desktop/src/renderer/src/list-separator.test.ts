import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { pluginName } from './plugin-name'
import { setLocale } from './i18n'

const plugin = { id: 'p', name: '', sources: [{ name: 'A' }, { name: 'B' }, { name: 'C' }], pages: [] }

describe('list separator follows the interface language', () => {
  afterEach(() => setLocale('zh-CN'))

  it('joins with a comma in English and the enumeration comma in Chinese', () => {
    setLocale('en')
    expect(pluginName(plugin as never)).toBe('A, B, C')
    setLocale('zh-CN')
    expect(pluginName(plugin as never)).toBe('A、B、C')
  })
})

const SRC = fileURLToPath(new URL('../..', import.meta.url))

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return name === 'locales' ? [] : sources(path)
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : []
  })
}

// Renderer and main text that is not a list separator in the interface, or is Chinese by design.
const ALLOWED = new Set([
  'renderer/src/markdown-syntax.ts', // regex over Chinese punctuation
  'renderer/src/voice/voice-text-merger.ts', // transcript punctuation cleanup
  'renderer/src/components/MobileSettings.tsx', // splits what the user typed
  'renderer/src/components/ProjectConfigDialog.tsx', // placeholder examples, fixed Chinese text
  'renderer/src/components/ResumableSessions.tsx', // Chinese-only branch ahead of Intl.ListFormat
])

describe('hard-coded enumeration comma', () => {
  it('is not used to join lists shown in the interface', () => {
    const offenders = sources(SRC)
      .filter((file) => !ALLOWED.has(relative(SRC, file)))
      .filter((file) => /join\(\s*['"`]、['"`]\s*\)|\$\{[^}]*\}、\$\{/.test(readFileSync(file, 'utf8')))
      .map((file) => relative(SRC, file))
    expect(offenders).toEqual([])
  })
})
