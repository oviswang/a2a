/** How much a caller can make the service read, hold and write out at once, and that ordinary use does not notice. */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { gzipSync } from 'node:zlib'
import { startTestService } from '#service/testing.ts'
import { world } from '../harness.ts'

const w = await world(), s = await startTestService(w)
after(() => s.close())
const mei = await s.authorize({ user: 'mei', clientName: 'Codex', singleOrg: 'studio' }), MB = 1024 * 1024
const RPC = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }
const send = async (path: string, body: string | Uint8Array, headers: Record<string, string> = {}, token = mei.accessToken, origin = s.origin) => {
  const r = await fetch(origin + path, { method: 'POST', headers: { authorization: `Bearer ${token}`, ...RPC, ...headers }, body }), text = await r.text()
  return { status: r.status, body: JSON.parse(text) as any, size: text.length, headers: r.headers }
}
const PATHS = ['/v1/ops/whoami', '/v1/imports/preview', '/mcp']

test('a compressed body is refused by name, and nothing is unpacked', async () => {
  for (const path of PATHS) for (const encoding of ['gzip', 'br', 'deflate']) {
    const r = await send(path, gzipSync('{"input":{}}'), { 'content-encoding': encoding })
    assert.equal(r.status, 415, path); assert.match(r.body.message, /Compressed request bodies are not accepted/)
  }
  assert.equal((await send('/v1/ops/whoami', '{"input":{}}', { 'content-encoding': 'identity' })).status, 200)
})

test('a body with far more values than any operation takes is refused before it is parsed', async () => {
  for (const [path, size] of [['/v1/ops/whoami', MB], ['/v1/imports/preview', 6 * MB], ['/mcp', MB]] as const) for (const unit of ['[],', '{},', '1,', '{"a":[1]},']) {
    const n = Math.floor((size - 100) / unit.length), r = await send(path, `{"input":[${unit.repeat(n)}0]}`)
    assert.equal(r.status, 422, `${path} ${unit}`); assert.match(r.body.message, /too many values/)
  }
  // What stands inside a string is text, however it looks.
  const text = JSON.stringify({ input: { query: `${'[],{}\\",'.repeat(5000)}"[,` } })
  assert.equal((await send('/v1/ops/search_assets', text)).status, 422)
  assert.equal((await send('/v1/ops/whoami', Buffer.from('{"input":{}}', 'utf16le'), { 'content-type': 'application/json; charset=utf-16le' })).status, 415)
})

test('what is too large is refused by what it says of itself', async () => {
  for (const [path, size] of [['/v1/ops/whoami', MB], ['/v1/imports/preview', 6 * MB], ['/mcp', MB]] as const) assert.equal((await send(path, 'x'.repeat(size + 1))).status, 413, path)
})

test('one person still imports a file of 6 MB', async () => {
  const session = await w.session('mei', 'codex', 'studio')
  const fields = ['event_id', 'project', 'delivery_id', 'revision', 'source_revision', 'status', 'review_ref'], c = await session.confirmed('create_connector', { source: 'loomore', projects: { story: 'story' }, fields, purpose: 'Deliveries', retention_days: 30, valid_until: '2027-06-01T00:00:00Z' })
  const b = JSON.stringify({ input: { connector_id: c.connector_id, format: 'csv', content: `${fields.join()}\n${Array.from({ length: 1000 }, (_, i) => `e-${i},story,d-${i},1,1,accepted,r-${i}`).join('\n')}` } })
  const r = await send('/v1/imports/preview', b + ' '.repeat(6 * MB - b.length), { 'idempotency-key': 'k-import' })
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300)); assert.equal(r.body.data.counts.ready, 1000)
})

test('forty members with ordinary calls at the same moment are all served', async () => {
  const people = await Promise.all(Array.from({ length: 40 }, async (_, i) => { await w.join(`m${i}`, 'studio'); return (await s.authorize({ user: `m${i}`, clientName: 'Codex', singleOrg: 'studio' })).accessToken }))
  for (const call of [(t: string) => send('/v1/ops/suggest_assets', '{"input":{"task_kind":"subtitle_check","explicit":true}}', {}, t), (t: string) => send('/mcp', '{"jsonrpc":"2.0","id":1,"method":"tools/list"}', {}, t), (t: string) => send('/mcp', '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"whoami","arguments":{}}}', {}, t)])
    assert.deepEqual([...new Set((await Promise.all(people.map(call))).map((r) => r.status))], [200])
  // A proxy or client may leave out how long the body is.
  const unsaid = (t: string) => fetch(`${s.origin}/v1/ops/whoami`, { method: 'POST', headers: { authorization: `Bearer ${t}`, 'content-type': 'application/json' }, body: new Blob(['{"input":{}}']).stream(), duplex: 'half' } as RequestInit)
  assert.deepEqual([...new Set((await Promise.all(people.map(unsaid))).map((r) => r.status))], [200])
  // One agent that asks for a dozen things at once waits for some of them, and gets them all.
  assert.deepEqual([...new Set((await Promise.all(Array.from({ length: 12 }, () => send('/v1/ops/whoami', '{"input":{}}')))).map((r) => r.status))], [200])
})

