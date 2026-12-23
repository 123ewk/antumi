import { execFile, spawn } from 'node:child_process'
import { access } from 'node:fs/promises'

// Opens the real app behind an agent's check-in link (Windows). Its installer registered the URL
// scheme with the app's executable: an empty `<scheme>://` link starts the client in the background or
// opens a web page without showing its window, so Antumi reads the executable from the scheme's
// registered command and launches that directly. No install path is hardcoded.

const REG_TIMEOUT_MS = 3_000

export type CheckinAppDeps = {
  platform?: NodeJS.Platform
  queryRegistry?: (key: string) => Promise<string | null>
  exists?: (file: string) => Promise<boolean>
  launch?: (executable: string) => Promise<boolean>
  openExternal?: (url: string) => Promise<void>
}

export function schemeOfUrl(url: string): string | null {
  try {
    const parsed = new URL(url)
    const match = /^([a-z][a-z0-9+.-]*):$/i.exec(parsed.protocol)
    return match?.[1] ?? null
  } catch {
    return null
  }
}

export function parseRegistryExecutable(output: string): string | null {
  const match = /\bREG_(?:EXPAND_)?SZ\s+(.+)$/m.exec(output)
  if (!match) return null
  const command = match[1]!.trim()
  const quoted = /^"([^"]+)"/.exec(command)
  if (quoted) return quoted[1]!
  const bare = /^(\S+)/.exec(command)
  return bare ? bare[1]! : null
}

function queryRegistry(key: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile('reg.exe', ['query', key, '/ve'], { encoding: 'utf8', windowsHide: true, timeout: REG_TIMEOUT_MS }, (error, stdout) => {
      resolve(error ? null : stdout)
    })
  })
}

async function fileExists(file: string): Promise<boolean> {
  try {
    await access(file)
    return true
  } catch {
    return false
  }
}

export async function resolveRegisteredExecutable(appUrl: string, deps: CheckinAppDeps = {}): Promise<string | null> {
  if ((deps.platform ?? process.platform) !== 'win32') return null
  const scheme = schemeOfUrl(appUrl)
  if (!scheme) return null
  const query = deps.queryRegistry ?? queryRegistry
  const exists = deps.exists ?? fileExists
  const keys = [
    `HKCR\\${scheme}\\shell\\open\\command`,
    `HKCU\\Software\\Classes\\${scheme}\\shell\\open\\command`,
    `HKLM\\Software\\Classes\\${scheme}\\shell\\open\\command`
  ]
  for (const key of keys) {
    const output = await query(key).catch(() => null)
    const executable = output ? parseRegistryExecutable(output) : null
    if (executable && await exists(executable)) return executable
  }
  return null
}

export function launchExecutable(executable: string): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const child = spawn(executable, [], { detached: true, stdio: 'ignore', windowsHide: false })
      child.once('error', () => resolve(false))
      child.once('spawn', () => {
        child.unref()
        resolve(true)
      })
    } catch {
      resolve(false)
    }
  })
}

// Starts the registered executable directly; only when that cannot be found or launched does it fall
// back to opening the link itself.
export async function openRegisteredApp(appUrl: string, deps: CheckinAppDeps = {}): Promise<boolean> {
  if ((deps.platform ?? process.platform) !== 'win32') return false
  const executable = await resolveRegisteredExecutable(appUrl, deps)
  if (executable && await (deps.launch ?? launchExecutable)(executable)) return true
  if (!deps.openExternal) return false
  try {
    await deps.openExternal(appUrl)
    return true
  } catch {
    return false
  }
}
