/**
 * R1 to R8: what somebody gets who asks right after a restore, while it is being checked, and after it was opened. The real service as a process of its own, over HTTP:
 * the web, the tools of agents (MCP) and downloads. Twice: from a backup file, and from a copy that brings everything along, as the recovery of a host does.
 */
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pg from 'pg'
import { session, visitors, type Tokens } from '#service/testing.ts'
import { admitFirst } from '../../scripts/admission.ts'
import { afterRestore, owners } from '../../scripts/after-restore.ts'
import { dump, restore } from '../../scripts/backup.ts'
import { freePort, runService, settings } from '../../scripts/local-service.ts'
import { fill, likeProduction, PERSON, type Shape } from '../../scripts/synthetic.ts'
import { adminUrl } from '../harness.ts'

const folder = mkdtempSync(join(tmpdir(), 'a2a-matrix-')); chmodSync(folder, 0o700)
const who = (n: number, org = 'org') => PERSON(org, n), id = (n: number, org = 'org') => `user_${who(n, org)}`, WORDS = '这句话后来撤回了'
const [OWNER, REMOVED, LOWERED, AGAIN, , STAYS] = [1, 2, 3, 4, 5, 6].map((n) => who(n)) as [string, string, string, string, string, string]

for (const way of ['a backup file', 'a recovery that brings everything along'] as const) test(`restored from ${way}`, async (t) => {
  const c = new pg.Client({ connectionString: adminUrl }); await c.connect(); const p: Shape = await likeProduction(c, adminUrl); let stop: (() => Promise<void>) | undefined
  const sql = async (db: string, text: string, values: unknown[] = []): Promise<any[]> => { const x = new pg.Client({ connectionString: p.at(db) }); await x.connect(); try { await x.query('SET session_replication_role=replica'); return (await x.query(text, values)).rows } finally { await x.end() } }
  const to = (url: string, db: string) => { const u = new URL(url); u.pathname = `/${db}`; return u.href }, copy = to(p.source, p.to), login = to(p.login, p.to), file = join(folder, `${p.to}.dump`)
  const origin = `http://127.0.0.1:${await freePort()}`, env = { ...settings(origin, folder), CHECK_DATABASE: '1' }; let v = visitors(origin)
  const start = async (url: string) => { stop = await runService({ ...env, DATABASE_URL: url }, folder); v = visitors(origin) }, end = async () => { await stop?.(); stop = undefined }
  const refused = () => assert.rejects(start(login), /has not been cleared for use/)
  const enter = (user: string, org = 'org'): Promise<Tokens | null> => v.authorize({ user, clientName: 'Codex', singleOrg: org }).catch(() => null)
  /** Who may press on the pages of the person themselves: their client works through a session they opened. */
  type Desk = Tokens & { handle: string }
  const desk = async (user: string, org = 'org'): Promise<Desk> => { const x = await v.authorize({ user, clientName: 'Codex', scope: 'a2a a2a:session' }); return { ...x, handle: await session(v, user, x.accessToken, org) } }
  const mcp = async (token: string, name: string, args: object): Promise<string> => { const r = await fetch(`${origin}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) }); return `${r.status} ${await r.text()}` }
  /** Whether this client may read that version: the interface and the tools for agents have to say the same. */
  const reads = async (x: Tokens | null, ref: string): Promise<boolean> => { if (!x) return false; const a = (await v.http(x.accessToken, 'get_version', { input: { ref } })).status === 200, m = await mcp(x.accessToken, 'get_version', { ref }), b = m.startsWith('200') && m.includes('digest') && !m.includes('"isError":true'); assert.equal(a, b, m.slice(0, 300)); return a }
  const must = async (x: Desk, name: string, input: object = {}) => { const r = await v.http(x.accessToken, name, { input }, { 'a2a-context': x.handle }); assert.equal(r.status, 200, `${name}: ${JSON.stringify(r.body)}`); return r.body['data'] }
  const agreed = async (user: string, x: Desk, name: string, input: object = {}) => { const d = await must(x, name, input); assert(d.confirm_url, JSON.stringify(d)); await v.approvePage(user, d.confirm_url); const r = await v.http(x.accessToken, name, { intent_id: d.intent_id }, { 'a2a-context': x.handle }); assert.equal(r.status, 200, `${name}: ${JSON.stringify(r.body)}`); return r.body['data'] }
  const offered = async (user: string, e: string) => { const b = v.browser(user), page = await b.signedIn(await b.open(`${origin}/exports/${e}`), user); return page.status === 200 && /name="ticket"/.test(page.text) }
  const check = async (...answers: string[]) => { const said: string[] = [], done = await afterRestore(copy, (l) => said.push(l), async (q) => { said.push(q); return answers.shift() ?? null }, p.source); return { done, said: said.join('\n') } }
  const closed = way === 'a backup file' ? [] : ['close']
  try {
    assert.equal(await admitFirst(p.source), 'new')
    { const x = new pg.Client({ connectionString: p.at(p.from) }); await x.connect(); for (const org of ['org', 'other', 'solo']) await fill(x, { org, people: 6, capabilities: 2, assets: 30, revisions: 2 }); await x.end() }
    await sql(p.from, `UPDATE memberships SET permissions='{member,maintainer}' WHERE 'owner'=ANY(permissions)`); await sql(p.from, `UPDATE memberships SET permissions='{member,maintainer,owner}' WHERE user_id=ANY($1)`, [[id(1), id(2), id(3), id(1, 'other'), id(1, 'solo')]]); await sql(p.from, `UPDATE memberships SET permissions='{member,maintainer}' WHERE user_id=$1`, [id(4)])
    await sql(p.from, `INSERT INTO memberships(org_id,user_id,alias,permissions) VALUES ('other',$1,'both','{member}')`, [id(2)])                                    // R3: the same person in another organization
    await sql(p.from, `INSERT INTO licenses(org_id,license_id,label,purposes,can_read,can_modify,can_download,can_export,valid_from,status,created_by) SELECT org_id,'own','own',purposes,true,true,true,true,valid_from,'active',created_by FROM licenses WHERE org_id='org' AND status='active' LIMIT 1`)
    await sql(p.from, `UPDATE asset_versions SET license_id='own', rights='own' WHERE org_id='org' AND asset_id='a3'`)
    await start(p.login)
    const owner = (await enter(OWNER))!, stays = (await enter(STAYS))!, removed = (await enter(REMOVED))!, again = (await enter(AGAIN))!; let boss = await desk(OWNER), asker = await desk(STAYS); assert.ok(await reads(removed, 'a1@1')); assert.ok(await reads(stays, 'a3@1')); assert.ok(await reads(stays, 'a5@1'))
    const { question_id } = await agreed(STAYS, asker, 'leave_question', { text: WORDS, task_kind: 'drill' }), { export_id } = await agreed(OWNER, boss, 'request_export', { scope: 'all' })
    for (let i = 0, s = ''; s !== 'ready'; i++) { assert(i < 120 && !['failed', 'blocked'].includes(s), s); await new Promise((r) => setTimeout(r, 250)); s = (await must(boss, 'export_status', { export_id })).status }
    assert.ok(await offered(OWNER, export_id))

    if (way === 'a backup file') await dump(p.source, file)
    else { await end(); await c.query(`DROP DATABASE ${p.to}`); await c.query(`CREATE DATABASE ${p.to} TEMPLATE ${p.from} OWNER ${p.owner}`); await start(p.login) }
    // After the copy, by the ways people have.
    boss = await desk(OWNER); asker = await desk(STAYS)
    await agreed(OWNER, boss, 'remove_member', { user_id: id(2) }); await agreed(OWNER, boss, 'set_member_permissions', { user_id: id(3), permissions: ['member'] }); await agreed(OWNER, boss, 'remove_member', { user_id: id(4) })
    await must(boss, 'manage_license', { action: 'revoke', license_id: 'own' }); await must(asker, 'withdraw_question', { question_id }); await end()
    await sql(p.from, `UPDATE memberships SET status='active', permissions='{member}', joined_at=now(), ended_at=NULL, epoch=epoch+1 WHERE org_id='org' AND user_id=$1`, [id(4)])      // R3: invited again, with less
    await sql(p.from, `UPDATE asset_versions SET status='suspended' WHERE org_id='org' AND asset_id='a5'`)
    await sql(p.from, `UPDATE memberships SET status='removed', ended_at=now(), epoch=epoch+1 WHERE user_id=$1`, [id(1, 'solo')]); await sql(p.from, `INSERT INTO users(id,issuer,subject,alias) VALUES ('late','x','late','Late')`); await sql(p.from, `INSERT INTO memberships(org_id,user_id,alias,permissions) VALUES ('solo','late','Late','{member,maintainer,owner}')`)
    if (way === 'a backup file') await restore(copy, file)
    await sql(p.to, `GRANT CONNECT ON DATABASE ${p.to} TO PUBLIC`)

    await t.test('first moment, nothing was checked: the service does not start, so no page, tool, download or background work answers anybody (R1 to R8)', async () => { await refused(); await assert.rejects(fetch(`${origin}/readyz`)) })
    await t.test('while it is checked: refused after a check that was broken off, answered with no, or repeated (R4, R6)', async () => {
      assert.equal((await check(...closed)).done, false); await refused(); assert.equal((await check('no', 'ok')).done, false); await refused()
      const half = await check('again', 'ok'); assert.equal(half.done, false); await refused(); assert.match(half.said, /接手的人不在这个库里/)                             // R5: the last owner cannot vouch for themselves
      const epochs = await sql(p.to, 'SELECT org_id, user_id, epoch FROM memberships ORDER BY 1, 2'); await check('ok'); assert.deepEqual(await sql(p.to, 'SELECT org_id, user_id, epoch FROM memberships ORDER BY 1, 2'), epochs, 'nothing is done twice')
    })
    await t.test('no evidence, or one that contradicts: shut, with the reason (R4)', async () => {
      const { done, said } = await (async () => { const lines: string[] = [], ok = await afterRestore(copy, (l) => lines.push(l), async () => 'ok', copy); return { done: ok, said: lines.join('\n') } })(); assert.equal(done, false); assert.match(said, /不能用旧库核对/); await refused()
    })
    await t.test('cleared, and before any organization was opened: only owners by the evidence of the old database (R1, R2, R3, R5, R7)', async () => {
      const n = String((await owners(copy)).findIndex((o) => o.org_id === 'solo') + 1), { done, said } = await check(n, `${who(4, 'solo')}@demo.invalid`, 'remove', 'ok'); assert.equal(done, true, said); assert.doesNotMatch(said, new RegExp(WORDS)); await start(login)
      for (const x of [owner, stays, removed, again]) assert.equal(await reads(x, 'a1@1'), false, 'a token from before')
      assert.equal(await reads(await enter(OWNER), 'a1@1'), true); for (const x of [REMOVED, LOWERED, AGAIN, STAYS]) assert.equal(await reads(await enter(x), 'a1@1'), false, x)
      assert.equal(await enter(who(1, 'solo'), 'solo'), null); assert.equal(await reads(await enter(who(4, 'solo'), 'solo'), 'a1@1'), true); assert.equal(await offered(OWNER, export_id), false)
      assert.equal(JSON.stringify(await sql(p.to, 'SELECT * FROM question_events')).includes(WORDS), false, 'gone before anybody could enter')
    })
    await t.test('opened: whoever was removed stays out, whoever was lowered works as a member, and those who stayed can work (R1, R2, R3, R7, R8)', async () => {
      for (const [boss2, org] of [[OWNER, 'org'], [who(1, 'other'), 'other']] as const) { const x = await desk(boss2, org); for (const pause of ['access_paused', 'writes_paused', 'exports_paused', 'connectors_paused']) await agreed(boss2, x, 'set_org_controls', { [pause]: false }) }
      assert.equal(await enter(REMOVED), null); assert.equal(await reads(await enter(REMOVED, 'other'), 'a1@1'), true, 'the other organization has its own evidence')
      const lowered = await desk(LOWERED); assert.equal(await reads(await enter(LOWERED), 'a1@1'), true); assert.notEqual((await v.http(lowered.accessToken, 'set_org_controls', { input: { access_paused: true } }, { 'a2a-context': lowered.handle })).status, 200)
      const back = await desk(AGAIN); assert.equal(await reads(await enter(AGAIN), 'a1@1'), true); assert.notEqual((await v.http(back.accessToken, 'list_questions', { input: {} }, { 'a2a-context': back.handle })).status, 200, 'what a maintainer may do belonged to the time before')
      const works = (await enter(STAYS))!; assert.equal(await reads(works, 'a1@1'), true); assert.equal(await reads(works, 'a3@1'), false, 'the license was revoked'); const a5 = await v.http(works.accessToken, 'get_version', { input: { ref: 'a5@1' } }); assert.ok(a5.status !== 200 || a5.body['data'].usable === false, JSON.stringify(a5.body).slice(0, 300))
      assert.equal(await offered(OWNER, export_id), false); await agreed(STAYS, await desk(STAYS), 'leave_question', { text: '开放以后可以照常提问', task_kind: 'drill' })
    })
    await t.test('a later copy inherits none of it (R6)', async () => { await end(); const next = join(folder, `${p.to}-next.dump`); await dump(copy, next); await c.query(`DROP DATABASE ${p.to} WITH (FORCE)`); await c.query(`CREATE DATABASE ${p.to} OWNER ${p.owner}`); await restore(copy, next); await sql(p.to, `GRANT CONNECT ON DATABASE ${p.to} TO PUBLIC`); await refused() })
  } finally { await end(); await p.drop(); await c.end() }
})
after(() => rmSync(folder, { recursive: true, force: true })); before(() => {})
