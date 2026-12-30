/** A restored database before any service uses it, as the operator deals with it: on tables owned by a login that is no superuser. */
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pg from 'pg'
import { afterRestore, masked, owners } from '../../scripts/after-restore.ts'
import { dump, paused, restore, withClient } from '../../scripts/backup.ts'
import { fill, likeProduction, type Shape } from '../../scripts/synthetic.ts'
import { adminUrl } from '../harness.ts'

const c = new pg.Client({ connectionString: adminUrl }), home = mkdtempSync(join(tmpdir(), 'a2a-after-')); let p: Shape
const sql = (text: string, values: unknown[] = []): Promise<any[]> => withClient(p.at(p.from), async (x) => (await x.query(text, values)).rows)
const permissions = async (org: string) => Object.fromEntries((await sql(`SELECT user_id, status, permissions FROM memberships WHERE org_id=$1`, [org])).map((m) => [m.user_id.replace(`user_${org}-`, ''), m.status === 'active' ? m.permissions.join() : m.status]))
/** All but what the check itself writes down. */
const everything = async () => { const out: Record<string, unknown> = {}; for (const { n } of await sql(`SELECT relname AS n FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind='r' AND relname<>'database_admissions'`)) out[n] = (await sql(`SELECT count(*)::int AS n, sum(hashtextextended(x::text,0)::numeric)::text AS h FROM "${n}" x WHERE coalesce(to_jsonb(x)->>'action','') NOT LIKE 'restore.%'`))[0]; return out }
/** The conversation of the command, with these answers. */
const talk = async (...answers: string[]) => { const said: string[] = [], done = await afterRestore(p.source, (l) => said.push(l), async (q) => { said.push(q); return answers.shift() ?? null }); assert.deepEqual(answers, [], 'every answer was asked for'); return { done, said: said.join('\n') } }
const number = async (org: string, user: string) => String((await owners(p.source)).findIndex((o) => o.org_id === org && o.user_id === `user_${org}-${user}`) + 1)
const operator = (...answers: string[]) => new Promise<{ code: number | null; said: string }>((done) => {
  const s = spawn('bash', ['scripts/operator.sh', 'after-restore'], { cwd: new URL('../..', import.meta.url).pathname, env: { PATH: `${home}:${process.env['PATH']}`, HOME: home, LANG: 'C.UTF-8' } }); let said = ''
  for (const o of [s.stdout, s.stderr]) o.on('data', (d) => { said += d })
  s.on('close', (code) => done({ code, said })); s.stdin.end(`${p.source}?sslmode=disable\n\nnone\n\n${answers.map((a) => `${a}\n`).join('')}`)
})

before(async () => {
  await c.connect(); p = await likeProduction(c, adminUrl)
  await withClient(p.at(p.from), async (x) => { for (const org of ['one', 'two']) await fill(x, { org, people: 6, capabilities: 2, assets: 30, revisions: 2 }) })
  await sql(`UPDATE memberships SET permissions='{member,maintainer}' WHERE 'owner'=ANY(permissions) AND user_id NOT IN ('user_one-p1','user_two-p1')`)
  await sql(`UPDATE memberships SET permissions='{member,maintainer,owner}' WHERE user_id IN ('user_one-p1','user_one-p2','user_two-p1')`)
  await sql(`INSERT INTO connections(id,user_id,client_id,client_kind,mode,bound_org,bound_membership_epoch,grant_id) VALUES ('conn_old','user_one-p2','cl','codex','single_org','one',1,'g')`)
  await sql(`INSERT INTO oauth_store(model,id,payload,grant_id) VALUES ('RefreshToken','old','{}','g')`)
  for (const [name, does] of [['npm', 'exit 0'], ['curl', 'echo 192.0.2.7']] as const) { writeFileSync(join(home, name), `#!/bin/sh\n${does}\n`); chmodSync(join(home, name), 0o755) }
})
after(async () => { await p?.drop(); await c.end(); rmSync(home, { recursive: true }) })

