import { describe, expect, it } from 'vitest'
import { rpcSchemas } from './rpc'

describe('agentProfiles.save params', () => {
  const params = rpcSchemas['agentProfiles.save'].params
  const base = { name: 'Worker', agent: 'claude', capability: 'develop' }

  it('tells a delegationMode left out from one cleared, so a writer from before the field keeps the saved mode', () => {
    expect(params.parse(base).delegationMode).toBeUndefined()
    expect(params.parse({ ...base, delegationMode: null }).delegationMode).toBeNull()
    expect(params.parse({ ...base, delegationMode: 'ask' }).delegationMode).toBe('ask')
    expect(() => params.parse({ ...base, delegationMode: 'plan' })).toThrow()
  })
})

describe('agentCalls.dispatch params', () => {
  const params = rpcSchemas['agentCalls.dispatch'].params
  const id = '11111111-1111-4111-8111-111111111111'

  it('keeps the capability named beside a saved agent, which core reads as read-only for this call', () => {
    expect(params.parse({ id, profileId: id, capability: 'readOnly', instruction: 'Look' })).toMatchObject({ profileId: id, capability: 'readOnly' })
    expect(params.parse({ id, profileId: id, instruction: 'Look' }).capability).toBeUndefined()
  })
})
