import type { WikiPageMeta } from '@antumi/protocol'

const COMMON_NAMES = /^(?:index|main|app|common|types|utils|package|readme|config|root|test)$/i

// Do not infer a business topic from the question. Only help with an explicit file lookup.
export function requestedWikiFile(text: string) {
  if (text.length > 1024 || !/(?:在哪|哪里|何处|路径|位置|定位|找一下|查找|\b(?:where|find|locate|path)\b)/i.test(text)) return
  if (/@|:\/\/|只改|修改|修复|拼写|\b(?:edit|fix|typo)\b/i.test(text)) return
  const tokens = text.replaceAll('\\', '/').match(/[\w./-]+/g)?.map(word => word.replace(/^\.\//, '').replace(/\.$/, '')) ?? []
  const names = tokens.filter(word => /[\w-]+\.[a-z][\w-]*$/i.test(word))
  const name = names[0]
  if (!name || names.length !== 1 || name.startsWith('/') || name.includes('../') || name.length > 160) return
  const folders = tokens.filter(word => word !== name && word.includes('/')).map(word => word.replace(/\/$/, ''))
  if (folders.length > 1 || (folders.length && name.includes('/'))) return
  if (!name.includes('/') && !folders.length && COMMON_NAMES.test(name.slice(0, name.lastIndexOf('.')))) return
  return folders.length ? folders[0] + '/' + name : name
}

export function uniqueWikiSource(pages: readonly WikiPageMeta[], name: string) {
  const scoped = name.includes('/')
  let found: { page: WikiPageMeta; sourcePath: string } | undefined
  for (const page of pages) {
    for (const sourcePath of page.sources) {
      if ((scoped ? sourcePath : sourcePath.slice(sourcePath.lastIndexOf('/') + 1)) !== name) continue
      if (found && found.sourcePath !== sourcePath) return
      found ??= { page, sourcePath }
    }
  }
  return found
}
