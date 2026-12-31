/** The recurring look when things break: the real service as a process of its own, clients of two kinds over HTTP, answers that never arrive, and a service that falls over. No decision is lost, and nobody confirms that they have read anything. */
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { place, type Place } from '../../scripts/probe-place.ts'
import { devMethods, fill, ORG, person } from '../../scripts/trigger-probe/world.ts'

type Obj = Record<string, any>
const home = mkdtempSync(join(tmpdir(), 'a2a-looks-')), org = ORG.A.id; let p: Place, n = 0
/** An agent of the person that begins anew each time, as a scheduled task does. `lose`: the service does its work and the answer goes nowhere, as when the client ends or the line breaks. */
const agent = async (name: string) => {
  const { accessToken } = await p.at.authorize({ user: 'mara', clientName: name, singleOrg: org }), headers = { authorization: `Bearer ${accessToken}` }
  const look = async (input: Obj = { scheduled: true }): Promise<Obj> => { const c = new Client({ name, version: '1' }); await c.connect(new StreamableHTTPClientTransport(new URL(`${p.origin}/mcp`), { requestInit: { headers } }) as any); try { const r = await c.callTool({ name: 'list_waiting', arguments: input }) as Obj, t = JSON.parse(r['content'][0].text); assert.ok(!r['isError'], JSON.stringify(t)); return t.data ?? t } finally { await c.close() } }
  const lose = (when: 'answered' | 'at once') => new Promise<void>((done) => { const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_waiting', arguments: { scheduled: true } } }), q = http.request(`${p.origin}/mcp`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-06-18' } }, (r) => { assert.equal(r.statusCode, 200); r.destroy(); done() }); q.on('error', () => done()); q.end(body, () => { if (when === 'at once') setTimeout(() => { q.destroy(); done() }, 3) }) })
  return { look, lose }
}
const refs = (r: Obj): string[] => r['items'].map((x: Obj) => x['ref'])
const decide = async (): Promise<string> => { const id = `sub_looks_${++n}`; await p.sql(`INSERT INTO submissions(org_id,submission_id,submitter_id,reviewer_id,purpose,asset_id,kind,content,audience,license_id,digest,confirmation_id) VALUES ($1,$2,'user_keeper','user_mara','share',$2,'skill',$3,'org','team-internal','d',$2)`, [org, id, { title: `虚构的待定事项 ${n}`, kind: 'skill', payload: {} }]); return id }
/** As if so many minutes had gone by since what was told. */
const later = (minutes: number) => p.sql(`UPDATE reminders SET seen=ARRAY(SELECT CASE WHEN x LIKE 'batch|%' THEN regexp_replace(x,'^(batch\\|\\w+\\|)\\d+','\\1'||(substring(x FROM '^batch\\|\\w+\\|(\\d+)')::bigint-$1::bigint)) WHEN x LIKE 'who|%' THEN (SELECT 'who|'||split_part(x,'|',2)||string_agg('|'||split_part(y,'@',1)||'@'||(split_part(y,'@',2)::bigint-$1::bigint),'') FROM unnest((string_to_array(x,'|'))[3:]) y) WHEN x ~ '@\\d+r?$' THEN regexp_replace(x,'@\\d+(r?)$','@')||((substring(x FROM '@(\\d+)r?$'))::bigint-$1::bigint)||coalesce(substring(x FROM '(r)$'),'') ELSE x END FROM unnest(seen) x) WHERE user_id='user_mara'`, [minutes * 60_000])
const told = async (id: string) => (await p.sql(`SELECT 1 FROM reminders WHERE user_id='user_mara' AND EXISTS (SELECT 1 FROM unnest(seen) x WHERE x LIKE 'proposal:'||$1||'#%')`, [id])).length > 0
const until = async (yes: () => Promise<boolean>) => { for (let i = 0; i < 100; i++) { if (await yes()) return true; await new Promise((r) => setTimeout(r, 30)) } return false }

before(async () => { p = await place(home, { seed: async (sql) => { await fill(sql, devMethods([])); await person(sql, 'mara', 'A', ['member', 'maintainer']) } }) })
after(async () => { await p?.close(); rmSync(home, { recursive: true, force: true }) })

