import { describe, expect, it } from 'vitest'
import { accessAdded, PLUGIN_ACCESS_SCOPES, PluginAccess } from './plugin-access'

const access = (value: unknown) => PluginAccess.parse(value)

describe('plugin access lists', () => {
  it('defaults every list to empty and keeps the scope vocabulary fixed', () => {
    expect(access({})).toEqual({ antumi: [], network: [], files: [], processes: [] })
    expect(PLUGIN_ACCESS_SCOPES).toEqual(['tasks:read', 'tasks:write', 'conversations:read', 'conversations:content', 'conversations:send', 'workspace:read', 'sources:read', 'agents:read', 'usage:read', 'routines:run', 'model:quick', 'notify'])
  })

  it('accepts reasons with translations and refuses unknown or repeated scopes', () => {
    expect(access({ antumi: [{ scope: 'tasks:read', why: '读取任务标题', translations: { en: { why: 'Reads task titles' } } }] }).antumi).toHaveLength(1)
    expect(PluginAccess.safeParse({ antumi: [{ scope: 'tasks:delete' }] }).success).toBe(false)
    expect(PluginAccess.safeParse({ antumi: [{ scope: 'notify' }, { scope: 'notify', why: 'again' }] }).success).toBe(false)
    expect(PluginAccess.safeParse({ antumi: [{ scope: 'notify', why: 'x'.repeat(201) }] }).success).toBe(false)
  })

  it.each([
    ['https://api.example.com', true],
    ['https://api.example.com:8443', true],
    ['https://api.example.com/', false],
    ['https://api.example.com/v1', false],
    ['https://API.example.com', false],
    ['http://api.example.com', false],
    ['api.example.com', false],
    ['https://user@api.example.com', false]
  ])('takes network entry %s as an https origin: %s', (origin, valid) => {
    expect(PluginAccess.safeParse({ network: [origin] }).success).toBe(valid)
  })

  it('bounds each list', () => {
    expect(PluginAccess.safeParse({ network: Array.from({ length: 33 }, (_, index) => `https://h${index}.example.com`) }).success).toBe(false)
    expect(PluginAccess.safeParse({ files: Array.from({ length: 17 }, (_, index) => ({ path: `~/f${index}`, mode: 'read' })) }).success).toBe(false)
    expect(PluginAccess.safeParse({ files: [{ path: '~/notes', mode: 'execute' }] }).success).toBe(false)
    expect(PluginAccess.safeParse({ processes: Array.from({ length: 17 }, (_, index) => `p${index}`) }).success).toBe(false)
    expect(access({ networkFromSettings: true }).networkFromSettings).toBe(true)
    expect(PluginAccess.safeParse({ networkFromSettings: false }).success).toBe(false)
  })

  const base = access({ antumi: [{ scope: 'tasks:read', why: 'old reason' }], network: ['https://a.example.com'], files: [{ path: '~/notes', mode: 'read' }, { path: '~/out', mode: 'write' }], processes: ['git'] })
  it.each<[string, unknown, unknown, unknown]>([
    ['nothing before or after', undefined, undefined, null],
    ['an absent list after an absent one', undefined, {}, null],
    ['the same list', base, base, null],
    ['a narrower list', base, {}, null],
    ['a changed reason', base, { ...base, antumi: [{ scope: 'tasks:read', why: 'new reason' }] }, null],
    ['reading a path it may write', base, { ...base, files: [...base.files, { path: '~/out', mode: 'read' }] }, null],
    ['a first list naming only what it reaches itself', undefined, { network: ['https://a.example.com'], files: [{ path: '~/notes', mode: 'write' }], processes: ['git'], networkFromSettings: true }, null],
    ['a first list asking for Antumi data', undefined, { network: ['https://a.example.com'], antumi: [{ scope: 'tasks:read' }], networkFromSettings: true }, { antumi: [{ scope: 'tasks:read' }], network: [], files: [], processes: [] }],
    ['an empty list declared, then origins', {}, { network: ['https://a.example.com'] }, { antumi: [], network: ['https://a.example.com'], files: [], processes: [] }],
    ['addresses from settings where there were none', base, { ...base, networkFromSettings: true }, { antumi: [], network: [], files: [], processes: [], networkFromSettings: true }],
    ['addresses from settings kept', { ...base, networkFromSettings: true }, { ...base, networkFromSettings: true }, null],
    ['addresses from settings dropped', { ...base, networkFromSettings: true }, base, null],
    ['a new scope', base, { ...base, antumi: [...base.antumi, { scope: 'notify', why: 'tell you' }] }, { antumi: [{ scope: 'notify', why: 'tell you' }], network: [], files: [], processes: [] }],
    ['a new origin', base, { ...base, network: [...base.network, 'https://b.example.com'] }, { antumi: [], network: ['https://b.example.com'], files: [], processes: [] }],
    ['writing a path it only read', base, { ...base, files: [{ path: '~/notes', mode: 'write' }, { path: '~/out', mode: 'write' }] }, { antumi: [], network: [], files: [{ path: '~/notes', mode: 'write' }], processes: [] }],
    ['a new process', base, { ...base, processes: ['git', 'gh'] }, { antumi: [], network: [], files: [], processes: ['gh'] }],
    ['additions in every part', {}, base, base]
  ])('compares %s', (_, before, after, added) => {
    expect(accessAdded(before === undefined ? undefined : access(before), after === undefined ? undefined : access(after))).toEqual(added)
  })
})
