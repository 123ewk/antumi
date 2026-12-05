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