test('the answer never arrives: the same agent gets it once more within ten minutes, the person finds it by asking at any time', async () => {
  const claude = await agent('Claude Code'); await claude.look(); const id = await decide(); await claude.lose('answered'); assert.ok(await until(() => told(id)))
  const next = await claude.look(); assert.equal(next['quiet'], true); assert.equal(next['just_told'].count, 1); assert.deepEqual(refs(await claude.look({ scheduled: true, cursor: next['just_told'].cursor })), [id]); assert.ok(refs(await claude.look({ view: 'decisions' })).includes(id))
})
test('more than ten minutes later and with another client: asking shows it at once, and the recurring look tells it again by itself', async () => {
  const claude = await agent('Claude Code'), id = await decide(); await claude.lose('answered'); assert.ok(await until(() => told(id))); await later(11)
  const codex = await agent('codex-mcp-client'), quiet = await codex.look(); assert.ok(!refs(quiet).includes(id)); assert.equal(quiet['just_told'], undefined); assert.ok(refs(await codex.look({ view: 'decisions' })).includes(id))
  await later(3 * 24 * 60); const again = await codex.look(), it = again['items'].find((x: Obj) => x['ref'] === id); assert.equal(again['quiet'], false); assert.equal(it?.['still_open'], true); assert.equal((await claude.look())['quiet'], true, 'told once, whichever agent looks')
  await p.sql(`UPDATE submissions SET status='withdrawn', content=NULL WHERE org_id=$1`, [org]); await later(30 * 24 * 60); assert.deepEqual(refs(await codex.look({ view: 'decisions' })), []); assert.ok(!refs(await codex.look()).includes(id))
})
test('two answers in a row never arrive, and the service falls over after them: both can be fetched, each by its name', async () => {
  const claude = await agent('Claude Code'); await claude.look(); const lost: string[] = []; for (let i = 0; i < 2; i++) { const id = await decide(); lost.push(id); await claude.lose('answered'); assert.ok(await until(() => told(id))) }
  await p.crash(); const next = await claude.look(), { cursor, earlier } = next['just_told']; assert.equal(next['quiet'], true); assert.deepEqual([refs(await claude.look({ scheduled: true, cursor: earlier.at(-1).cursor })), refs(await claude.look({ scheduled: true, cursor }))], [[lost[0]], [lost[1]]])
})
test('told by one agent, whose answer got lost, and nobody was there: the other agent says it the next morning', async () => {
  const claude = await agent('Claude Code'), codex = await agent('codex-mcp-client'); await claude.look(); const id = await decide(); await claude.lose('answered'); assert.ok(await until(() => told(id))); await later(11); assert.ok(!refs(await codex.look()).includes(id)); await later(23 * 60)
  const it = (await codex.look())['items'].find((x: Obj) => x['ref'] === id); assert.equal(it?.['still_open'], true); assert.ok(!refs(await codex.look()).includes(id)); await later(13 * 60); assert.ok(!refs(await claude.look()).includes(id), 'and the first one does not answer it')
})
test('broken off at any moment, by the client or by a service that falls over: what is open is told now, can be fetched again, or comes back', async () => {
  const claude = await agent('Claude Code'); await claude.look()
  for (const how of ['client', 'service'] as const) for (let i = 0; i < 3; i++) {
    const id = await decide(), going = claude.lose(how === 'client' ? 'at once' : 'answered'); if (how === 'service') { await new Promise((r) => setTimeout(r, i * 6)); await p.crash() } await going; await new Promise((r) => setTimeout(r, 400))      // what the service had begun is over, as it is by the time anybody looks again
    const now = await claude.look(), cursor = now['just_told']?.cursor, found = [...refs(now), ...(cursor ? refs(await claude.look({ scheduled: true, cursor })) : [])]; assert.ok(found.includes(id), `${how} ${i}`)
    await later(3 * 24 * 60); assert.ok(refs(await claude.look()).includes(id), `${how} ${i}, three days later`)
  }
})
