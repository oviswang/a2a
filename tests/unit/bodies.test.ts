/** How much of what is sent the service holds at one moment, tried without the rest of the service. */
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import express, { type ErrorRequestHandler } from 'express'
import { bodyReader } from '#service/bodies.ts'
import { sendError } from '#service/respond.ts'

const MB = 1024 * 1024
async function serve(t: { after(f: () => void): void }) {
  const app = express(), read = bodyReader({ waitMs: 400 })(6 * MB, (res) => res.req.get('person')!)
  app.post('/', read, (req, res) => { res.json({ got: Object.keys(req.body).length }) })
  app.use(((e, _req, res, _next) => sendError(res, e)) as ErrorRequestHandler)
  const server = app.listen(0, '127.0.0.1'); await new Promise((r) => server.once('listening', r)); t.after(() => { server.closeAllConnections(); server.close() })
  const { port } = server.address() as AddressInfo, open: http.ClientRequest[] = []
  const start = (person: string, size: number) => { const r = http.request({ port, method: 'POST', headers: { person, 'content-type': 'application/json', 'content-length': size } }); r.on('error', () => {}); r.write('{'); open.push(r); return r }
  const ask = async (person: string, size = 10) => { const at = Date.now(), r = await fetch(`http://127.0.0.1:${port}`, { method: 'POST', headers: { person, 'content-type': 'application/json' }, body: `{"a":"${'x'.repeat(size)}"}` }); return { status: r.status, retry: r.headers.get('retry-after'), body: await r.json() as any, ms: Date.now() - at } }
  return { start, ask, settle: () => new Promise((r) => setTimeout(r, 80)), drop: () => { for (const r of open.splice(0)) r.destroy() } }
}

test('one person has four places, and whoever finds none waits, then hears that nothing was done', async (t) => {
  const { start, ask, settle, drop } = await serve(t)
  for (let i = 0; i < 4; i++) start('a', 100); await settle()
  const late = await ask('a'); assert.deepEqual([late.status, late.retry, late.body.code, late.body.retryable], [503, '5', 'UNAVAILABLE', true]); assert.ok(late.ms >= 350)
  assert.equal((await ask('b')).status, 200)
  const waiting = ask('a'); await settle(); drop(); assert.equal((await waiting).status, 200, 'a place that becomes free goes to the next in line')
  start('a', 20_000); await settle(); assert.equal((await ask('a')).status, 503, 'a larger one takes all four'); drop()
})

test('large bodies are held up to 8 MB together, and ordinary ones do not wait for them', async (t) => {
  const { start, ask, settle, drop } = await serve(t)
  start('a', 5 * MB); start('b', 2.5 * MB); await settle()
  assert.equal((await ask('c', MB)).status, 503); assert.equal((await ask('c')).status, 200); assert.equal((await ask('c', 200_000)).status, 200)
  drop(); await settle(); assert.equal((await ask('c', 5 * MB)).status, 200)
  for (let i = 0; i < 10; i++) start(`p${i}`, 256 * 1024); await settle()
  assert.equal((await ask('c')).status, 503, 'together they hold no more than 2.5 MB'); drop(); await settle(); assert.equal((await ask('c')).status, 200)
})

test('a line that is too long is refused at once', async (t) => {
  const { start, ask, settle, drop } = await serve(t)
  for (let i = 0; i < 24; i++) start('a', 100); await settle()
  const r = await ask('a'); assert.equal(r.status, 429); assert.ok(r.ms < 300); drop()
})
