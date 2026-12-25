import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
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

test('a closed terminal ends the load test and everything it started', async (t) => {
  const s = spawn(process.execPath, [fileURLToPath(new URL('../../scripts/load-test.ts', import.meta.url)), '--steps=1', '--seconds=1'], { stdio: 'ignore' }), ended = new Promise((r) => s.on('exit', r)); t.after(() => s.kill())
  const mine = (dir: string) => existsSync(dir) ? readdirSync(dir).filter((n) => n.startsWith(`a2a-load-${s.pid}-`)).map((n) => join(dir, n)) : []
  // While the folder is being set up the number is negative.
  const started = () => { try { return Number(readFileSync(join(mine('/tmp')[0]!, 'pg/postmaster.pid'), 'utf8').split('\n')[0]) } catch { return 0 } }
  for (const end = Date.now() + 30_000; started() <= 0;) { assert(Date.now() < end && s.exitCode === null, 'it did not start'); await new Promise((r) => setTimeout(r, 20)) }
  const server = started(); assert(process.kill(server, 0)); s.kill('SIGHUP')
  assert.equal(await ended, 130); assert.deepEqual(['/tmp', '/sys/fs/cgroup/cpu', '/sys/fs/cgroup/memory'].flatMap(mine), [])
  // The server takes its files away a moment before its process is gone.
  const gone = () => { try { process.kill(server, 0); return false } catch (e) { return (e as NodeJS.ErrnoException).code === 'ESRCH' } }
  for (const end = Date.now() + 10_000; !gone();) { assert(Date.now() < end, 'the database server still runs'); await new Promise((r) => setTimeout(r, 20)) }
})
