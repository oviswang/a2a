/** Deleting an organization and an account as the operator does it: on tables owned by a login that is no superuser, beside other organizations that must not notice. */
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pg from 'pg'
import { Db } from '#core/db.ts'
import { withClient } from '../../scripts/backup.ts'
import { control } from '../../scripts/service-control.ts'
import { eraseAccount, eraseOrg, Refused, showAccount, showOrg } from '../../scripts/erase.ts'
import { seedDemo } from '../../scripts/seed.ts'
import { fill, likeProduction, type Shape } from '../../scripts/synthetic.ts'
import { adminUrl, type Session, World } from '../harness.ts'
import { accept, share, submit } from './assets-fixtures.ts'

const c = new pg.Client({ connectionString: adminUrl }); let p: Shape, w: World
const home = mkdtempSync(join(tmpdir(), 'a2a-erase-'))
before(async () => {
  await c.connect(); p = await likeProduction(c, adminUrl)
  const db = new Db(p.login, 8); await seedDemo(db); w = new World(p.at(p.from), db); w.clock = new Date(); w.env.orgLearning = 'on'; w.env.keepDocuments = true          // leaving a question belongs to it
  await withClient(p.at(p.from), async (x) => { for (const org of ['large', 'other']) await fill(x, { org, people: 6, capabilities: 4, assets: 60, revisions: 2, receipts: 20 }) })
  await w.sql(`INSERT INTO attention_told(org_id,user_id,told_at) VALUES ('large','user_large-p1',now()), ('large','user_large-p2',now()), ('other','user_other-p1',now())`)
  await w.sql(`INSERT INTO connections(id,user_id,client_id,client_kind,mode,bound_org,bound_membership_epoch,grant_id) VALUES ('conn_tied','user_large-p3','cl','codex','single_org','large',1,'grant_tied'), ('conn_free','user_large-p1','cl','codex','session',NULL,NULL,NULL)`)
  await w.sql(`INSERT INTO contexts(id,token_hash,connection_id,user_id,org_id,connection_epoch,membership_epoch,channel,expires_at) VALUES ('ctx','h','conn_free','user_large-p1','large',1,1,'adapter',now()+interval '1 day')`)
  await w.sql(`INSERT INTO context_intents(id,user_id,connection_id,org_id,challenge,status,expires_at) VALUES ('ci','user_large-p1','conn_free','large','c','pending',now()+interval '1 day')`)
  await w.sql(`INSERT INTO confirmations(id,org_id,user_id,connection_id,connection_epoch,membership_epoch,action,payload,digest,expires_at) VALUES ('in','large','user_large-p1','conn_free',1,1,'commit_share','{}','d',now()+interval '10 minutes'), ('out',NULL,'user_large-p2','conn_free',1,1,'leave_org','{"org_id":"large"}','d',now()+interval '10 minutes')`.replace(`'user_large-p2','conn_free'`, `'user_large-p1','conn_free'`))
  await w.sql(`INSERT INTO oauth_store(model,id,payload,grant_id) VALUES ('RefreshToken','tied','{"for":"large"}','grant_tied')`)
  await w.sql(`INSERT INTO idempotency(actor,org_id,client,operation,key,digest,response) VALUES ('user_large-p1','large','c','report_use','k','d','{}'), ('user_large-p1','','c','create_org','k','d','{"org_id":"large"}')`)
  await w.sql(`INSERT INTO outbox(org_id,topic,event_key) VALUES ('large','impact.rebuild','x')`)
  for (const [name, does] of [['npm', 'exit 0'], ['curl', 'echo 192.0.2.7']] as const) { writeFileSync(join(home, name), `#!/bin/sh\n${does}\n`); chmodSync(join(home, name), 0o755) }
})
after(async () => { await w?.close(); await p?.drop(); await c.end(); rmSync(home, { recursive: true }) })

