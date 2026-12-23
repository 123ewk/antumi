import { execFile, spawn } from 'node:child_process'
import { access } from 'node:fs/promises'
import path from 'node:path'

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

const SHOW_WINDOW_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class AntumiCheckinAppWin {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint wp);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder b, int n);
  public struct RECT { public int L, T, R, B; }
}
"@
$name = $env:ANTUMI_APP_EXE_NAME
$deadline = (Get-Date).AddSeconds(10)
$shown = $false
do {
  $pids = @(Get-CimInstance Win32_Process | Where-Object { $_.Name -ieq $name } | ForEach-Object { [uint32]$_.ProcessId })
  if ($pids.Count -gt 0) {
    $script:bestH = [IntPtr]::Zero
    $script:bestArea = 0
    $cb = [AntumiCheckinAppWin+EnumProc]{
      param($h, $l)
      $wp = [uint32]0
      [AntumiCheckinAppWin]::GetWindowThreadProcessId($h, [ref]$wp) | Out-Null
      if ($pids -contains $wp) {
        $cls = New-Object System.Text.StringBuilder 256
        [AntumiCheckinAppWin]::GetClassName($h, $cls, 256) | Out-Null
        if ($cls.ToString() -eq 'Chrome_WidgetWin_1') {
          $r = New-Object AntumiCheckinAppWin+RECT
          [AntumiCheckinAppWin]::GetWindowRect($h, [ref]$r) | Out-Null
          $area = ($r.R - $r.L) * ($r.B - $r.T)
          if ($area -gt $script:bestArea) { $script:bestArea = $area; $script:bestH = $h }
        }
      }
      return $true
    }
    [AntumiCheckinAppWin]::EnumWindows($cb, [IntPtr]::Zero) | Out-Null
    if ($script:bestH -ne [IntPtr]::Zero) {
      [AntumiCheckinAppWin]::ShowWindow($script:bestH, 9) | Out-Null
      [AntumiCheckinAppWin]::SetForegroundWindow($script:bestH) | Out-Null
      Start-Sleep -Milliseconds 250
      if ([AntumiCheckinAppWin]::IsWindowVisible($script:bestH)) { $shown = $true; break }
    }
  }
  Start-Sleep -Milliseconds 300
} while ((Get-Date) -lt $deadline)
if ($shown) { [Console]::Out.Write('ok') } else { [Console]::Out.Write('no-window') }
`

function windowsPowerShell(env: NodeJS.ProcessEnv = process.env): string {
  const root = env.SystemRoot || env.SYSTEMROOT
  return root ? path.win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe') : 'powershell.exe'
}

function showAppWindow(executableName: string): Promise<boolean> {
  return new Promise((resolve) => {
    execFile(
      windowsPowerShell(),
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', SHOW_WINDOW_SCRIPT],
      {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 15_000,
        maxBuffer: 256 * 1024,
        env: { ...process.env, ANTUMI_APP_EXE_NAME: executableName }
      },
      (error, stdout) => resolve(!error && stdout.trim() === 'ok')
    )
  })
}

export async function launchExecutable(executable: string): Promise<boolean> {
  const launched = await new Promise<boolean>((resolve) => {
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
  if (!launched) return false
  // The client can start minimized or hidden (it remembers its tray state); bring its main window up.
  await showAppWindow(path.win32.basename(executable))
  return true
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
