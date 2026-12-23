import { describe, expect, it } from 'vitest'
import { parseRegistryExecutable, resolveRegisteredExecutable, schemeOfUrl } from './checkin-app'

describe('check-in app executable lookup', () => {
  it('reads the executable from a registered scheme command', () => {
    expect(schemeOfUrl('doubaoapp://')).toBe('doubaoapp')
    expect(schemeOfUrl('not a url')).toBeNull()
    expect(parseRegistryExecutable('    (默认)    REG_SZ    "C:\\Apps\\Doubao\\Doubao.exe" -- --open-url="%1"')).toBe('C:\\Apps\\Doubao\\Doubao.exe')
    expect(parseRegistryExecutable('(Default) REG_EXPAND_SZ C:\\Apps\\Doubao\\Doubao.exe --open-url="%1"')).toBe('C:\\Apps\\Doubao\\Doubao.exe')
    expect(parseRegistryExecutable('ERROR: The system was unable to find the specified registry key')).toBeNull()
  })

  it('resolves the registered executable from the registry instead of a fixed path, and never off Windows', async () => {
    const custom = 'D:\\Custom\\Doubao\\Doubao.exe'
    expect(await resolveRegisteredExecutable('doubaoapp://', {
      platform: 'win32',
      queryRegistry: async (key) => key.startsWith('HKCR') ? `    (默认)    REG_SZ    "${custom}" -- --open-url="%1"` : null,
      exists: async (file) => file === custom
    })).toBe(custom)
    expect(await resolveRegisteredExecutable('doubaoapp://', {
      platform: 'win32',
      queryRegistry: async () => null,
      exists: async () => true
    })).toBeNull()
    expect(await resolveRegisteredExecutable('doubaoapp://', {
      platform: 'win32',
      queryRegistry: async () => `REG_SZ "C:\\Missing\\Doubao.exe"`,
      exists: async () => false
    })).toBeNull()
    expect(await resolveRegisteredExecutable('doubaoapp://', {
      platform: 'darwin',
      queryRegistry: async () => `REG_SZ "/Applications/Doubao.app"`,
      exists: async () => true
    })).toBeNull()
  })
})