test('a database that a service is connected to is the one in use: refused before anything is asked, and nothing changes', async () => {
  const all = await everything(), service = new pg.Client({ connectionString: p.login }); await service.connect()
  try { const { done, said } = await talk(); assert.equal(done, false); assert.match(said, /^✗ 有服务正连着这个数据库/); const o = await operator('close', '1', 'remove', 'ok'); assert.equal(o.code, 1); assert.match(o.said, /有服务正连着/) } finally { await service.end() }
  assert.deepEqual(await everything(), all)
})
test('what the host recovered still lets everybody in: it is closed only after a clear yes', async () => {
  const all = await everything(); await assert.rejects(paused(p.source), /connections still work/)
  for (const no of [[], [''], ['ok']]) { const { done, said } = await talk(...no); assert.equal(done, false); assert.match(said, /什么都没有改动/) } assert.deepEqual(await everything(), all)
  const { done, said } = await talk('close'); assert.equal(done, false, 'nobody has confirmed the owners'); assert.match(said, /逐项核对过：2 个组织[^]*现在能进入的只有下面 3 位所有者[^]*还没有核对完/); assert.equal(await paused(p.source), 2)
  assert.deepEqual(await sql(`SELECT status FROM connections WHERE id='conn_old'`), [{ status: 'revoked' }]); assert.deepEqual(await sql('SELECT 1 FROM oauth_store UNION ALL SELECT 1 FROM web_sessions'), [])
  assert.deepEqual(await sql(`SELECT count(*)::int AS n FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind='r' AND relrowsecurity AND NOT relforcerowsecurity`), [{ n: 0 }], 'the owner of the tables is bound by the rules again')
})
test('nothing but the number of an owner and the word remove changes anything; addresses are never shown in full', async () => {
  const all = await everything(), n = await number('one', 'p2'), { done, said } = await talk('9', 'x', '', '0', n, 'no', n, '', 'ok', 'confirmed', 'confirmed')
  assert.equal(done, true); assert.deepEqual(await everything(), all); assert.match(said, /最后一条操作记录：/); assert.match(said, /· o\*\*\*@demo\.invalid · \d{4}-/); assert.doesNotMatch(said, /one-p\d@/); assert.equal(masked(null), '没有邮箱')
})
test('an owner who was removed after the copy is removed again, from that organization alone, and the ledger says who did it', async () => {
  const two = await permissions('two'), { done, said } = await talk(await number('one', 'p2'), 'remove', 'ok', 'confirmed'); assert.equal(done, true); assert.match(said, /“演练组织 two”（two）已经确认过/); assert.match(said, /✓ 已移除[^]*现在能进入的只有下面 2 位所有者/)
  const one = await permissions('one'); assert.equal(one['p2'], 'removed'); assert.equal(one['p1'], 'member,maintainer,owner'); assert.deepEqual(await permissions('two'), two)
  assert.deepEqual(await sql(`SELECT actor, detail FROM audit_log WHERE org_id='one' AND action='member.removed' AND object_ref='user:user_one-p2'`), [{ actor: 'operator', detail: { after_restore: true } }])
})
test('the only owner goes when a member takes over, and not otherwise', async () => {
  const all = await everything(), n = await number('two', 'p1')
  assert.match((await talk(n, '', n, 'one-p1@demo.invalid', n, 'two-p1@demo.invalid', n, 'two-p3@demo.invalid', 'no', 'ok')).said, /唯一的所有者[^]*没有移除[^]*没有其他成员用这个邮箱[^]*没有其他成员用这个邮箱[^]*交给接手的人[^]*没有移除/); assert.deepEqual(await everything(), all)
  const o = await operator(n, 'TWO-P3@demo.invalid', 'remove', 'ok', 'confirmed'); assert.equal(o.code, 0, o.said); assert.match(o.said, /这次是恢复出来的新库[^]*✓ 旧的连接和邀请都已失效[^]*✓ 已移除[^]*✓ 核对完了[^]*把刚才加入的 IP/); assert.doesNotMatch(o.said, /@demo\.invalid[^]*p3@|postgres(ql)?:\/\/\w/)
  const now = await permissions('two'); assert.equal(now['p1'], 'removed'); assert.match(now['p3']!, /member.*owner/); assert.equal(await paused(p.source), 2, 'still closed to everybody else')
})
test('the same command goes on with a database restored from a file, without closing it twice', async () => {
  const file = join(home, 'copy.dump'), target = new URL(p.source); target.pathname = `/${p.to}`; await dump(p.source, file); assert.equal(await restore(target.href, file), 2)
  const said: string[] = [], answers = ['ok', 'confirmed', 'confirmed']; assert.equal(await afterRestore(target.href, (l) => said.push(l), async (q) => { said.push(q); return answers.shift() ?? null }), true); assert.doesNotMatch(said.join('\n'), /close/)
})
