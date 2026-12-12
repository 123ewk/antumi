import { readFile } from 'node:fs/promises'
import { PLUGIN_PALETTE_FILE_BYTES, PLUGIN_THEME_FILE_BYTES, PluginPaletteFile, PluginThemeShape, type PluginManifest, type PluginStyleFiles } from '@antumi/protocol'
import { packageEntry, packagePath } from './plugin-package-path'

type Kind = 'theme' | 'palette'
const LIMIT = { theme: PLUGIN_THEME_FILE_BYTES, palette: PLUGIN_PALETTE_FILE_BYTES } as const
const LABEL = { theme: 'Markdown 主题', palette: '配色' } as const

// One declared JSON file as parsed data, or an Error saying why it is not a theme or palette. The
// theme's CSS is left to the desktop to sanitise where it is applied.
async function readStyleFile(root: string, relative: string, kind: Kind): Promise<unknown> {
  const info = await packageEntry(root, relative)
  if (!info?.isFile()) throw new Error(`找不到插件的${LABEL[kind]}文件 ${relative}`)
  if (info.size > LIMIT[kind]) throw new Error(`${LABEL[kind]}文件 ${relative} 超过 ${LIMIT[kind] / 1024} KiB`)
  const text = await readFile(packagePath(root, relative), 'utf8')
  let json: unknown
  try { json = JSON.parse(text) } catch { throw new Error(`${LABEL[kind]}文件 ${relative} 不是有效的 JSON`) }
  const parsed = kind === 'theme' ? PluginThemeShape.safeParse(json) : PluginPaletteFile.safeParse(json)
  if (!parsed.success) throw new Error(`${LABEL[kind]}文件 ${relative} 无效：${parsed.error.issues[0]?.message ?? '格式不对'}`)
  return json
}

type Declared = Pick<PluginManifest['contributes'], 'markdownThemes' | 'palettes'>

// At install: refuses a package whose declared theme or palette is missing, too large or the wrong shape.
export async function checkStyleFiles(root: string, declared: Declared): Promise<void> {
  for (const { path } of declared.markdownThemes ?? []) await readStyleFile(root, path, 'theme')
  for (const { path } of declared.palettes ?? []) await readStyleFile(root, path, 'palette')
}

// What plugins.styleFiles serves: the files again, as they are now. One that went bad since install
// (a dev plugin edited) is left out rather than failing the others.
export async function readStyleFiles(root: string, declared: Declared): Promise<PluginStyleFiles> {
  const themes: PluginStyleFiles['themes'] = []
  const palettes: PluginStyleFiles['palettes'] = []
  for (const { path } of declared.markdownThemes ?? []) await readStyleFile(root, path, 'theme').then((theme) => { themes.push({ path, theme }) }, () => {})
  for (const { path } of declared.palettes ?? []) await readStyleFile(root, path, 'palette').then((palette) => { palettes.push({ path, palette }) }, () => {})
  return { themes, palettes }
}
