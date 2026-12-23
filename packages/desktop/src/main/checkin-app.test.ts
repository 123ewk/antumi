import { describe, expect, it, vi } from 'vitest'
import { openRegisteredApp, parseRegistryExecutable, resolveRegisteredExecutable, schemeOfUrl } from './checkin-app'

describe('check-in app executable lookup', () => {
  it('reads the executable from a registered scheme command', () => {
    expect(schemeOfUrl('doubaoapp://')).toBe('doubaoapp')
    expect(schemeOfUrl('not a url')).toBeNull()
    expect(parseRegistryExecutable('    (默认)    REG_SZ    "C:\\Apps\\Doubao\\Doubao.exe" -- --open-url="%1"')).toBe('C:\\Apps\\Doubao\\Doubao.exe')
    expect(parseRegistryExecutable('(Default) REG_EXPAND_SZ C:\\Apps\\Doubao\\Doubao.exe --open-url="%1"')).toBe('C:\\Apps\\Doubao\\Doubao.exe')
    expect(parseRegistryExecutable('ERROR: The system was unable to find the specified registry key')).toBeNull()
  })

  it('actively finds the executable from the registry, with no fixed install path and no other platforms', async () => {
    const custom = 'D:\\Custom\\Doubao\\Doubao.exe'
    expect(await resolveRegisteredExecutable('doubaoapp://', {
      platform: 'win32',
      queryRegistry: async (key) => key.startsWith('HKCR') ? `    (默认)    REG_SZ    "${custom}" -- --open-url="%1"` : null,
      exists: async (file) => file === custom
    })).toBe(custom)
    // Falls through to HKCU when HKCR has nothing, and to HKLM after that.
    expect(await resolveRegisteredExecutable('doubaoapp://', {
      platform: 'win32',
      queryRegistry: async (key) => key.startsWith('HKCU') ? `REG_SZ "${custom}"` : null,
      exists: async (file) => file === custom
    })).toBe(custom)
    expect(await resolveRegisteredExecutable('doubaoapp://', {
      platform: 'win32',
      queryRegistry: async (key) => key.startsWith('HKLM') ? `REG_SZ "${custom}"` : null,
      exists: async (file) => file === custom
    })).toBe(custom)
    // A stale registered path is not returned, and nothing is guessed off the registry.
    expect(await resolveRegisteredExecutable('doubaoapp://', {
      platform: 'win32',
      queryRegistry: async (key) => key.startsWith('HKCR') ? `REG_SZ "${custom}"` : null,
      exists: async () => false
    })).toBeNull()
    expect(await resolveRegisteredExecutable('doubaoapp://', {
      platform: 'win32',
      queryRegistry: async () => null,
      exists: async () => true
    })).toBeNull()
    expect(await resolveRegisteredExecutable('doubaoapp://', {
      platform: 'darwin',
      queryRegistry: async () => `REG_SZ "/Applications/Doubao.app"`,
      exists: async () => true
    })).toBeNull()
  })

  it('launches the registered executable directly and only falls back to the link when needed', async () => {
    const executable = 'D:\\Custom\\Doubao\\Doubao.exe'
    const registry = async (key: string) => key.startsWith('HKCR') ? `REG_SZ "${executable}" -- --open-url="%1"` : null
    const launch = vi.fn(async () => true)
    const openExternal = vi.fn(async () => {})
    expect(await openRegisteredApp('doubaoapp://', { platform: 'win32', queryRegistry: registry, exists: async () => true, launch, openExternal })).toBe(true)
    expect(launch).toHaveBeenCalledWith(executable)
    expect(openExternal).not.toHaveBeenCalled()

    const failingLaunch = vi.fn(async () => false)
    expect(await openRegisteredApp('doubaoapp://', { platform: 'win32', queryRegistry: registry, exists: async () => true, launch: failingLaunch, openExternal })).toBe(true)
    expect(openExternal).toHaveBeenCalledWith('doubaoapp://')

    const fallbackExternal = vi.fn(async () => {})
    expect(await openRegisteredApp('doubaoapp://', { platform: 'win32', queryRegistry: async () => null, exists: async () => true, openExternal: fallbackExternal })).toBe(true)
    expect(fallbackExternal).toHaveBeenCalledWith('doubaoapp://')

    const refusing = vi.fn(async () => { throw new Error('no handler') })
    expect(await openRegisteredApp('doubaoapp://', { platform: 'win32', queryRegistry: async () => null, exists: async () => true, openExternal: refusing })).toBe(false)
    expect(await openRegisteredApp('doubaoapp://', { platform: 'darwin', queryRegistry: registry, exists: async () => true, launch, openExternal })).toBe(false)
  })
})
