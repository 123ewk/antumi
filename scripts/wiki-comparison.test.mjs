import assert from 'node:assert/strict'
import { test } from 'node:test'
import { evidencePrefixes, summarizeBudget } from './wiki-comparison.mjs'

test('only matching source lines count, including context lines and hyphenated paths', () => {
  const output = 'src/other.ts:2:guard()\nsrc/a-b.ts:5:call()\nsrc/a-b.ts-6-guard()\n'
  const facts = [['src/a-b.ts', 'guard()'], ['src/a-b.ts', 'call()']]
  assert.deepEqual(evidencePrefixes(output, facts), [output, output.split('src/a-b.ts-6')[0]])
  assert.throws(() => evidencePrefixes(output, [['src/missing.ts', 'call()']]), /missing/i)
})

test('equal budget includes fixed costs, missing a condition is not a complete case', () => {
  const tasks = [[1, 50, 60], [5, 12, 61], [99, 100]]
  assert.deepEqual(summarizeBudget(tasks, 40, 100), { any: 2, complete: 1, facts: 5 })
  assert.deepEqual(summarizeBudget(tasks, 0, 100), { any: 3, complete: 3, facts: 8 })
})
