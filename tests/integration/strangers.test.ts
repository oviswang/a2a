/** What somebody without an account can make the service hold: bodies that are begun and never finished, and events for connections that do not exist. */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import http from 'node:http'
import { startTestService } from '#service/testing.ts'
import { revealConnectorSecret } from '#domain/receipts.ts'
import { world } from '../harness.ts'

const w = await world(), s = await startTestService(w, { trustProxyHops: 1 }), id = 'cn_studio_1'; after(() => s.close())
await w.sql(`INSERT INTO connector_grants(org_id,connector_id,source,projects,fields,purpose,retention_days,valid_until,key_ref,approved_by) VALUES ('studio',$1,'loomore','{"P1":"story"}','{status}','trial',30,'2027-03-01T00:00:00Z','k','user_mei')`, [id])
const key = (await revealConnectorSecret(w.env, 'user_mei', id)).secret, now = () => String(Math.floor(w.clock.getTime() / 1000)), soon = (ms: number) => new Promise((r) => setTimeout(r, ms))
/** Says it will send `size` bytes, sends a few and stops. */
function begin(path: string, from: string, size: number, headers: Record<string, string> = {}) {
  const it: { status: number; gone: boolean; close: () => void } = { status: 0, gone: false, close: () => r.destroy() }
  const r = http.request(s.origin + path, { method: 'POST', agent: false, headers: { 'x-forwarded-for': from, 'content-type': 'application/x-www-form-urlencoded', 'content-length': String(size), ...headers } }, (a) => { it.status = a.statusCode!; a.resume() })
  r.on('error', () => { it.gone = true }); r.write('x'.repeat(200)); return it
}
const genuine = async (from: string, n: number) => { const raw = JSON.stringify({ n }), t = now(); return (await fetch(`${s.origin}/v1/connectors/${id}/events`, { method: 'POST', headers: { 'x-forwarded-for': from, 'a2a-timestamp': t, 'a2a-signature': `v1=${createHmac('sha256', key).update(`${t}.`).update(raw).digest('hex')}` }, body: raw })).status }

test('an event for a connection that does not exist, or without a current time, is refused before its body is read', async () => {
  const cases = [begin('/v1/connectors/cn_none/events', '203.0.113.1', 16_000, { 'a2a-timestamp': now() }), begin(`/v1/connectors/${id}/events`, '203.0.113.1', 16_000), begin(`/v1/connectors/${id}/events`, '203.0.113.1', 16_000, { 'a2a-timestamp': '1000000000' })]
  await soon(500); assert.deepEqual(cases.map((c) => c.status), [401, 401, 401]); for (const c of cases) c.close()
  assert.equal(await genuine('203.0.113.1', 1), 422, 'a signed one is read')
  const large = begin(`/v1/connectors/${id}/events`, '203.0.113.1', 16 * 1024 + 1, { 'a2a-timestamp': now() }); await soon(200); assert.equal(large.status, 413); large.close()
})

test('events begun and not finished keep few places, and the genuine sender goes on', async () => {
  const open = Array.from({ length: 60 }, (_, i) => begin(`/v1/connectors/${id}/events`, `198.51.100.${i % 2}`, 16_000, { 'a2a-timestamp': now() })); await soon(300)
  const t = Date.now(); assert.equal(await genuine('203.0.113.2', 2), 422); assert.ok(Date.now() - t < 1000, `${Date.now() - t} ms`)
  await soon(3500); assert.ok(open.filter((c) => c.gone).length >= 8, 'those that hold a place while others wait lose it'); for (const c of open) c.close()
})

test('forms and token requests begun and not finished keep few places of one address, and nobody else waits', async () => {
  for (const [path, size] of [['/oauth/token', 56_000], ['/oauth/register', 16_000], ['/do/invite/studio', 64_000]] as const) {
    const open = Array.from({ length: 150 }, () => begin(path, '198.51.100.9', size, path === '/oauth/register' ? { 'content-type': 'application/json' } : {})); await soon(300)
    const t = Date.now(), r = await fetch(`${s.origin}/oauth/token`, { method: 'POST', headers: { 'x-forwarded-for': '203.0.113.3' }, body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: 'none', client_id: 'none' }) }); assert.ok([400, 401].includes(r.status)); await r.text()
    const page = await fetch(`${s.origin}/logout`, { method: 'POST', redirect: 'manual', headers: { 'x-forwarded-for': '203.0.113.3' }, body: new URLSearchParams({ csrf: 'x' }) }); assert.ok(page.status < 500 && page.status !== 429, String(page.status)); await page.text()
    assert.ok(Date.now() - t < 1000, `${path}: ${Date.now() - t} ms`); await soon(3000)
    assert.ok(open.some((c) => c.status === 429 || c.status === 503) || open.filter((c) => c.gone).length > 2, `${path}: somebody has to give way`); for (const c of open) c.close(); await soon(100)
  }
})

test('many small token requests from one address at the same moment are all answered', async () => {
  const all = await Promise.all(Array.from({ length: 200 }, () => fetch(`${s.origin}/oauth/token`, { method: 'POST', headers: { 'x-forwarded-for': '203.0.113.4' }, body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: 'none', client_id: 'none' }) }).then(async (r) => { await r.text(); return r.status })))
  assert.deepEqual([...new Set(all)].filter((x) => ![400, 401].includes(x)), [])
})

test('a form that is too long, or fails, is answered with a page in a browser', async () => {
  const b = s.browser('mei'), html = { accept: 'text/html,*/*;q=0.8' }
  const long = await b.open('/connections', { method: 'POST', body: new URLSearchParams({ csrf: 'x', change: 'y'.repeat(200_000) }), headers: html }); assert.equal(long.status, 413); assert.match(long.text, /^<!doctype html>/i)
  const packed = await fetch(`${s.origin}/connections`, { method: 'POST', headers: { ...html, 'x-forwarded-for': '203.0.113.5', 'content-encoding': 'gzip', 'content-type': 'application/x-www-form-urlencoded' }, body: 'x' }); assert.equal(packed.status, 415); assert.match(await packed.text(), /^<!doctype html>/i)
})
