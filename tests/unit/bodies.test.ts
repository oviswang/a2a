/** How much of what is sent the service holds at one moment, tried without the rest of the service. */
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import express, { type ErrorRequestHandler } from 'express'
import { bodyReader } from '#service/bodies.ts'
import { sendError } from '#service/respond.ts'

const MB = 1024 * 1024
async function serve(t: { after(f: () => void): void }, times: Parameters<typeof bodyReader>[0] = {}) {
  const app = express(), read = bodyReader({ waitMs: 400, ...times })(6 * MB, (res) => res.req.get('person')!)
  app.post('/', read, (req, res) => { res.json({ got: Object.keys(req.body).length, ...(req.get('much') ? { much: 'x'.repeat(30 * MB) } : {}) }) })
  app.use(((e, _req, res, _next) => sendError(res, e)) as ErrorRequestHandler)
  const server = app.listen(0, '127.0.0.1'); await new Promise((r) => server.once('listening', r)); t.after(() => { server.closeAllConnections(); server.close() })
  const { port } = server.address() as AddressInfo, open: http.ClientRequest[] = []
  const start = (person: string, size: number) => { const r = http.request({ port, method: 'POST', headers: { person, 'content-type': 'application/json', 'content-length': size } }); r.on('error', () => {}); r.write('{'); open.push(r); return r }
  const ask = async (person: string, size = 10) => { const at = Date.now(), r = await fetch(`http://127.0.0.1:${port}`, { method: 'POST', headers: { person, 'content-type': 'application/json' }, body: `{"a":"${'x'.repeat(size)}"}` }); return { status: r.status, retry: r.headers.get('retry-after'), body: await r.json() as any, ms: Date.now() - at } }
  /** Asks for a long answer and does not fetch it. */
  const leave = (person: string) => { const r = http.request({ port, method: 'POST', headers: { person, much: '1', 'content-type': 'application/json' } }, (res) => { res.on('error', () => {}); res.pause() }); r.on('error', () => {}); r.end('{}'); open.push(r); return r }
  return { start, leave, ask, settle: () => new Promise((r) => setTimeout(r, 80)), drop: () => { for (const r of open.splice(0)) r.destroy() } }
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

test('while somebody waits, a place is only for who sends at a good pace', async (t) => {
  const { start, ask, settle } = await serve(t, { waitMs: 3000, tickMs: 40 })
  const size = 3 * MB, quiet = start('a', 4 * MB), steady = start('b', size), served = new Promise<number | string>((r) => steady.on('response', (res) => { res.resume(); r(res.statusCode!) }).on('error', () => r('cut')))
  const parts = [`"a":"${'x'.repeat(size - 8)}"`, '}'].join('').match(/.{1,150000}/g)!, more = setInterval(() => { if (parts.length) steady.write(parts.shift()!); else clearInterval(more) }, 20); t.after(() => clearInterval(more))
  await settle(); await settle(); await settle(); assert.ok(!quiet.destroyed, 'nobody waits, so there is time')
  const late = await ask('c', 2 * MB); assert.equal(late.status, 200); assert.ok(late.ms < 1000, `${late.ms} ms`); assert.ok(quiet.destroyed); assert.equal(await served, 200)
  // The same for the places of ordinary bodies, whatever they are kept busy with.
  const many = Array.from({ length: 10 }, (_, i) => start(`p${i}`, 256 * 1024)); await settle()
  const next = await ask('d'); assert.equal(next.status, 200); assert.ok(next.ms < 1000, `${next.ms} ms`); assert.ok(many.some((r) => r.destroyed))
})

test('an answer that is not fetched keeps a place of that person, and is dropped after a while', async (t) => {
  const { leave, ask, settle, drop } = await serve(t)
  for (let i = 0; i < 4; i++) leave('a'); await settle(); await settle(); await settle()
  assert.equal((await ask('a')).status, 503); assert.equal((await ask('b')).status, 200)
  drop(); await settle(); assert.equal((await ask('a')).status, 200)
  const short = await serve(t, { fetchMs: 300, waitMs: 3000 })
  for (let i = 0; i < 4; i++) short.leave('a'); await settle(); await settle()
  assert.equal((await short.ask('a')).status, 200, 'an agent that went away does not keep the others out')
})