const close = (org: string, days: number) => w.sql(`INSERT INTO org_closures(org_id,closure_id,status,keep_until,backups,requested_by,requested_at) SELECT $1,'closure_'||$1,'requested',now()+make_interval(days => $2),'expire_normally',created_by,now() FROM orgs WHERE id=$1`, [org, days])
/** Every row of every table as text, without what belongs to one organization. */
const others = async (without: string) => {
  const out: Record<string, unknown> = {}
  for (const { n } of await w.sql(`SELECT relname AS n FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind='r' ORDER BY 1`)) out[n] = (await w.sql(`SELECT count(*)::int AS n, sum(hashtextextended(x::text,0)::numeric)::text AS h FROM "${n}" x WHERE strpos(x::text,$1)=0`, [without]))[0]
  return out
}
const holding = async (needle: string): Promise<string[]> => {
  const out: string[] = []
  for (const { n } of await w.sql(`SELECT relname AS n FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind='r' ORDER BY 1`)) if ((await w.sql(`SELECT 1 FROM "${n}" x WHERE strpos(lower(x::text),lower($1))>0 LIMIT 1`, [needle])).length) out.push(n)
  return out
}
/** A table that colleagues keep, with words in it that stand nowhere else. */
const keep = async (s: Session, title: string, word: string): Promise<string> => (await s.confirmed('keep_document', { title, about: '报价时查单价', task_kinds: ['price_quote'], text: `品名,单价\n${word},10\n漆盒,30\n`, rows: 2, person_said_yes: true })).ref
const change = (s: Session, ref: string, old: string, now: string) => s.confirmed('keep_document', { ref, edits: [{ old, new: now }], person_said_yes: true })
/** What somebody told the A2A.FUN team, and what the team answered. */
const told = async (id: string, user: string, org: string, answer?: { what: string; task?: string; note?: string }) => {
  await w.sql(`INSERT INTO platform_reports(report_id,user_id,from_org,kind,text,expected,client_kind,created_at) VALUES ($1,$2,$3,'problem','WORDS TO THE TEAM','EXPECTED WORDS','codex',now())`, [id, user, org])
  if (answer) await w.sql('INSERT INTO platform_report_events(report_id,what,task,note,at) VALUES ($1,$2,$3,$4,now())', [id, answer.what, answer.task ?? null, answer.note ?? null])
}
/** The command as it is typed: the pasted address of the database, then the answers. */
const operator = (command: string, ...answers: string[]) => new Promise<{ code: number | null; said: string }>((done) => {
  const s = spawn('bash', ['scripts/operator.sh', command], { cwd: new URL('../..', import.meta.url).pathname, env: { PATH: `${home}:${process.env['PATH']}`, HOME: home, LANG: 'C.UTF-8' } }); let said = ''
  for (const o of [s.stdout, s.stderr]) o.on('data', (d) => { said += d })
  s.on('close', (code) => done({ code, said })); s.stdin.end(`${p.source}?sslmode=disable\n${answers.join('\n')}\n`)
})

test('an organization is deleted only after its owner closed it and the time is over', async () => {
  const all = await others('nothing like this')
  await assert.rejects(eraseOrg(p.source, 'nowhere'), Refused); await assert.rejects(eraseOrg(p.source, 'large'), /没有注销它/)
  await close('large', 3); await assert.rejects(eraseOrg(p.source, 'large'), /才满。什么都没有删除/)
  await w.sql(`UPDATE org_closures SET keep_until=now()-interval '1 hour' WHERE org_id='large'`)
  await w.sql(`INSERT INTO exports(org_id,export_id,requested_by,connection_id,scope,status,rights_epoch,membership_epoch,expires_at,object_key) VALUES ('large','exp','user_large-p1','conn_free','{}','expired',1,1,now(),'k')`)
  await assert.rejects(eraseOrg(p.source, 'large'), /还有 1 个导出文件/); await w.sql(`UPDATE exports SET object_key=NULL`)
  const now = await others('nothing like this'); for (const t of ['org_closures', 'exports']) { delete all[t]; delete now[t] } assert.deepEqual(now, all, 'every refusal left everything as it was')
})

