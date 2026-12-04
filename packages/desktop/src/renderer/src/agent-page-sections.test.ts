import { describe, expect, it } from 'vitest'
import { agentPageSection, agentPageSections, type AgentPageFacts } from './agent-page-sections'

const none: AgentPageFacts = { home: false, work: false, routines: false, channels: false, memory: false, permissions: false }

describe('agentPageSections', () => {
  it.each([
    ['an agent being made', none, ['config']],
    ['a plain saved agent', { ...none, memory: true, permissions: true }, ['memory', 'permissions', 'config']],
    ['one with a home', { ...none, home: true, memory: true, permissions: true }, ['home', 'memory', 'permissions', 'config']],
    ['one with work only', { ...none, work: true, memory: true }, ['work', 'memory', 'config']],
    ['one a routine runs', { ...none, routines: true, permissions: true }, ['routines', 'permissions', 'config']],
    ['one on chat platforms', { ...none, channels: true }, ['channels', 'config']],
    ['one with everything', { home: true, work: true, routines: true, channels: true, memory: true, permissions: true },
      ['home', 'work', 'routines', 'channels', 'memory', 'permissions', 'config']]
  ] as const)('%s', (_name, facts, sections) => {
    expect(agentPageSections(facts)).toEqual(sections)
  })
})

describe('agentPageSection', () => {
  it.each([
    ['the one picked, where shown', ['home', 'memory', 'config'], 'memory', 'memory'],
    ['the first standing one, with none picked', ['work', 'routines', 'memory', 'config'], null, 'work'],
    ['the first standing one, for one picked that is gone', ['channels', 'memory', 'config'], 'home', 'channels'],
    ['config where nothing stands, never memory or permissions', ['memory', 'permissions', 'config'], null, 'config'],
    ['config for a picked one gone where nothing stands', ['memory', 'config'], 'work', 'config']
  ] as const)('%s', (_name, sections, picked, opened) => {
    expect(agentPageSection(sections, picked)).toBe(opened)
  })
})
