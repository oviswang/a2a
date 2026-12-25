import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { holds, onlyHere, percentile } from '../../scripts/load-test.ts'

test('the load test takes no address that is not this machine', () => {
  for (const ok of ['http://127.0.0.1:8787', 'http://localhost:1', 'http://[::1]:80/mcp', 'postgresql://postgres@127.0.0.1:5432/x']) assert.equal(onlyHere(ok), ok)
  for (const no of ['https://a2a.example', 'http://10.0.0.1', 'http://127.0.0.1.example', 'http://127.0.0.1@example.org/', 'http://0.0.0.0', 'localhost', '', 'postgresql://u:p@db.example/x']) assert.throws(() => onlyHere(no), /only runs against this machine/, no)
  const run = (...args: string[]) => spawnSync(process.execPath, [fileURLToPath(new URL('../../scripts/load-test.ts', import.meta.url)), ...args], { encoding: 'utf8' })
  assert.match(run('https://service.example').stderr, /only runs against this machine/); assert.match(run('http://127.0.0.1:1').stderr, /takes no address/); assert.match(run('--steps=0').stderr, /usage/)
})

test('a load holds only without errors and with every kind of read under the limit', () => {
  assert.equal(percentile([1, 2, 3, 4], 0.5), 2); assert.equal(percentile(Array.from({ length: 100 }, (_, i) => i + 1), 0.95), 95); assert.equal(percentile([7], 0.99), 7); assert(Number.isNaN(percentile([], 0.5)))
  const seen = (kind: 'read' | 'search' | 'export', ms: number, error?: string) => ({ kind, ms, org: 'o', ...(error ? { error } : {}) })
  assert.equal(holds([seen('read', 10), seen('search', 999), seen('export', 5000)]), true, 'an export is no ordinary read')
  assert.equal(holds([seen('read', 10), seen('search', 1001)]), false); assert.equal(holds([seen('read', 10), seen('export', 10, '500')]), false)
})