test('somebody who sends slowly keeps places of their own only', async () => {
  const open = Array.from({ length: 8 }, () => { const r = http.request(`${s.origin}/v1/ops/whoami`, { method: 'POST', headers: { authorization: `Bearer ${mei.accessToken}`, 'content-type': 'application/json', 'content-length': '1000' } }); r.on('error', () => {}); r.write('{'); return r })
  await new Promise((r) => setTimeout(r, 200))
  const lin = await s.authorize({ user: 'lin', clientName: 'Codex', singleOrg: 'guild' }), t = Date.now()
  assert.equal((await send('/v1/ops/whoami', '{"input":{}}', {}, lin.accessToken)).status, 200); assert.ok(Date.now() - t < 2000)
  for (const r of open) r.destroy()
  await new Promise((r) => setTimeout(r, 200))
  assert.equal((await send('/v1/ops/whoami', '{"input":{}}')).status, 200, 'their places are free again')
})

test('a batch cannot ask for more than ten things, or for the whole list more than once', async () => {
  const batch = (...methods: string[]) => send('/mcp', JSON.stringify(methods.map((method, id) => ({ jsonrpc: '2.0', id, method }))))
  assert.equal((await batch(...Array(10).fill('ping'))).status, 200); assert.equal((await batch('ping', 'tools/list')).status, 200)
  for (const r of [await batch(...Array(11).fill('ping')), await batch('tools/list', 'tools/list')]) { assert.equal(r.status, 413); assert.match(r.body.message, /tools\/list/) }
})

test('the public description is the same bytes for everybody, may be kept, and is limited per address', async (t) => {
  const tight = await startTestService(w, { limits: { connection: 100, org: 100, ip: 5 } }); t.after(tight.close)
  const all = []; for (let i = 0; i < 7; i++) all.push(await fetch(`${tight.origin}/v1/openapi.json`))
  assert.deepEqual(all.map((r) => r.status), [200, 200, 200, 200, 200, 429, 429]); assert.match(all[0]!.headers.get('cache-control')!, /^public, max-age=\d+$/); assert.match(all[0]!.headers.get('content-type')!, /^application\/json/)
  const [a, b] = [await all[0]!.text(), await all[1]!.text()]; assert.equal(a, b); assert.ok(JSON.parse(a).paths['/v1/imports/preview'])
})

test('several connections of one person share twice the budget of one', async (t) => {
  const tight = await startTestService(w, { limits: { connection: 5, org: 1000, ip: 1000 } }); t.after(tight.close)
  const said: number[] = []
  for (let i = 0; i < 3; i++) { const c = await tight.authorize({ user: 'zhou', clientName: 'Codex', singleOrg: 'studio' }); for (let n = 0; n < 4; n++) said.push((await send('/v1/ops/whoami', '{"input":{}}', {}, c.accessToken, tight.origin)).status) }
  assert.deepEqual(said, [...Array(10).fill(200), 429, 429])
})

test('an answer about wrong input stays short and says how much it leaves out', async () => {
  const many = Object.fromEntries(Array.from({ length: 3000 }, (_, i) => [`${'k'.repeat(100)}${i}`, 1]))
  const r = await send('/v1/ops/search_assets', JSON.stringify({ input: many })); assert.equal(r.status, 422); assert.equal(r.body.details.problems.length, 20); assert.ok(r.body.details.more_problems >= 2980); assert.ok(r.size < 10_000)
  const list = await send('/v1/ops/search_assets', JSON.stringify({ input: { query: '字幕', kinds: Array.from({ length: 4000 }, (_, i) => ({ i })) } })); assert.deepEqual(list.body.details, { problems: ['/kinds maxItems'] })
})

test('a long text is refused for its length, before anything reads it', async () => {
  const c = await s.authorize({ user: 'lin', clientName: 'Codex', singleOrg: 'studio' })
  const text = 'AB-'.repeat(200_000), t = Date.now()
  const r = await fetch(`${s.origin}/v1/ops/prepare_share`, { method: 'POST', headers: { authorization: `Bearer ${c.accessToken}`, 'content-type': 'application/json', 'idempotency-key': 'k-long' }, body: JSON.stringify({ input: { kind: 'skill', title: 'x', payload: { inputs: 'a', steps: text, outputs: 'b' }, audience: 'org', license_id: 'studio-internal-demo', applicability: { task_kinds: ['x'], languages: ['zh'], markets: ['demo'] } } }) })
  const body = await r.json() as any
  assert.equal(r.status, 422); assert.deepEqual(body.details.problems, [{ field: 'content', rule: 'too_large' }], JSON.stringify(body).slice(0, 300)); assert.ok(Date.now() - t < 1500, `${Date.now() - t} ms`)
})
