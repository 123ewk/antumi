import { describe, expect, it } from 'vitest'
import { parseGlmQuota } from './glm-plan-usage'

const quota = { code: 200, msg: 'ok', success: true, data: { level: 'pro', limits: [
  { type: 'TOKENS_LIMIT', unit: 3, number: 5, usage: 1000, currentValue: 250, remaining: 750, nextResetTime: 1_800_000_000_000 },
  { type: 'TOKENS_LIMIT', unit: 6, number: 1, percentage: 40, nextResetTime: 1_800_500_000_000 },
  { type: 'TIME_LIMIT', unit: 5, number: 1, usage: 100, currentValue: 10 },
  { type: 'TOKENS_LIMIT', unit: 9, number: 1, percentage: 5 }
] } }

describe('GLM Coding Plan quota', () => {
  it('reads the 5-hour, weekly and monthly windows, leaving one it cannot place', () => {
    expect(parseGlmQuota(quota)).toEqual({ plan: 'pro', windows: [
      { kind: 'session', model: null, usedPercent: 25, windowMinutes: 300, resetsAt: 1_800_000_000_000 },
      { kind: 'weekly', model: null, usedPercent: 40, windowMinutes: 10_080, resetsAt: 1_800_500_000_000 },
      { kind: 'monthly', model: null, usedPercent: 10, windowMinutes: 43_200, resetsAt: null }
    ] })
    expect(() => parseGlmQuota({ code: 1001, msg: 'invalid key', success: false })).toThrow('invalid key')
  })
})