test('it goes with everything in it, in one command; every other organization stays as it is, and people keep their accounts', async () => {
  const status = (await control(p.source, 'status')).join('\n'); assert.match(status, /等你删除的组织：\n- large · 期满于/)
  const shown = (await showOrg(p.source, 'large')).join('\n'); assert.match(shown, /- asset_versions：121 行/); assert.match(shown, /- attention_told：2 行/)
  const no = await operator('delete-org', 'large', 'no'); assert.equal(no.code, 1); assert.match(no.said, /什么都没有删除/); assert.equal((await w.sql(`SELECT 1 FROM orgs WHERE id='large'`)).length, 1)
  const before = await others('large'), yes = await operator('delete-org', 'large', 'delete')
  assert.equal(yes.code, 0, yes.said); assert.match(yes.said, /asset_versions：121 行[\s\S]*✓ 组织 large 已删除，一共 \d+ 行。0 行表示什么都没有删除[\s\S]*最多 30 天后到期/); assert.doesNotMatch(yes.said, /演练组织|字幕|@demo/)
  for (const { n } of await w.sql(`SELECT table_name AS n FROM information_schema.columns WHERE table_schema='public' AND column_name='org_id'`)) assert.equal((await w.sql(`SELECT count(*)::int AS n FROM "${n}" WHERE org_id='large'`))[0].n, 0, n)
  assert.deepEqual(await w.sql(`SELECT id FROM orgs WHERE id='large'`), []); assert.deepEqual(await others('large'), before)
  assert.equal((await w.sql(`SELECT count(*)::int AS n FROM users WHERE id LIKE 'user_large-%'`))[0].n, 8)
  assert.deepEqual(await w.sql(`SELECT status, bound_org, bound_membership_epoch AS e FROM connections WHERE id='conn_tied'`), [{ status: 'revoked', bound_org: null, e: null }]); assert.deepEqual(await holding('grant_tied'), ['connections'])
  assert.deepEqual((await holding('large')).filter((t) => !['users', 'connections'].includes(t)), [], 'nothing else names it')
  assert.match((await operator('delete-org', 'large', 'delete')).said, /没有编号为 large 的组织。什么都没有删除/)
})

