/** The Loomore mapper against a local stub that hands requests to the real ingest function. No Loomore system is involved. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { execFile } from 'node:child_process'
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ingestReceipt } from '#domain/receipts.ts'
import { drainOutbox } from '#domain/worker.ts'
import { connect, FIELDS, world } from './business.kit.ts'

const path = (p: string) => fileURLToPath(new URL(`../../connectors/loomore/${p}`, import.meta.url))
const row = JSON.parse(readFileSync(path('example/row.json'), 'utf8'))
const run = (args: string[], secret?: string) => new Promise<{ code: number; out: string; err: string }>((done) =>
  execFile(process.execPath, [path('cli.mjs'), ...args], { env: { PATH: process.env['PATH'], ...(secret ? { A2A_CONNECTOR_SECRET: secret } : {}) } }, (e, out, err) => done({ code: e ? Number(e.code) : 0, out, err })))

test('loomore CLI: maps one approved row, signs it, and the service accepts it once', async (t) => {
  const w = await world()
  w.clock = new Date()                                                                 // the CLI signs with the real clock
  const mei = await w.session('mei', 'claude_code', 'studio')
  const c = await connect(w, mei, { projects: { 'demo-series': 'story-in-house' }, fields: [...FIELDS, 'rubric_rev', 'occurred_at', 'rework_minutes'], valid_until: new Date(Date.now() + 86_400_000).toISOString() })
  const stub = createServer((q, s) => { const parts: Buffer[] = []; q.on('data', (d) => parts.push(d)).on('end', async () => {
    const r = await ingestReceipt(w.env, { connectorId: q.url!.split('/')[3]!, headers: q.headers, rawBody: Buffer.concat(parts) })
    s.writeHead(r.status, { 'Content-Type': 'application/json' }).end(JSON.stringify(r.body)) }) })
  await new Promise<void>((ok) => stub.listen(0, '127.0.0.1', ok))
  const dir = mkdtempSync(join(tmpdir(), 'loomore-')), file = join(dir, 'row.json')
  t.after(() => { stub.close(); rmSync(dir, { recursive: true }) })
  const send = (r: object, secret = c.secret) => { writeFileSync(file, JSON.stringify(r)); return run(['--series', 'demo-series', '--row', file, '--to', `http://127.0.0.1:${(stub.address() as AddressInfo).port}/v1/connectors/${c.id}/events`], secret) }

  const first = JSON.parse((await send(row)).out), again = JSON.parse((await send(row)).out)
  assert.deepEqual([first.status, again.status, first.reply.receipt_id === again.reply.receipt_id], [202, 202, true])
  assert.equal(JSON.parse((await send({ ...row, verdict: 'rejected' })).out).status, 409, 'a silent edit of one ledger entry is refused')
  assert.equal(JSON.parse((await send(row, 'wrong')).out).status, 401)
  await drainOutbox(w.env)
  const [d] = (await mei.call('get_deliveries')).deliveries
  assert.deepEqual([d.delivery_id, d.status, d.metrics.rework_minutes, d.methods], ['d-07', 'accepted', 12, 'unknown'])
  assert.equal(new Date(d.metrics.occurred_at).toISOString(), '2026-12-22T02:18:00.000Z')

  for (const [bad, why] of [[{ ...row, script: '小林的私稿' }, /not approved/], [{ ...row, series: 'other' }, /series is not approved/], [{ ...row, work_alias: '/home/lin/ep7' }, /bad value/], [{ ...row, verdict: 'great' }, /unknown verdict/], [{ ...row, ledger_revision: null }, /missing column/]] as const) {
    const r = await send(bad)
    assert.equal(r.code, 2); assert.match(r.err, why); assert.equal(/私稿|\/home/.test(r.err + r.out), false)
  }
  assert.match((await run(['--series', 'demo-series', '--row', path('example/row.json'), '--to', 'https://loomore.example/api'], 'x')).err, /only a local stub/)
  assert.match((await run(['--series', 'demo-series', '--row', path('example/row.json')])).err, /A2A_CONNECTOR_SECRET is not set/)
})
