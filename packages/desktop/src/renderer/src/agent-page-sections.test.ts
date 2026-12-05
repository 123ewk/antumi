import { describe, expect, it } from 'vitest'
import { agentPageSection, agentPageSections, type AgentPageFacts } from './agent-page-sections'

const none: AgentPageFacts = { home: false, work: false, routines: false, channels: false, memory: false, permissions: false }

describe('agentPageSections', () => {
  it.each([
    ['an agent being made, as a plain saved one', { ...none, memory: true, permissions: true }, ['config', 'memory', 'permissions']],
    ['one where memory is not kept', none, ['config']],
    ['a plain saved agent, config on top', { ...none, memory: true, permissions: true }, ['config', 'memory', 'permissions']],
    ['one with a home', { ...none, home: true, memory: true, permissions: true }, ['home', 'config', 'memory', 'permissions']],
    ['one with work only', { ...none, work: true, memory: true }, ['work', 'config', 'memory']],
    ['one a routine runs', { ...none, routines: true, permissions: true }, ['routines', 'config', 'permissions']],
    ['one on chat platforms', { ...none, channels: true }, ['channels', 'config']],
    ['one with everything', { home: true, work: true, routines: true, channels: true, memory: true, permissions: true },
      ['home', 'work', 'routines', 'channels', 'config', 'memory', 'permissions']]
  ] as const)('%s', (_name, facts, sections) => {
    expect(agentPageSections(facts)).toEqual(sections)
  })
})

describe('agentPageSection', () => {
  it.each([
    ['the one picked, where shown', ['home', 'config', 'memory'], 'memory', 'memory'],
    ['the first standing one, with none picked', ['work', 'routines', 'config', 'memory'], null, 'work'],
    ['the first standing one, for one picked that is gone', ['channels', 'config', 'memory'], 'home', 'channels'],
    ['config where nothing stands, never memory or permissions', ['config', 'memory', 'permissions'], null, 'config'],
    ['config for a picked one gone where nothing stands', ['config', 'memory'], 'work', 'config']
  ] as const)('%s', (_name, sections, picked, opened) => {
    expect(agentPageSection(sections, picked)).toBe(opened)
  })
})