test('an account: the person leaves everywhere by the same rules, and nothing says any more who it was', async () => {
  await w.join('lin', 'guild').catch(() => {}); const mei = await w.session('mei', 'claude_code', 'studio')
  await w.sql(`UPDATE users SET alias='LIN-WITH-A-NAME', verified_email='lin.private@demo.invalid' WHERE id='user_lin'`); await w.sql(`UPDATE memberships SET alias='LIN-WITH-A-NAME' WHERE user_id='user_lin'`)
  const mine = await w.session('lin', 'claude_code', 'studio'), kept = await accept(mei, (await submit(mine, share('knowledge', { title: 'ACCEPTED METHOD' }))).submission_id); await submit(mine, share('failure', { title: 'STILL OPEN' }))
  await mine.confirmed('leave_question', { task_kind: 'cut_check', text: 'A QUESTION OF LIN' })
  const table = await keep(mine, 'PRICE LIST', 'KEPT CUP'); await change(mine, table, '漆盒,30', '漆盒,32'); await mine.call('keep_document', { title: 'NEVER CONFIRMED', about: 'x', task_kinds: ['price_quote'], text: '# A\n\nOPEN TEXT OF LIN\n', person_said_yes: true })
  await w.sql(`INSERT INTO web_sessions(token_hash,user_id,csrf,expires_at) VALUES ('lin','user_lin','c',now()+interval '1 day')`); await w.sql(`INSERT INTO oauth_store(model,id,payload) VALUES ('Session','s','{"accountId":"user_lin"}')`)
  await w.sql(`INSERT INTO invitations(org_id,invitation_id,org_name,inviter_alias,inviter_email,target_email,permissions,status,expires_at,created_by) VALUES ('other','to_lin','x','x','x@demo.invalid','lin.private@demo.invalid','{member}','pending',now()+interval '1 day','user_other-p1')`)
  await told('of_lin', 'user_lin', 'studio', { what: 'planned', task: '2026-W52-1' }); await told('of_lin_too', 'user_lin', 'guild', { what: 'declined', note: 'NOTE OF THE TEAM' }); await told('of_zhou', 'user_zhou', 'studio', { what: 'planned', task: '2026-W52-1' })
  await assert.rejects(showAccount(p.source, 'nobody@demo.invalid'), Refused)
  const alone = (await w.sql(`SELECT org_id FROM memberships m WHERE user_id='user_lin' AND status='active' AND 'owner'=ANY(permissions) AND NOT EXISTS (SELECT 1 FROM memberships o WHERE o.org_id=m.org_id AND o.user_id<>m.user_id AND o.status='active' AND 'owner'=ANY(o.permissions))`)).map((r) => r.org_id)
  if (alone.length) {
    await assert.rejects(eraseAccount(p.source, 'user_lin'), /最后一位所有者[\s\S]*什么都没有删除/); assert.equal((await w.sql(`SELECT count(*)::int AS n FROM memberships WHERE user_id='user_lin' AND status='active'`))[0].n > 1, true)
    for (const org of alone) await w.join('zhou', org, ['member', 'maintainer', 'owner'])
  }
  const others = await w.sql(`SELECT org_id, user_id, alias, status FROM memberships WHERE user_id<>'user_lin' ORDER BY 1,2`), versions = await w.sql('SELECT count(*)::int AS n FROM asset_versions')
  const { code, said } = await operator('delete-account', 'LIN.private@demo.invalid', 'delete'); assert.equal(code, 0, said); assert.match(said, /会先替他退出[\s\S]*✓ 账号 user_lin 已删除/); assert.doesNotMatch(said.replace(/输入要删除的账号的邮箱/, ''), /LIN-WITH-A-NAME|lin\.private|ACCEPTED/)
  // The work on what they wrote does not go on as if nothing had happened.
  assert.match(said, /给 A2A\.FUN 团队的反馈：2 行\n- 注意：任务 2026-W52-1 依据过他的反馈。停下这项工作，或者只按其他人的反馈继续。/); assert.doesNotMatch(said, /WORDS|NOTE OF/); assert.deepEqual(await holding('NOTE OF THE TEAM'), []); assert.deepEqual(await w.sql('SELECT report_id FROM platform_reports'), [{ report_id: 'of_zhou' }]); await w.sql('DELETE FROM platform_reports')
  assert.deepEqual(await holding('lin.private'), []); assert.deepEqual(await holding('LIN-WITH-A-NAME'), []); assert.deepEqual(await holding('STILL OPEN'), []); assert.deepEqual(await holding('A QUESTION OF LIN'), [])
  for (const t of ['connections', 'contexts', 'confirmations', 'web_sessions', 'lookup_agreements', 'context_intents']) assert.equal((await w.sql(`SELECT count(*)::int AS n FROM ${t} WHERE user_id='user_lin'`))[0].n, 0, t)
  assert.deepEqual(await w.sql(`SELECT id FROM oauth_store WHERE id='s'`), []); assert.deepEqual(await w.sql('SELECT count(*)::int AS n FROM asset_versions'), versions)
  assert.deepEqual(await w.sql(`SELECT org_id, user_id, alias, status FROM memberships WHERE user_id<>'user_lin' ORDER BY 1,2`), others)
  const still = await (await w.session('mei', 'claude_code', 'studio')).call('get_version', { ref: kept.ref }); assert.equal(still.title, 'ACCEPTED METHOD'); assert.match((await w.sql(`SELECT author_alias AS a FROM asset_versions WHERE org_id='studio' AND asset_id||'@'||revision=$1`, [kept.ref]))[0].a, /^deleted-[0-9a-f]{8}$/)
  // What colleagues work by stays as well, and no longer says whose work it was.
  const list = (await (await w.session('mei', 'claude_code', 'studio')).call('get_version', { ref: table })).document; assert.match(list.text, /KEPT CUP,10\n漆盒,32/); assert.match(list.last_change.by, /^deleted-/); assert.match(list.changed[0].by, /^deleted-/); assert.deepEqual(await holding('OPEN TEXT OF LIN'), [])
  await assert.rejects(w.sql(`UPDATE asset_versions SET title='x' WHERE org_id='studio'`), /immutable/, 'the rule for everybody else is back')
  await assert.rejects(eraseAccount(p.source, 'user_lin'), Refused)
})

