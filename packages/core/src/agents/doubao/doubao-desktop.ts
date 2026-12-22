import { execFile } from 'node:child_process'
import { open, readdir, readFile, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { gunzip } from 'node:zlib'
import semver from 'semver'
import { z } from 'zod'

const gunzipAsync = promisify(gunzip)

// Reads the local Doubao desktop app's runtime parameters and bundled bdms.js strictly read-only.
// Never fabricates a device_id or bundles proprietary SDK code: without a local Doubao desktop
// installation that has been opened once, only read-only status/balance queries run.

export const DOUBAO_DESKTOP_AID = '582478'
const MAX_LOG_TAIL_BYTES = 3 * 1024 * 1024
const MAX_LOG_FILES = 3
const MAX_MANIFEST_BYTES = 8 * 1024 * 1024
const MAX_BDMS_BYTES = 2 * 1024 * 1024
const PREFERRED_BDMS_VERSION = '1.0.1.20-alpha.08'

// Non-identifying static protocol parameters shared by Doubao desktop web requests.
const STATIC_PROTOCOL_PARAMS: Readonly<Record<string, string>> = {
  version_code: '20800',
  language: 'zh',
  device_platform: 'web',
  doubao_device_platform: 'desktop',
  aid: DOUBAO_DESKTOP_AID,
  os: 'windows',
  real_aid: DOUBAO_DESKTOP_AID,
  pkg_type: 'release_version',
  region: 'CN',
  sys_region: 'CN',
  samantha_web: '1',
  web_platform: 'desktop',
  'use-olympus-account': '1',
  runtime: 'web',
  client_platform: 'pc_client',
  channel: 'win'
}

const DYNAMIC_PARAM_KEYS = new Set([
  ...Object.keys(STATIC_PROTOCOL_PARAMS),
  'device_id',
  'pc_version',
  'doubao_pc_version',
  'web_id',
  'tea_uuid',
  'runtime_version',
  'chromium_version',
  'fp'
])

const CORE_LOG_KEYS = ['device_id', 'version_code', 'pc_version', 'web_id'] as const

const AppManifest = z.looseObject({ version: z.string().optional() })
const LocalState = z.looseObject({
  aha: z.looseObject({
    device: z.looseObject({
      device_id: z.union([z.string(), z.number()]).optional()
    }).nullish()
  }).nullish()
})
const PakManifest = z.looseObject({
  entries: z.array(z.looseObject({ id: z.number().int(), path: z.string() })).optional()
})

export type DoubaoDesktopPaths = {
  userDataDir: string
  appDir: string
  bizPakPath: string
}

export type DoubaoDesktopConfig = {
  params: Record<string, string>
  userAgent: string
  chromiumMajor: string
  pcVersion: string
  sdkVersion: string
  sdkSource: string
}

export function doubaoDesktopPaths(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = os.homedir()
): DoubaoDesktopPaths | null {
  if (platform !== 'win32') return null
  const base = env.LOCALAPPDATA || path.win32.join(home, 'AppData', 'Local')
  const appDir = path.win32.join(base, 'Doubao', 'Application', 'app')
  return {
    userDataDir: path.win32.join(base, 'Doubao', 'User Data'),
    appDir,
    bizPakPath: path.win32.join(appDir, 'local_webcontents', 'biz', 'biz.pak')
  }
}

export function buildDoubaoUserAgent(chromiumMajor: string, pcVersion: string): string {
  return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromiumMajor}.0.0.0 Safari/537.36 SamanthaDoubao/${pcVersion}`
}

export function buildDoubaoHeaders(cookieHeader: string, userAgent: string, chromiumMajor: string): Record<string, string> {
  return {
    Cookie: cookieHeader,
    'User-Agent': userAgent,
    Referer: 'https://www.doubao.com/',
    Accept: 'application/json, text/plain, */*',
    'Accept-Language': 'zh-CN,zh;q=0.9',
    'Content-Type': 'application/json',
    'Agw-Js-Conv': 'str',
    'sec-ch-ua': `"Chromium";v="${chromiumMajor}", "Not.A/Brand";v="8"`,
    'sec-ch-ua-mobile': '?0',
    'sec-ch-ua-platform': '"Windows"',
    'sec-fetch-dest': 'empty',
    'sec-fetch-mode': 'cors',
    'sec-fetch-site': 'cross-site'
  }
}

// Read-only calls (quota summary, status check) work even without the desktop app by using the
// CLI's own registered device id when desktop params are unavailable.
export function buildReadOnlyRequestContext(
  cliDeviceId: string,
  desktop: DoubaoDesktopConfig | null
): { params: Record<string, string>; userAgent: string; chromiumMajor: string } {
  if (desktop) {
    return { params: { ...desktop.params }, userAgent: desktop.userAgent, chromiumMajor: desktop.chromiumMajor }
  }
  const chromiumMajor = '147'
  const pcVersion = '2.40.20'
  return {
    params: { ...STATIC_PROTOCOL_PARAMS, device_id: cliDeviceId },
    userAgent: buildDoubaoUserAgent(chromiumMajor, pcVersion),
    chromiumMajor
  }
}

function pickBdmsEntry(entries: readonly { id: number; path: string }[]): { id: number; version: string } | null {
  const candidates: { id: number; version: string }[] = []
  for (const entry of entries) {
    const match = /^stable\/([^/]+)\/bdms\.js$/.exec(entry.path)
    if (match?.[1]) candidates.push({ id: entry.id, version: match[1] })
  }
  if (candidates.length === 0) return null
  const preferred = candidates.find((each) => each.version === PREFERRED_BDMS_VERSION)
  if (preferred) return preferred
  candidates.sort((a, b) => {
    const av = semver.coerce(a.version)
    const bv = semver.coerce(b.version)
    if (av && bv) {
      const cmp = semver.compare(bv, av)
      if (cmp !== 0) return cmp
    }
    return b.version.localeCompare(a.version)
  })
  return candidates[0]!
}

// Parses Chromium DataPack v5 (`biz.pak`): entry id=1 is a JSON manifest mapping paths to resource
// ids, so we read only the header, entry table, manifest, and the single gzipped bdms.js slice.
export async function extractBdmsFromPak(pakPath: string): Promise<{ version: string; source: string } | null> {
  const handle = await open(pakPath, 'r').catch(() => null)
  if (!handle) return null
  try {
    const header = Buffer.alloc(12)
    const headRead = await handle.read(header, 0, 12, 0)
    if (headRead.bytesRead < 12) return null
    const version = header.readUInt32LE(0)
    if (version !== 5) return null
    const resourceCount = header.readUInt16LE(8)
    if (resourceCount === 0) return null

    const tableBytes = (resourceCount + 1) * 6
    const table = Buffer.alloc(tableBytes)
    const tableRead = await handle.read(table, 0, tableBytes, 12)
    if (tableRead.bytesRead < tableBytes) return null

    const slices = new Map<number, { offset: number; length: number }>()
    for (let i = 0; i < resourceCount; i++) {
      const id = table.readUInt16LE(i * 6)
      const offset = table.readUInt32LE(i * 6 + 2)
      const nextOffset = table.readUInt32LE((i + 1) * 6 + 2)
      if (nextOffset >= offset) slices.set(id, { offset, length: nextOffset - offset })
    }

    const manifestSlice = slices.get(1)
    if (!manifestSlice || manifestSlice.length === 0 || manifestSlice.length > MAX_MANIFEST_BYTES) return null
    const manifestBuf = Buffer.alloc(manifestSlice.length)
    await handle.read(manifestBuf, 0, manifestSlice.length, manifestSlice.offset)
    const manifest = PakManifest.safeParse(JSON.parse(manifestBuf.toString('utf8')))
    if (!manifest.success || !manifest.data.entries?.length) return null

    const picked = pickBdmsEntry(manifest.data.entries)
    if (!picked) return null
    const sdkSlice = slices.get(picked.id)
    if (!sdkSlice || sdkSlice.length === 0 || sdkSlice.length > MAX_BDMS_BYTES) return null

    const raw = Buffer.alloc(sdkSlice.length)
    await handle.read(raw, 0, sdkSlice.length, sdkSlice.offset)
    const unzipped = raw.length >= 2 && raw[0] === 0x1f && raw[1] === 0x8b ? await gunzipAsync(raw) : raw
    const source = unzipped.toString('utf8')
    if (!source.includes('window.bdms')) return null
    return { version: picked.version, source }
  } catch {
    return null
  } finally {
    await handle.close().catch(() => {})
  }
}

async function readTailUtf8(filePath: string, maxBytes: number): Promise<string | null> {
  const handle = await open(filePath, 'r').catch(() => null)
  if (!handle) return null
  try {
    const info = await handle.stat()
    const length = Math.min(info.size, maxBytes)
    if (length <= 0) return ''
    const buf = Buffer.alloc(length)
    await handle.read(buf, 0, length, info.size - length)
    return buf.toString('utf8')
  } catch {
    return null
  } finally {
    await handle.close().catch(() => {})
  }
}

async function parseParamsFromClientLogs(userDataDir: string): Promise<Record<string, string>> {
  const logDir = path.join(userDataDir, 'sdk_storage', 'log')
  const names = await readdir(logDir).catch(() => [])
  const candidates = names.filter((name) => name.startsWith('saman_frontend_') && name.endsWith('.log'))
  if (candidates.length === 0) return {}

  const withTime = await Promise.all(
    candidates.map(async (name) => {
      const full = path.join(logDir, name)
      const info = await stat(full).catch(() => null)
      return info ? { full, mtimeMs: info.mtimeMs } : null
    })
  )
  const recent = withTime
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, MAX_LOG_FILES)

  const found: Record<string, string> = {}
  const urlPattern = /https:\/\/www\.doubao\.com\/[^\s"'<>\\]+/g
  for (const file of recent) {
    const tail = await readTailUtf8(file.full, MAX_LOG_TAIL_BYTES)
    if (!tail) continue
    const normalized = tail.replace(/\\u0026/g, '&')
    for (const match of normalized.matchAll(urlPattern)) {
      const urlText = match[0]
      if (!urlText.includes(`aid=${DOUBAO_DESKTOP_AID}`)) continue
      let parsed: URL
      try {
        parsed = new URL(urlText)
      } catch {
        continue
      }
      for (const key of DYNAMIC_PARAM_KEYS) {
        if (!(key in found)) {
          const value = parsed.searchParams.get(key)
          if (value) found[key] = value
        }
      }
      if (CORE_LOG_KEYS.every((key) => key in found)) return found
    }
  }
  return found
}

// Fallback for custom Doubao Desktop install locations on Windows (e.g. D:\Doubao): reads the
// Uninstall registry key's DisplayIcon/InstallLocation only when the default biz.pak is absent.
async function findCustomWindowsAppDir(): Promise<string | null> {
  if (process.platform !== 'win32') return null
  const keys = [
    'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Doubao',
    'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Doubao'
  ]
  for (const key of keys) {
    const out = await new Promise<string | null>((resolve) => {
      execFile('reg.exe', ['query', key], { encoding: 'utf8', windowsHide: true, timeout: 3000 }, (err, stdout) => {
        resolve(err ? null : stdout)
      })
    })
    if (!out) continue
    const icon = /DisplayIcon\s+REG_\w+\s+(.+)/i.exec(out)?.[1]?.trim().replace(/^"|"$/g, '')
    if (icon) {
      const appDir = path.win32.join(path.win32.dirname(icon), 'app')
      if (await stat(path.win32.join(appDir, 'local_webcontents', 'biz', 'biz.pak')).then(() => true, () => false)) {
        return appDir
      }
    }
    const loc = /InstallLocation\s+REG_\w+\s+(.+)/i.exec(out)?.[1]?.trim().replace(/^"|"$/g, '')
    if (loc) {
      for (const candidate of [path.win32.join(loc, 'Application', 'app'), path.win32.join(loc, 'app')]) {
        if (await stat(path.win32.join(candidate, 'local_webcontents', 'biz', 'biz.pak')).then(() => true, () => false)) {
          return candidate
        }
      }
    }
  }
  return null
}

export async function resolveDoubaoDesktopConfig(paths?: DoubaoDesktopPaths | null): Promise<DoubaoDesktopConfig | null> {
  const explicit = paths !== undefined
  const target = explicit ? paths : doubaoDesktopPaths()
  if (!target) return null
  let appDir = target.appDir
  let bizPakPath = target.bizPakPath
  let sdk = await extractBdmsFromPak(bizPakPath)
  if (!sdk && !explicit && process.platform === 'win32') {
    const customAppDir = await findCustomWindowsAppDir()
    if (customAppDir && customAppDir !== appDir) {
      appDir = customAppDir
      bizPakPath = path.win32.join(customAppDir, 'local_webcontents', 'biz', 'biz.pak')
      sdk = await extractBdmsFromPak(bizPakPath)
    }
  }
  const [manifestRaw, lastVersionRaw, localStateRaw, logParams] = await Promise.all([
    readFile(path.join(appDir, 'manifest.json'), 'utf8').catch(() => null),
    readFile(path.join(target.userDataDir, 'Last Version'), 'utf8').catch(() => null),
    readFile(path.join(target.userDataDir, 'Local State'), 'utf8').catch(() => null),
    parseParamsFromClientLogs(target.userDataDir)
  ])
  if (!sdk) return null

  const params: Record<string, string> = { ...STATIC_PROTOCOL_PARAMS }
  if (manifestRaw) {
    try {
      const parsed = AppManifest.safeParse(JSON.parse(manifestRaw))
      const version = parsed.success ? parsed.data.version?.trim() : undefined
      if (version && /^\d+(\.\d+)+$/.test(version)) {
        params.pc_version = version
        params.doubao_pc_version = version
      }
    } catch {
      // Ignore malformed manifest.
    }
  }
  if (lastVersionRaw) {
    const trimmed = lastVersionRaw.trim()
    if (/^\d+\.\d+\.\d+\.\d+$/.test(trimmed)) params.chromium_version = trimmed
  }
  if (localStateRaw) {
    try {
      const parsed = LocalState.safeParse(JSON.parse(localStateRaw))
      const rawDid = parsed.success ? parsed.data.aha?.device?.device_id : undefined
      const did = rawDid !== undefined ? String(rawDid).trim() : ''
      if (/^\d+$/.test(did)) {
        params.device_id = did
        params.fp = `verify_${did}`
        params.tea_uuid = did
      }
    } catch {
      // Ignore malformed Local State.
    }
  }
  for (const [key, value] of Object.entries(logParams)) {
    if (DYNAMIC_PARAM_KEYS.has(key) && value) params[key] = value
  }

  // Never fabricate a device_id: a missing device_id means the desktop app was never initialized.
  if (!params.device_id || !/^\d+$/.test(params.device_id)) return null
  if (!params.tea_uuid) params.tea_uuid = params.device_id
  if (!params.fp) params.fp = `verify_${params.device_id}`
  const pcVersion = params.pc_version || '2.40.20'
  params.pc_version = pcVersion
  params.doubao_pc_version = params.doubao_pc_version || pcVersion
  const chromiumVersion = params.chromium_version || '147.0.7727.149'
  params.chromium_version = chromiumVersion
  const chromiumMajor = chromiumVersion.split('.')[0] || '147'

  return {
    params,
    userAgent: buildDoubaoUserAgent(chromiumMajor, pcVersion),
    chromiumMajor,
    pcVersion,
    sdkVersion: sdk.version,
    sdkSource: sdk.source
  }
}