test('an organization with everything that real work leaves behind goes the same way', async () => {
  const zhou = await w.session('zhou', 'claude_code', 'studio'), mei = await w.session('mei', 'claude_code', 'studio'), use = { explicit: true, ref: 'asset:skill@1', purpose: 'internal_production', task_alias: 'episode' }
  const { use_id } = await zhou.call('report_use', use); await zhou.call('report_use', { ...use, task_alias: 'again' }); await w.sql(`UPDATE uses SET repeat_of=$1 WHERE org_id='studio' AND use_id<>$1`, [use_id])
  // Tables with their changes, one that is erased already, one that is stopped, and one still waiting for a yes. Another organization keeps one of its own.
  const ref = await keep(zhou, '器物价目', 'ROW OF STUDIO'); await change(mei, ref, 'ROW OF STUDIO,10', 'ROW OF STUDIO,11'); await change(zhou, ref, '漆盒,30', ''); await mei.confirmed('erase_document', { ref: await keep(zhou, '旧价目', 'ERASED ROW') }); await zhou.call('suspend_version', { ref: await keep(zhou, '停用的价目', 'STOPPED ROW'), reason: 'other' })
  await zhou.call('keep_document', { title: '没有确认的', about: 'x', task_kinds: ['price_quote'], text: '# A\n\nOPEN TEXT OF ZHOU\n', person_said_yes: true }); await w.sql(`INSERT INTO asset_texts(org_id,asset_id,revision,body) SELECT org_id, asset_id, revision, 'ROW OF ANOTHER' FROM asset_versions WHERE org_id='other' LIMIT 1`); assert.ok((await holding('ROW OF STUDIO')).includes('asset_text_changes'))
  await submit(zhou, share('success')); await zhou.confirmed('leave_question', { task_kind: 'cut_check', text: '怎么检查？' }); await mei.confirmed('request_org_closure', { keep_days: 1 }); await w.sql(`UPDATE org_closures SET keep_until=now()-interval '1 minute' WHERE org_id='studio'`)
  const before = await others('studio'), said = (await eraseOrg(p.source, 'studio')).join('\n'); for (const t of ['uses：2', 'submissions：', 'questions：', 'audit_log：', 'capability_versions：2', 'asset_texts：4', 'asset_text_changes：7']) assert(said.includes(`- ${t}`), `${t} in ${said}`)
  const now = await others('studio'); for (const t of ['connections']) { delete before[t]; delete now[t] } assert.deepEqual(now, before); assert.deepEqual(await holding('(studio,'), [])
  for (const word of ['ROW OF STUDIO', 'STOPPED ROW', 'ERASED ROW', 'KEPT CUP', 'OPEN TEXT OF']) assert.deepEqual(await holding(word), [], word); assert.deepEqual(await holding('ROW OF ANOTHER'), ['asset_texts'])
})

test('what a member told the A2A.FUN team belongs to them: it stays when the organization goes, and no longer says from which it came', async () => {
  await withClient(p.at(p.from), (x) => fill(x, { org: 'small', people: 6, capabilities: 4, assets: 60, revisions: 2 })); await told('kept', 'user_small-p1', 'small'); await close('small', -1)
  const said = (await eraseOrg(p.source, 'small')).join('\n'); assert.doesNotMatch(said, /platform|WORDS/); assert.deepEqual(await w.sql('SELECT report_id, from_org, text FROM platform_reports'), [{ report_id: 'kept', from_org: null, text: 'WORDS TO THE TEAM' }]); await w.sql('DELETE FROM platform_reports')
})

test('after a recovery by the host one command empties what was told to the team, and says no word of it', async () => {
  await told('a', 'user_other-p1', 'other', { what: 'more_needed', note: 'NOTE OF THE TEAM' }); await told('b', 'user_other-p2', 'other')
  const { code, said } = await operator('forget-reports'); assert.equal(code, 0, said); assert.match(said, /已清空原文和答复里的话：2 份有原文/); assert.match(said, /把刚才加入的 IP 从数据库的网络访问设置里删掉/); assert.doesNotMatch(said, /WORDS|NOTE OF/)
  for (const x of ['WORDS TO THE TEAM', 'EXPECTED WORDS', 'NOTE OF THE TEAM']) assert.deepEqual(await holding(x), []); assert.deepEqual(await w.sql('SELECT report_id, needs, last FROM desk_reports ORDER BY 1'), [{ report_id: 'a', needs: null, last: 'more_needed' }, { report_id: 'b', needs: 'new', last: null }])
  assert.match((await operator('forget-reports')).said, /：0 份有原文[^]*已作废并清空：0 份/); await w.sql('DELETE FROM platform_reports')
})

test('two accounts with one address: the command asks which one', async () => {
  await w.sql(`INSERT INTO users(id,issuer,subject,alias,verified_email) VALUES ('user_a','x','a','a','same@demo.invalid'), ('user_b','x','b','b','same@demo.invalid')`)
  const r = await operator('delete-account', 'same@demo.invalid', 'delete'); assert.equal(r.code, 1); assert.match(r.said, /user_a[\s\S]*user_b/)
  assert.equal((await operator('delete-account', 'user_a', 'delete')).code, 0); assert.deepEqual(await w.sql(`SELECT id FROM users WHERE verified_email='same@demo.invalid'`), [{ id: 'user_b' }])
})
