import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { adminUrl, World } from '../harness.ts'
import { accept, complete } from './assets-fixtures.ts'
import { Db } from '#core/db.ts'
import { newId, sha256 } from '#core/util.ts'
import { zip } from '#domain/exports/build.ts'
import { drainOutbox } from '#domain/worker.ts'
import { verifyExport } from '../../tools/verify-export.mjs'
import { migrate } from '../../scripts/migrate.ts'
import { seedDemo } from '../../scripts/seed.ts'
import { likeProduction } from '../../scripts/synthetic.ts'
import { clean, copyOf, readState, rehearse, rollback } from '../../scripts/legacy-import.ts'

const at = (p: string) => fileURLToPath(new URL(`../../${p}`, import.meta.url))
const dir = mkdtempSync(join(tmpdir(), 'a2a-legacy-')); after(() => rmSync(dir, { recursive: true, force: true }))

/** A seeded database that nothing stays connected to, as a restored backup would be. */
async function backup(): Promise<string> {
  const name = `t_${newId('db').slice(3, 19)}`, u = new URL(adminUrl); u.pathname = '/' + name
  const admin = new pg.Client({ connectionString: adminUrl }); await admin.connect(); await admin.query(`CREATE DATABASE ${name}`); await admin.end()
  await migrate(u.toString(), 'up')
  const db = new Db(u.toString(), 1); await seedDemo(db); await db.close()
  after(async () => { await clean(u.toString()); const c = new pg.Client({ connectionString: adminUrl }); await c.connect(); await c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`); await c.end() })
  return u.toString()
}
const query = async (url: string, sql: string) => { const c = new pg.Client({ connectionString: url }); await c.connect(); try { return (await c.query(sql)).rows } finally { await c.end() } }

/** A format 2 package made from the reference one, with parts an old service might have produced. */
function legacyFiles(): Map<string, Buffer> {
  const f = new Map([...verifyExport(readFileSync(at('reference/fixtures/studio-export.zip')), 'studio').files].map(([k, v]) => [k, Buffer.from(v)] as const))
  const m = JSON.parse(f.get('manifest.json')!.toString()), put = (name: string, v: unknown) => f.set(name, Buffer.from(JSON.stringify(v) + '\n'))
  const base = JSON.parse(f.get('assets/skill/1.json')!.toString())
  const add = (over: Record<string, unknown>) => {
    const row = { ...base, revision: 1, title: '旧资料', ...over }, path = `assets/${row.asset_id}/${row.revision}.json`; put(path, row)
    m.versions.push({ ...Object.fromEntries(['asset_id', 'revision', 'org', 'author_alias', 'rights', 'export_allowed', 'kind'].map((k) => [k, row[k as keyof typeof row]])), path, digest: sha256(f.get(path)!) })
  }
  add({ asset_id: 'old-skill', author_alias: 'zhou', payload: { inputs: '旧输入', steps: '旧步骤', outputs: '旧输出' } })
  add({ asset_id: 'old-playbook', kind: 'playbook', payload: { body: '旧类型的内容' } })
  add({ asset_id: 'old-music', rights: 'licensed-elsewhere' })
  add({ asset_id: 'old-blank', payload: { inputs: '待补', steps: '待补', outputs: '待补' } })
  add({ asset_id: 'old-token', payload: { inputs: 'x', steps: 'password: hunter2hunter2', outputs: 'y' } })
  add({ asset_id: 'skill', revision: 3, title: '后来的旧版', payload: { inputs: 'a', steps: 'b', outputs: 'c' } })
  add({ asset_id: 'failure', revision: 2, kind: 'success', payload: { context: 'a', method_ref: 'skill@1', evidence: 'c' } })
  const changed = JSON.parse(f.get('assets/decision/1.json')!.toString()); changed.payload.choice = '改动过的旧记录'; put('assets/decision/1.json', changed)
  m.versions.find((v: any) => v.asset_id === 'decision').digest = sha256(f.get('assets/decision/1.json')!)
  Object.assign(m, { format: 2, version_count: m.versions.length }); delete m.evidence_status; delete m.batch_count
  f.delete('evidence.json'); f.delete('SHA256SUMS'); put('manifest.json', m)
  return f.set('SHA256SUMS', Buffer.from([...f].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, b]) => `${sha256(b)}  ${k}\n`).join('')))
}

test('[N02] migrating and rolling back a test copy leaves totals, digests, licenses and usable versions equal to the snapshot', async () => {
  const url = await backup()
  const applied = (await query(url, 'SELECT name FROM schema_migrations')).map((r) => r.name as string), later = applied.filter((n) => n >= '016')
  await migrate(url, 'down', later.length)                 // the source is one release behind, with data in it
  const snapshot = await readState(url), path = join(dir, 'old.zip'); writeFileSync(path, await zip(legacyFiles()))
  assert.deepEqual([snapshot['studio']!.counts['asset_versions'], snapshot['guild']!.counts['asset_versions']], [11, 1])
  // resource@1 is made to end on 30 April 2027, and this database goes by the real time.
  assert.equal(snapshot['studio']!.access['user_zhou']!['usable']!.filter((ref) => ref !== 'resource@1').length, 9)

  const r = await rehearse({ sourceUrl: url, path, org: 'studio', operator: 'user_mei' })
  assert.deepEqual(r.mismatches, []); assert.equal(r.ready_to_switch, true)
  assert.deepEqual([r.versions, r.places, r.capabilities_held, r.feedback_held], [18, { imported: 2, already_present: 10, held: 6 }, 1, 1])
  assert.deepEqual(r.held, { content_incomplete: 1, differs_from_existing: 1, license_not_found: 1, sensitive_content: 1, type_conflict: 1, type_not_recognized: 1 })

  const copy = copyOf(url).url, migrated = await readState(copy)
  assert.equal(migrated['studio']!.counts['asset_versions'], 13)
  for (const org of ['studio', 'guild']) {
    assert.deepEqual(migrated[org]!.licenses, snapshot[org]!.licenses, 'no license invented')
    for (const [ref, digest] of Object.entries(snapshot[org]!.versions)) assert.equal(migrated[org]!.versions[ref], digest)
    for (const [user, had] of Object.entries(snapshot[org]!.access)) { assert.deepEqual(migrated[org]!.access[user]!['usable'], had['usable']); assert.deepEqual(migrated[org]!.access[user]!['can_export'], had['can_export']) }
  }
  assert.equal(migrated['studio']!.access['user_zhou']!['can_see']!.includes('old-skill@1'), false, 'arrivals wait for a maintainer')
  assert.deepEqual(await query(copy, `SELECT author_id, author_alias, provenance, status FROM asset_versions WHERE asset_id='old-skill'`), [{ author_id: 'user_mei', author_alias: 'zhou', provenance: 'unverified', status: 'candidate' }])
  assert.deepEqual(await query(copy, `SELECT original_kind, status FROM legacy_items WHERE item='old-playbook@1'`), [{ original_kind: 'playbook', status: 'pending' }])
  assert.doesNotMatch(JSON.stringify(await query(copy, 'SELECT * FROM legacy_items')), /hunter2/)

  // The schema alone can be taken back with the data in place …
  const db = new Db(copy, 1); await db.pool.query(`ALTER TABLE asset_versions DISABLE TRIGGER USER`); await db.pool.query(`DELETE FROM asset_versions WHERE provenance='unverified'`)
  await db.pool.query(`DELETE FROM nodes WHERE (node_id,revision) IN (('old-skill',1),('skill',3))`); await db.pool.query(`DELETE FROM assets WHERE asset_id='old-skill'`); await db.pool.query(`ALTER TABLE asset_versions ENABLE TRIGGER USER`); await db.close()
  await migrate(copy, 'down', later.length)
  assert.deepEqual(await readState(copy), snapshot)
  // … a plain upgrade of the same data, without any import, changes none of it …
  await migrate(copy, 'up'); assert.deepEqual(await readState(copy), snapshot, 'upgrading alone changes nothing')
  // … and the ordinary way back is the verified snapshot, from a copy that is upgraded and has gone wrong.
  await query(copy, `UPDATE licenses SET can_read=false WHERE org_id='studio'`); assert.notDeepEqual(await readState(copy), snapshot)
  assert.deepEqual(await rollback(url), { restored: true })
  assert.deepEqual(await readState(copy), snapshot, 'the copy equals the snapshot again')
  assert.deepEqual((await query(copy, 'SELECT name FROM schema_migrations ORDER BY name')).map((x) => x.name), applied.filter((n) => n < '016').sort())
  assert.deepEqual(await readState(url), snapshot, 'the source was only read')
  assert.equal((await rehearse({ sourceUrl: url, path, org: 'studio', operator: 'user_mei' })).ready_to_switch, true, 'it can be rehearsed again')
})

test('a legacy folder reads like its zip; damaged, foreign, newer or linked input stops before any copy is made', async () => {
  const url = await backup(), folder = join(dir, 'folder'), files = legacyFiles()
  const spill = (to: string, f: Map<string, Buffer>) => { for (const [name, b] of f) { mkdirSync(dirname(join(to, name)), { recursive: true }); writeFileSync(join(to, name), b) } }
  spill(folder, files)
  const run = (path: string, org = 'studio', operator = 'user_mei') => rehearse({ sourceUrl: url, path, org, operator })
  symlinkSync('/etc/hostname', join(folder, 'link')); await assert.rejects(run(folder), /link/); rmSync(join(folder, 'link'))
  await assert.rejects(run(folder, 'guild', 'user_lin'), /不属于指定的组织/)
  await assert.rejects(run(at('reference/fixtures/studio-export.zip')), /only format 2/)
  writeFileSync(join(folder, 'assets/skill/1.json'), '{}\n'); await assert.rejects(run(folder), /校验和不一致/)
  assert.deepEqual(await query(adminUrl, `SELECT datname FROM pg_database WHERE datname LIKE '${new URL(url).pathname.slice(1)}_%'`), [])
  spill(folder, files)
  await assert.rejects(run(folder, 'studio', 'user_zhou'), /active owner/)
  assert.equal((await run(folder)).ready_to_switch, true)
})

test('the comparison notices a copy that does not match, and the tool never replaces a database it did not make', async () => {
  const url = await backup(), path = join(dir, 'cli.zip'); writeFileSync(path, await zip(legacyFiles()))
  const cli = (...args: string[]) => spawnSync(process.execPath, [at('scripts/legacy-import.ts'), ...args], { env: { ...process.env, LEGACY_SOURCE_URL: url }, encoding: 'utf8' })
  // A rule on the source that alters arrivals stands in for a faulty import.
  await query(url, `CREATE FUNCTION spoil() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.asset_id='old-skill' THEN NEW.rights='changed'; END IF; RETURN NEW; END $$`)
  await query(url, 'CREATE TRIGGER spoil BEFORE INSERT ON asset_versions FOR EACH ROW EXECUTE FUNCTION spoil()')
  const bad = cli('rehearse', path, 'studio', 'user_mei')
  assert.equal(bad.status, 1, bad.stderr); assert.deepEqual(JSON.parse(bad.stdout).mismatches, ['content:old-skill@1']); assert.equal(JSON.parse(bad.stdout).ready_to_switch, false)
  assert.equal(cli('rollback').status, 0); assert.equal(cli('clean').status, 0); assert.equal(cli('nonsense').status, 2)
  const name = new URL(copyOf(url).url).pathname.slice(1)
  await query(adminUrl, `CREATE DATABASE ${name}`)
  try { const r = cli('rehearse', path, 'studio', 'user_mei'); assert.equal(r.status, 1); assert.match(r.stderr, /did not create/) } finally { await query(adminUrl, `DROP DATABASE ${name}`) }
})

test('reviews recorded before the upgrade keep their weight: an author\'s own hard failure no longer counts, everyone else\'s still does', async () => {
  const url = await backup(), later = (await query(url, 'SELECT name FROM schema_migrations')).filter((r) => r.name >= '020').length
  await migrate(url, 'down', later)
  for (const [id, who, type, target, rev] of [['other', 'user_zhou', 'capability', 'subtitle-check', 1], ['author', 'user_lin', 'capability', 'subtitle-check', 1], ['part', 'user_mei', 'capability', 'subtitle-check', 2]])
    await query(url, `INSERT INTO reviews(org_id,review_id,target_type,target_id,target_rev,sample_digest,rubric_ref,reviewer_id,reviewer_kind,independent,verdict,hard_failure,reasons) VALUES ('studio','${id}','${type}','${target}',${rev},'s','judgment@1','${who}','human',false,'fail',true,'x')`)
  await migrate(url, 'up')
  assert.deepEqual(await query(url, 'SELECT review_id, qualified FROM reviews ORDER BY review_id'), [{ review_id: 'author', qualified: false }, { review_id: 'other', qualified: true }, { review_id: 'part', qualified: false }])
})

test('025 applies to a database in use and comes off again: old reviews stay as they are, and what was told to their authors is nothing', async () => {
  const url = await backup(), later = (await query(url, 'SELECT name FROM schema_migrations')).filter((r) => r.name >= '025').length
  await migrate(url, 'down', later)
  await query(url, `INSERT INTO reviews(org_id,review_id,target_type,target_id,target_rev,sample_digest,rubric_ref,reviewer_id,reviewer_kind,independent,verdict,reasons) VALUES ('studio','r-old','asset','skill',1,'s','judgment@1','user_zhou','human',true,'pass','旧理由')`)
  await query(url, `INSERT INTO environments(org_id,env_id,provider,model,model_revision,client,client_version,tools_digest,config_digest,confidence,fingerprint,reported_by) VALUES ('studio','e1','p','m','r1','claude_code','1.0','t','c','reported','f1','user_mei')`)
  await query(url, `INSERT INTO defaults(org_id,capability_id,task_scope,env_id,capability_revision,updated_by) VALUES ('studio','subtitle-check','subtitle_check','e1',1,'user_mei')`)
  const state = () => query(url, `SELECT (SELECT json_agg(to_jsonb(r)-'shown_to_author') FROM reviews r) AS reviews, (SELECT json_agg(to_jsonb(d)-'revalidate_at') FROM defaults d) AS defaults, (SELECT json_agg(to_jsonb(v)-'first_use_at'-'proven_at'-'held_at'-'confirmed_by' ORDER BY asset_id, revision) FROM asset_versions v) AS versions`)
  const before = await state(); assert(before[0].reviews.length === 1 && before[0].defaults?.length > 0); await migrate(url, 'up'); assert.deepEqual(await state(), before)
  assert.deepEqual(await query(url, 'SELECT shown_to_author FROM reviews'), [{ shown_to_author: false }])
  assert.deepEqual(await query(url, `SELECT relname, relrowsecurity AND relforcerowsecurity AS closed FROM pg_class WHERE relname IN ('leaked_samples','revalidations') ORDER BY 1`), [{ relname: 'leaked_samples', closed: true }, { relname: 'revalidations', closed: true }])
  assert.deepEqual(await query(url, 'SELECT revalidate_at FROM defaults'), [{ revalidate_at: null }], 'no date was set, and none is made up')
  await migrate(url, 'down', later); assert.deepEqual(await state(), before); await migrate(url, 'up')
})

test('a database in use at 022 goes up to the newest version: every kind recorded before the new fields still reads and can be used, exported and rolled back', async () => {
  const url = await backup(), later = (await query(url, 'SELECT name FROM schema_migrations')).filter((r) => r.name >= '023').length
  await migrate(url, 'down', later)
  // What people had put in under the old rules: no reasons on decisions, free names where a reference is asked for now.
  const old = structuredClone(complete)
  old.decision.details = { options: ['保留人工终审', '全自动交付'], assumptions: [], owner: 'mei', review_trigger: { at: '2027-03-01T00:00:00+08:00' } }
  old.failure.details['reproducer_ref'] = 'sample-7'; old.learning.details['proposal_ref'] = 'proposal-1'; old.outcome.details['definition_rev'] = 'v1'
  const kinds = Object.entries(old), text = (v: unknown) => `'${(typeof v === 'string' ? v : JSON.stringify(v)).replaceAll("'", "''")}'`, scope = text({ task_kinds: ['subtitle_check'], languages: ['zh'], markets: ['demo'] })
  for (const [kind, { payload, details }] of kinds) await query(url, `INSERT INTO assets(org_id,asset_id,kind,maintainer_id) VALUES ('studio','old-${kind}','${kind}','user_mei');
    INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,export_allowed,payload,digest,applicability,status,verified_at) VALUES ('studio','old-${kind}',1,'${kind}','旧 ${kind}','user_lin','lin','org','studio-internal-demo','studio-internal-demo',true,${text(payload)},'d-${kind}',${scope},'verified','2026-12-01');
    INSERT INTO asset_details(org_id,asset_id,revision,details) VALUES ('studio','old-${kind}',1,${text(details)})`)
  await query(url, `INSERT INTO connections(id,user_id,client_id,client_kind,mode) VALUES ('c-old','user_zhou','t','codex','session');
    INSERT INTO uses(org_id,use_id,ref_type,ref_id,ref_rev,user_id,connection_id,client_kind,task_alias,purpose) VALUES ('studio','u-old','asset','old-skill',1,'user_zhou','c-old','codex','e1','internal_production');
    INSERT INTO feedback(org_id,feedback_id,use_id,note,export_allowed,author_id) VALUES ('studio','f-old','u-old','旧反馈',true,'user_zhou');
    INSERT INTO reviews(org_id,review_id,target_type,target_id,target_rev,sample_digest,rubric_ref,reviewer_id,reviewer_kind,independent,verdict,reasons) VALUES ('studio','r-old','asset','old-skill',1,'s','judgment@1','user_zhou','human',true,'pass','旧理由');
    INSERT INTO issues(org_id,issue_id,target_type,target_id,target_rev,issue_type,severity,occurrences,status,follow_up_by,watch_until) VALUES ('studio','i-old','asset','old-skill',1,'boundary','normal',2,'closed','mei','2026-12-20');
    INSERT INTO learning_events(org_id,source,event_id,digest,issue_id,attempt_alias,detail,reported_by) VALUES ('studio','ci','e1','d','i-old','a1','{"severity":"normal","observed":"误报"}','user_zhou'), ('studio','ci','e2','d','i-old','a2','{"severity":"normal"}','user_zhou');
    INSERT INTO submissions(org_id,submission_id,submitter_id,purpose,asset_id,kind,content,audience,license_id,export_allowed,digest,confirmation_id,flags) VALUES ('studio','s-old','user_lin','share','late-decision','decision',${text({ title: '等待中的决定', ...old.decision, applicability: JSON.parse(scope.slice(1, -1)) })},'org','studio-internal-demo',true,'d','c1','{}')`)
  const before = await readState(url); assert.equal(before['studio']!.counts['asset_versions'], 21)
  assert.equal((await migrate(url, 'up')).length, later); assert.deepEqual(await readState(url), before, 'contents, totals and what each person may do are as they were')

  const db = new Db(url, 4), w = new World(url, db)
  try {
    const mei = await w.session('mei', 'claude_code', 'studio'), zhou = await w.session('zhou', 'codex', 'studio')
    for (const [kind, { payload, details }] of kinds) { const v = await zhou.call('get_version', { ref: `old-${kind}@1` }); assert.deepEqual([v.payload, v.details, v.usable, v.author], [payload, details, true, 'lin'], kind) }
    assert.equal((await zhou.call('report_use', { explicit: true, ref: 'asset:old-decision@1', purpose: 'internal_production', task_alias: 'e2' })).ref, 'asset:old-decision@1')
    const issue = (await mei.call('list_issues', { status: 'closed' })).issues.find((i: any) => i.issue_id === 'i-old'); assert.deepEqual([issue.occurrences, issue.attempts.length, issue.follow_up_result], [2, 2, null])
    assert.deepEqual((await mei.call('list_due_reviews')).follow_ups.map((f: any) => f.issue_id), ['i-old'])
    // Still waiting from before: it can be read and returned, but a new acceptance needs the new fields.
    assert.equal((await mei.call('get_submission', { submission_id: 's-old' })).status, 'submitted')
    await assert.rejects(accept(mei, 's-old')); assert.equal((await mei.call('resolve_submission', { submission_id: 's-old', expected_version: 1, decision: 'return', reason: '请补上理由和依据' })).status, 'returned')
    const { export_id } = await mei.confirmed('request_export', { scope: 'all' }); await drainOutbox(w.env)
    assert.equal((await mei.call('export_status', { export_id })).status, 'ready')
    verifyExport([...w.objects.map.values()].at(-1)!, 'studio')
  } finally { await w.close() }
  const used = await readState(url)
  await migrate(url, 'down', later); assert.deepEqual(await readState(url), used); await migrate(url, 'up')
})

test('030 leaves automatic lookup off for every connection and organization that is there, and comes off again without touching them', async () => {
  const url = await backup(), later = (await query(url, 'SELECT name FROM schema_migrations')).filter((r) => r.name >= '030').length
  await migrate(url, 'down', later)
  await query(url, `INSERT INTO connections(id,user_id,client_id,grant_id,client_kind,mode,bound_org,bound_membership_epoch,epoch,status) VALUES ('c-hosted','user_zhou','t','g1','other','single_org','studio',1,1,'active'), ('c-local','user_zhou','t','g2','claude_code','session',NULL,NULL,3,'active'), ('c-gone','user_lin','t','g3','codex','session',NULL,NULL,2,'revoked');
    UPDATE orgs SET auto_suggest=true WHERE id='guild'`)
  const state = () => query(url, `SELECT (SELECT json_agg(to_jsonb(c)-'auto_lookup_at'-'agent'-'chat_yes_at'-'chat_steps_at'-'chat_asks_at'-'chat_rules_at' ORDER BY id) FROM connections c) AS connections, (SELECT json_agg(to_jsonb(o)-'platform_feedback'-'use_first'-'ask_colleagues' ORDER BY id) FROM orgs o) AS orgs`)
  const before = await state(); await migrate(url, 'up'); assert.deepEqual(await state(), before)
  assert.deepEqual(await query(url, 'SELECT DISTINCT auto_lookup_at FROM connections'), [{ auto_lookup_at: null }])
  // The lookup by grant returns the whole row, whatever columns it has by now.
  assert.deepEqual(await query(url, `SELECT id, epoch, auto_lookup_at FROM find_connection_by_grant('g2')`), [{ id: 'c-local', epoch: 3, auto_lookup_at: null }])
  await query(url, `UPDATE connections SET auto_lookup_at=now() WHERE id='c-hosted'`)
  await migrate(url, 'down', later); assert.deepEqual(await state(), before); assert.equal((await query(url, `SELECT id FROM find_connection_by_grant('g2')`))[0].id, 'c-local')
  await migrate(url, 'up'); assert.deepEqual(await query(url, 'SELECT DISTINCT auto_lookup_at FROM connections'), [{ auto_lookup_at: null }], 'nobody agreed again')
})

test('031 records agreements from then on, keeps the ones that are there, and comes off without changing what a connection may do', async () => {
  const url = await backup(), later = (await query(url, 'SELECT name FROM schema_migrations')).filter((r) => r.name >= '031').length
  await migrate(url, 'down', later)
  await query(url, `INSERT INTO connections(id,user_id,client_id,grant_id,client_kind,mode,epoch,status,auto_lookup_at) VALUES ('c-on','user_zhou','t','g1','codex','session',1,'active','2026-12-20T00:00:00Z'), ('c-off','user_zhou','t','g2','codex','session',1,'active',NULL);
    INSERT INTO invitations(org_id,invitation_id,org_name,inviter_alias,target_email,permissions,expires_at,created_by) VALUES ('studio','i-old','工作室','mei','new@demo.invalid','{member}','2027-01-01T00:00:00Z','user_mei')`)
  const state = () => query(url, `SELECT (SELECT json_agg(to_jsonb(c)-'agent'-'chat_yes_at'-'chat_steps_at'-'chat_asks_at'-'chat_rules_at' ORDER BY id) FROM connections c) AS connections, (SELECT json_agg(to_jsonb(i)-'inviter_email' ORDER BY invitation_id) FROM invitations i) AS invitations`)
  const before = await state(); await migrate(url, 'up'); assert.deepEqual(await state(), before)
  assert.deepEqual(await query(url, 'SELECT user_id, connection_id, agreed, at FROM lookup_agreements'), [{ user_id: 'user_zhou', connection_id: 'c-on', agreed: true, at: new Date('2026-12-20T00:00:00Z') }])
  assert.deepEqual(await query(url, 'SELECT inviter_email FROM invitations'), [{ inviter_email: null }])
  await migrate(url, 'down', later); assert.deepEqual(await state(), before); await migrate(url, 'up'); assert.deepEqual(await state(), before)
})
test('the handbook\'s command before going back to code that ignores the agreement works for the owner that migrations run as', async () => {
  const tag = newId('x').slice(2, 14).toLowerCase(), owner = `t_owner_${tag}`, name = `t_${tag}`, u = new URL(adminUrl); u.pathname = '/' + name; const all = u.toString()
  await query(adminUrl, `CREATE ROLE ${owner} LOGIN CREATEROLE PASSWORD '${tag}'`); await query(adminUrl, `GRANT a2a_app, a2a_desk TO ${owner} WITH ADMIN OPTION`); await query(adminUrl, `CREATE DATABASE ${name} OWNER ${owner}`)
  after(async () => { await query(adminUrl, `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`); await query(adminUrl, `DROP ROLE IF EXISTS ${owner}`) })
  u.username = owner; u.password = tag; await migrate(u.toString(), 'up'); const db = new Db(all, 1); await seedDemo(db); await db.close()
  await query(all, 'UPDATE orgs SET auto_suggest=true'); const on = async () => (await query(all, 'SELECT count(*) FILTER (WHERE auto_suggest)::int AS n, count(*)::int AS orgs FROM orgs'))[0], { orgs } = await on(); assert.ok(orgs >= 2)
  const command = /```sql\n(BEGIN;\nALTER TABLE orgs [^`]+)```/.exec(readFileSync(at('docs/deploy.md'), 'utf8'))![1]!
  const c = new pg.Client({ connectionString: u.toString() }); await c.connect(); const done = await c.query(command) as unknown as pg.QueryResult[]; await c.end()
  assert.deepEqual([done.find((r) => r.command === 'UPDATE')!.rowCount, (await on()).n], [orgs, 0]); assert.equal((await query(all, `SELECT relforcerowsecurity AS f FROM pg_class WHERE relname='orgs'`))[0].f, true)
})

test('going back from 056: the handbook\'s two commands work for that owner, and the schema stays while a decision for one matter is kept', async () => {
  const tag = newId('x').slice(2, 14).toLowerCase(), owner = `t_owner_${tag}`, name = `t_${tag}`, u = new URL(adminUrl); u.pathname = '/' + name; const all = u.toString()
  await query(adminUrl, `CREATE ROLE ${owner} LOGIN CREATEROLE PASSWORD '${tag}'`); await query(adminUrl, `GRANT a2a_app, a2a_desk TO ${owner} WITH ADMIN OPTION`); await query(adminUrl, `CREATE DATABASE ${name} OWNER ${owner}`)
  after(async () => { await query(adminUrl, `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`); await query(adminUrl, `DROP ROLE IF EXISTS ${owner}`) })
  u.username = owner; u.password = tag; await migrate(u.toString(), 'up'); const db = new Db(all, 1); await seedDemo(db); await db.close()
  await query(all, `INSERT INTO connections(id,user_id,client_id,client_kind,mode) VALUES ('c','user_mei','x','other','session')`)
  await query(all, `INSERT INTO confirmations(id,org_id,user_id,connection_id,connection_epoch,action,payload,preview,digest,status,expires_at) SELECT id,'studio','user_mei','c',1,action,payload::jsonb,'{}','d',status,now()+interval '1 day' FROM (VALUES ('a','commit_share','{"answers":{}}','pending'),('b','commit_share','{"answers":{}}','confirmed'),('c','commit_share','{}','pending'),('d','leave_question','{}','pending')) x(id,action,payload,status)`)
  await query(all, `INSERT INTO questions(org_id,question_id,asker_id,task_kind,audience,case_id,status,created_at,updated_at,language,market) VALUES ('studio','q1','user_lin','','maintainers','q1','withdrawn',now(),now(),'fr','FR'),('studio','q2','user_lin','x','maintainers','q2','answered',now(),now(),'fr',NULL)`)
  const run = async (what: string): Promise<number | null> => { const sql = new RegExp(`\`\`\`sql\\n-- ${what}\\n([^\`]+)\`\`\``).exec(readFileSync(at('docs/deploy.md'), 'utf8'))![1]!, c = new pg.Client({ connectionString: u.toString() }); await c.connect(); try { return (await c.query(sql) as unknown as pg.QueryResult[]).find((r) => r.command === 'UPDATE')!.rowCount } finally { await c.end() } }
  assert.equal(await run('end previews that answer a question'), 2); assert.deepEqual(await query(all, 'SELECT id, status, payload IS NULL AS gone FROM confirmations ORDER BY id'), [{ id: 'a', status: 'cancelled', gone: true }, { id: 'b', status: 'cancelled', gone: true }, { id: 'c', status: 'pending', gone: false }, { id: 'd', status: 'pending', gone: false }])
  assert.equal(await run('clear what a withdrawn question was about'), 1); assert.deepEqual(await query(all, 'SELECT language, market FROM questions ORDER BY question_id'), [{ language: null, market: null }, { language: 'fr', market: null }])
  assert.deepEqual(await query(all, `SELECT DISTINCT relforcerowsecurity AS f FROM pg_class WHERE relname IN ('confirmations','questions')`), [{ f: true }])
  const later = (await query(all, 'SELECT name FROM schema_migrations')).filter((r) => r.name >= '056').length, says = (only: boolean, outcome: string) => query(all, `INSERT INTO question_events(org_id,question_id,actor_id,action,outcome,text,at,this_matter_only) VALUES ('studio','q2','user_mei','answered','${outcome}','x',now(),${only})`)
  await assert.rejects(says(true, 'conflict'), /this_matter_only/); await says(false, 'no_conclusion'); await migrate(u.toString(), 'down', later); await migrate(u.toString(), 'up'); await says(true, 'no_conclusion')
  await assert.rejects(migrate(u.toString(), 'down', later), /that one matter/); assert.equal((await query(all, `SELECT count(*)::int AS n FROM question_events WHERE this_matter_only`))[0].n, 1)
})

test('057: what docs/deploy.md has for the way back ends the previews of requests and erases what somebody asked who left meanwhile, and requests stop the way down', async () => {
  const tag = newId('x').slice(2, 14).toLowerCase(), owner = `t_owner_${tag}`, name = `t_${tag}`, u = new URL(adminUrl); u.pathname = '/' + name; const all = u.toString()
  await query(adminUrl, `CREATE ROLE ${owner} LOGIN CREATEROLE PASSWORD '${tag}'`); await query(adminUrl, `GRANT a2a_app, a2a_desk TO ${owner} WITH ADMIN OPTION`); await query(adminUrl, `CREATE DATABASE ${name} OWNER ${owner}`)
  after(async () => { await query(adminUrl, `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`); await query(adminUrl, `DROP ROLE IF EXISTS ${owner}`) })
  u.username = owner; u.password = tag; await migrate(u.toString(), 'up'); const db = new Db(all, 1); await seedDemo(db); await db.close(); const later = (await query(all, 'SELECT name FROM schema_migrations')).filter((r) => r.name >= '057').length
  await migrate(u.toString(), 'down', later); await migrate(u.toString(), 'up')
  await query(all, `INSERT INTO connections(id,user_id,client_id,client_kind,mode) VALUES ('c','user_mei','x','other','session')`)
  await query(all, `INSERT INTO confirmations(id,org_id,user_id,connection_id,connection_epoch,action,payload,preview,digest,status,expires_at) SELECT id,'studio','user_mei','c',1,action,payload::jsonb,'{}','d',status,now()+interval '1 day' FROM (VALUES ('a','ask_colleague','{}','pending'),('b','send_reply','{"to":"request"}','confirmed'),('c','send_reply','{"to":"question"}','pending'),('d','leave_question','{}','pending')) x(id,action,payload,status)`)
  await query(all, `INSERT INTO requests(org_id,request_id,asker_id,asker_since,to_id,to_since,text,created_at) SELECT 'studio',r,a.user_id,a.joined_at,t.user_id,t.joined_at,'words',now() FROM (VALUES ('r1','user_lin','user_mei'),('r2','user_mei','user_lin')) x(r,a,t) JOIN memberships a ON a.org_id='studio' AND a.user_id=x.a JOIN memberships t ON t.org_id='studio' AND t.user_id=x.t`)
  await query(all, `UPDATE memberships SET status='left', ended_at=now() WHERE org_id='studio' AND user_id='user_lin'`)
  const run = async (what: string): Promise<number | null> => { const sql = new RegExp(`\`\`\`sql\\n-- ${what}\\n([^\`]+)\`\`\``).exec(readFileSync(at('docs/deploy.md'), 'utf8'))![1]!, c = new pg.Client({ connectionString: u.toString() }); await c.connect(); try { return (await c.query(sql) as unknown as pg.QueryResult[]).find((r) => r.command === 'UPDATE')!.rowCount } finally { await c.end() } }
  assert.equal(await run('end previews of requests to one colleague'), 2); assert.deepEqual((await query(all, `SELECT id FROM confirmations WHERE status='cancelled' AND payload IS NULL ORDER BY id`)).map((r) => r.id), ['a', 'b'])
  assert.equal(await run('erase what somebody asked who has left meanwhile'), 1); assert.deepEqual(await query(all, 'SELECT request_id, status, text FROM requests ORDER BY request_id'), [{ request_id: 'r1', status: 'withdrawn', text: null }, { request_id: 'r2', status: 'waiting', text: 'words' }])
  assert.deepEqual(await query(all, `SELECT DISTINCT relforcerowsecurity AS f FROM pg_class WHERE relname IN ('confirmations','requests','memberships')`), [{ f: true }])
  // The one block for the whole release: what 8d46f07 would carry out otherwise than it was shown, and nothing else.
  await query(all, `INSERT INTO confirmations(id,org_id,user_id,connection_id,connection_epoch,action,payload,preview,digest,status,expires_at) SELECT id,'studio','user_mei','c',1,action,payload::jsonb,'{}','d',status,now()+interval '1 day' FROM (VALUES ('e','suspend_version','{"past_work":"not_affected"}','pending'),('f','suspend_version','{"reason":"wrong_content"}','pending'),
    ('g','commit_share','{"stops_base":{"why":"x","past_work":"not_affected"}}','confirmed'),('h','commit_share','{"stops_base":{"why":"x"}}','pending'),('i','commit_share','{"answers":{}}','pending'),('j','answer_request','{}','pending'),('k','withdraw_question','{"question_id":"request_1"}','pending'),('l','withdraw_question','{"question_id":"question_1"}','pending'),
    ('m','commit_share','{"content":{"stops_base":{"why":"x"}}}','confirmed'),('n','commit_share','{"content":{"change":{}}}','pending'),('o','approve_version','{}','confirmed'),('p','approve_version','{}','pending'),('q','set_default','{}','pending'),('r','set_default','{}','pending')) x(id,action,payload,status)`)
  await query(all, `UPDATE confirmations SET preview=CASE id WHEN 'o' THEN '{"旧版本哪里不对":"漏了结尾"}' ELSE '{"同时批准的资料":[{"旧版本哪里不对":"漏了结尾"}]}' END::jsonb WHERE id IN ('o','q')`)
  assert.equal(await run('end every preview that 8d46f07 cannot carry out as shown'), 8); assert.deepEqual((await query(all, `SELECT id FROM confirmations WHERE status='pending' ORDER BY id`)).map((r) => r.id), ['c', 'd', 'f', 'h', 'l', 'n', 'p', 'r']); assert.deepEqual(await query(all, `SELECT relforcerowsecurity AS f FROM pg_class WHERE relname='confirmations'`), [{ f: true }])
  // Approved by the older service, the version before goes on: it is listed, as long as it does.
  await query(all, `INSERT INTO assets(org_id,asset_id,kind,maintainer_id) VALUES ('studio','cut','skill','user_mei')`); await query(all, `INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,payload,digest,applicability,status,verified_at) SELECT 'studio','cut',n,'skill','cut','user_zhou','zhou','org','r','studio-internal-demo','{}','d'||n,'{}','verified',now() FROM generate_series(1,2) n`)
  await query(all, `INSERT INTO submissions(org_id,submission_id,submitter_id,kind,asset_id,base_revision,result_revision,status,content,digest,audience,purpose,license_id,confirmation_id) VALUES ('studio','s1','user_zhou','skill','cut',1,2,'accepted','{"stops_base":{"why":"漏了结尾"}}','d','org','share','studio-internal-demo','m')`)
  const left = async (): Promise<unknown[]> => { const sql = /```sql\n-- corrections approved meanwhile[^\n]*\n([^`]+)```/.exec(readFileSync(at('docs/deploy.md'), 'utf8'))![1]!, c = new pg.Client({ connectionString: u.toString() }); await c.connect(); try { return (await c.query(sql) as unknown as pg.QueryResult[]).find((r) => r.command === 'SELECT')!.rows } finally { await c.end() } }
  assert.deepEqual(await left(), [{ org_id: 'studio', old: 'cut@1', new: 'cut@2', why: '漏了结尾' }]); await query(all, `UPDATE asset_versions SET status='suspended' WHERE asset_id='cut' AND revision=1`); assert.deepEqual(await left(), []); assert.deepEqual(await query(all, `SELECT DISTINCT relforcerowsecurity AS f FROM pg_class WHERE relname IN ('submissions','asset_versions')`), [{ f: true }])
  // A correction is built on the newest version, here one that somebody had gone back from: the one that it calls wrong is the one that was in use again.
  await query(all, `UPDATE asset_versions SET status=CASE revision WHEN 1 THEN 'verified' ELSE 'suspended' END WHERE asset_id='cut'`); await query(all, `INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,payload,digest,applicability,status,verified_at) VALUES ('studio','cut',3,'skill','cut','user_zhou','zhou','org','r','studio-internal-demo','{}','d3','{}','verified',now())`)
  await query(all, `INSERT INTO submissions(org_id,submission_id,submitter_id,kind,asset_id,base_revision,result_revision,status,content,digest,audience,purpose,license_id,confirmation_id) VALUES ('studio','s2','user_zhou','skill','cut',2,3,'accepted','{"stops_base":{"why":"开头也漏了","of":1}}','d','org','share','studio-internal-demo','h')`)
  assert.deepEqual(await left(), [{ org_id: 'studio', old: 'cut@1', new: 'cut@3', why: '开头也漏了' }])
  await assert.rejects(migrate(u.toString(), 'down', later), /members have asked colleagues here/); assert.equal((await query(all, 'SELECT count(*)::int AS n FROM requests'))[0].n, 2)
})

test('060: what docs/deploy.md has for upgrading again takes the agreement on rules and on asking colleagues, which the page in between could not show, from whoever switched off a part of it there, and from nobody else', async () => {
  const tag = newId('x').slice(2, 14).toLowerCase(), owner = `t_owner_${tag}`, name = `t_${tag}`, u = new URL(adminUrl); u.pathname = '/' + name; const all = u.toString()
  await query(adminUrl, `CREATE ROLE ${owner} LOGIN CREATEROLE PASSWORD '${tag}'`); await query(adminUrl, `GRANT a2a_app, a2a_desk TO ${owner} WITH ADMIN OPTION`); await query(adminUrl, `CREATE DATABASE ${name} OWNER ${owner}`)
  after(async () => { await query(adminUrl, `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`); await query(adminUrl, `DROP ROLE IF EXISTS ${owner}`) })
  u.username = owner; u.password = tag; await migrate(u.toString(), 'up'); const db = new Db(all, 1); await seedDemo(db); await db.close()
  // whole: untouched. off, steps: one part switched off. none: everything that page shows. again: switched off and on again, on a page that said that rules need a page. before: never agreed to rules.
  await query(all, `INSERT INTO connections(id,user_id,client_id,client_kind,mode,chat_yes_at,chat_steps_at,chat_asks_at,chat_rules_at) VALUES ('whole','user_mei','x','other','session','2026-12-01','2026-12-20','2026-12-20','2026-12-20'),('off','user_mei','x','other','session',NULL,'2026-12-20','2026-12-20','2026-12-20'),
    ('again','user_mei','x','other','session','2026-12-22','2026-12-20','2026-12-20','2026-12-20'),('before','user_mei','x','other','session','2026-12-01',NULL,NULL,NULL),
    ('none','user_mei','x','other','session',NULL,NULL,'2026-12-20','2026-12-20'),('steps','user_mei','x','other','session','2026-12-20',NULL,'2026-12-20','2026-12-20')`)
  const sql = /```sql\n-- forget the agreement on rules[^\n]*\n([^`]+)```/.exec(readFileSync(at('docs/deploy.md'), 'utf8'))![1]!, c = new pg.Client({ connectionString: u.toString() }); await c.connect()
  try { assert.equal((await c.query(sql) as unknown as pg.QueryResult[]).find((r) => r.command === 'UPDATE')!.rowCount, 4) } finally { await c.end() }
  assert.deepEqual((await query(all, 'SELECT id, chat_yes_at IS NOT NULL AS yes, chat_steps_at IS NOT NULL AS steps, chat_asks_at IS NOT NULL AS asks, chat_rules_at IS NOT NULL AS rules FROM connections ORDER BY id')).map((r) => [r.id, r.yes, r.steps, r.asks, r.rules]),
    [['again', true, true, false, false], ['before', true, false, false, false], ['none', false, false, false, false], ['off', false, true, false, false], ['steps', true, false, false, false], ['whole', true, true, true, true]], 'what the page in between did show stays as they left it'); assert.deepEqual(await query(all, `SELECT relforcerowsecurity AS f FROM pg_class WHERE relname='connections'`), [{ f: true }])
})

test('before an upgrade from 022 the operator can list what will be stopped by the rules on purposes and start dates, and exactly that is', async () => {
  const url = await backup(), later = (await query(url, 'SELECT name FROM schema_migrations')).filter((r) => r.name >= '023').length
  await migrate(url, 'down', later)
  const put = (id: string, kind: 'skill' | 'knowledge' | 'resource', payload = {}, details = {}) => query(url, `INSERT INTO assets(org_id,asset_id,kind,maintainer_id) VALUES ('studio','${id}','${kind}','user_mei');
    INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,payload,digest,applicability,status,verified_at) VALUES ('studio','${id}',1,'${kind}','${id}','user_lin','lin','org','r','studio-internal-demo','${JSON.stringify({ ...complete[kind].payload, ...payload })}','d-${id}','{}','verified','2026-12-01');
    INSERT INTO asset_details(org_id,asset_id,revision,details) VALUES ('studio','${id}',1,'${JSON.stringify({ ...complete[kind].details, ...details })}')`)
  const needs = (type: string, src: string, dst: string) => query(url, `INSERT INTO links(org_id,link_id,src_type,src_id,src_rev,dst_type,dst_id,dst_rev,relation,requirement,basis,created_by) VALUES ('studio','${src}-${dst}','${type}','${src}',1,'asset','${dst}',1,'depends_on','required','x','user_mei')`)
  await put('voice', 'resource'); await put('free', 'resource', {}, { allowed_uses: ['internal_production', 'internal_review'] }); await put('rule', 'knowledge', { valid_from: '2099-06-01' }); await put('current', 'knowledge')
  for (const id of ['dub', 'plan', 'plain']) await put(id, 'skill'); await needs('asset', 'dub', 'voice'); await needs('asset', 'plan', 'rule'); await needs('asset', 'plain', 'free'); await needs('capability', 'subtitle-check', 'dub')
  const sql = /```sql\n(WITH RECURSIVE hit[^`]*)```/.exec(readFileSync(new URL('../../docs/deploy.md', import.meta.url), 'utf8'))![1]!
  assert.deepEqual((await query(url, sql)).map((r) => [r.type, r.version, r.because, r.reason]), [['asset', 'plan@1', 'rule@1', '从 2099-06-01 起才能使用'], ['asset', 'rule@1', 'rule@1', '从 2099-06-01 起才能使用'],
    ['asset', 'dub@1', 'voice@1', '不能再用于 internal_production'], ['asset', 'voice@1', 'voice@1', '不能再用于 internal_production'], ['capability', 'subtitle-check@1', 'voice@1', '不能再用于 internal_production']])
  await migrate(url, 'up'); const db = new Db(url, 4), w = new World(url, db)
  try {
    const zhou = await w.session('zhou', 'codex', 'studio'), refused: string[] = []
    for (const id of ['voice', 'free', 'rule', 'current', 'dub', 'plan', 'plain']) await zhou.call('report_use', { explicit: true, ref: `asset:${id}@1`, purpose: 'internal_production', task_alias: 'x' }).catch(() => refused.push(id))
    assert.deepEqual(refused, ['voice', 'rule', 'dub', 'plan'])
  } finally { await w.close() }
})

test('028 applies to a database in use, closes its table to other organizations, and comes off again', async () => {
  const url = await backup(), later = (await query(url, 'SELECT name FROM schema_migrations')).filter((r) => r.name >= '028').length
  await migrate(url, 'down', later); const before = await readState(url); await migrate(url, 'up'); assert.deepEqual(await readState(url), before)
  assert.deepEqual(await query(url, `SELECT relrowsecurity AND relforcerowsecurity AS closed FROM pg_class WHERE relname='restorations'`), [{ closed: true }])
  await query(url, `INSERT INTO restorations(org_id,asset_id,revision,past,reason,actor) VALUES ('studio','skill',1,'{2}','x','user_mei')`)
  const db = new Db(url, 2); try { for (const [org, n] of [['studio', 1], ['guild', 0]] as const) assert.equal((await db.tx({ user: 'user_mei', org }, (tx) => tx.one('SELECT count(*)::int AS n FROM restorations')))!['n'], n) } finally { await db.close() }
  await migrate(url, 'down', later); assert.deepEqual(await readState(url), before); await migrate(url, 'up')
})

test('operator.sh from an address that is not let in: what to do stands above the reminder, which stays the last line, and only after a connection string', async () => {
  // What the host does then: it takes the connection and ends it without a word.
  const host = createServer((s) => { s.on('error', () => {}); s.destroy() }).listen(0, '127.0.0.1'); await once(host, 'listening'); after(() => host.close())
  const bin = mkdtempSync(join(tmpdir(), 'a2a-bin-')); after(() => rmSync(bin, { recursive: true, force: true })); const curl = (says: string) => writeFileSync(join(bin, 'curl'), `#!/bin/sh\n${says}\n`, { mode: 0o755 }); writeFileSync(join(bin, 'npm'), '#!/bin/sh\n', { mode: 0o755 }); curl('echo 203.0.113.5')
  const url = `postgresql://a2a_admin:made-up@127.0.0.1:${(host.address() as AddressInfo).port}/a2a?sslmode=disable`
  const run = async (command: string, input: string) => { const s = spawn('bash', [at('scripts/operator.sh'), command], { env: { ...process.env, PATH: `${bin}:${process.env['PATH']}` } }); let said = ''; for (const o of [s.stdout, s.stderr]) o.on('data', (d) => { said += d }); s.stdin.end(input); const [code] = await once(s, 'close'); return { code, said } }
  const reminder = '最后：回到 Render，把刚才加入的 IP 从数据库的网络访问设置里删掉。\n', hint = /如果上面写着 Connection terminated unexpectedly 或者“连不上数据库”，通常是这个地址还没有被允许：回到第 1 步，核对整个地址，保存后再运行同一条命令。\n最后：/, check = /加入这个地址：203\.0\.113\.5\/32\n {3}请从头到尾核对整个地址，四段数字都要和这里一样。只对开头或结尾不够。\n2\. /
  for (const [command, why] of [['status', /Connection terminated unexpectedly/], ['upgrade', /Connection terminated unexpectedly/], ['rehearse-restore', /连不上数据库/]] as const) {
    const { code, said } = await run(command, `${url}\n`); assert.equal(code, 1, said); assert.match(said, why); assert.match(said, check); assert.match(said, hint); assert.ok(said.endsWith(reminder), said); assert.equal(said.match(/回到第 1 步/g)!.length, 1)
    const none = await run(command, ''); assert.equal(none.code, 1); assert.doesNotMatch(none.said, /回到第 1 步/, 'nothing was pasted'); assert.ok(none.said.endsWith(reminder), none.said)
  }
  curl('exit 1'); const unknown = await run('status', ''); assert.match(unknown.said, /没有查到，请先停下\n2\. /, 'no address, nothing to compare')
})

test('036 changes no record, comes off again, and lets the owner that migrations run as list by reference only what needs a new review', async () => {
  const tag = newId('x').slice(2, 14).toLowerCase(), owner = `t_owner_${tag}`, name = `t_${tag}`, u = new URL(adminUrl); u.pathname = '/' + name; const all = u.toString()
  await query(adminUrl, `CREATE ROLE ${owner} LOGIN CREATEROLE PASSWORD '${tag}'`); await query(adminUrl, `GRANT a2a_app, a2a_desk TO ${owner} WITH ADMIN OPTION`); await query(adminUrl, `CREATE DATABASE ${name} OWNER ${owner}`)
  after(async () => { await query(adminUrl, `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`); await query(adminUrl, `DROP ROLE IF EXISTS ${owner}`) })
  u.username = owner; u.password = tag; await migrate(u.toString(), 'up'); const db = new Db(all, 1); await seedDemo(db); await db.close()
  await query(all, `INSERT INTO reviews(org_id,review_id,target_type,target_id,target_rev,sample_digest,rubric_ref,reviewer_id,reviewer_kind,independent,holdout,verdict,reasons)
    VALUES ('studio','r-own','asset','judgment',1,'s1','judgment@1','user_zhou','human',true,true,'pass','PRIVATE'), ('studio','r-bad','asset','skill',1,'s2','knowledge@1','user_zhou','human',true,true,'pass','PRIVATE')`)
  const rows = () => query(all, `SELECT (SELECT json_agg(r ORDER BY review_id) FROM reviews r) AS reviews, (SELECT json_agg(to_jsonb(v)-'first_use_at'-'proven_at'-'held_at'-'confirmed_by' ORDER BY asset_id, revision) FROM asset_versions v) AS versions`)
  const before = await rows(), later = (await query(all, 'SELECT name FROM schema_migrations')).filter((r) => r.name >= '036').length
  await migrate(u.toString(), 'down', later); assert.deepEqual([await rows(), await query(all, `SELECT 1 FROM pg_proc WHERE proname IN ('rubric_faults','outside_scope','open_cases','has_judged')`)], [before, []])
  // Asked too early, it says what to do first, and the operator's command still reminds of the address that was let in.
  const bin = mkdtempSync(join(tmpdir(), 'a2a-bin-')); after(() => rmSync(bin, { recursive: true, force: true })); for (const [name, says] of [['npm', ''], ['curl', '203.0.113.5']]) writeFileSync(join(bin, name!), `#!/bin/sh\necho ${says}\n`, { mode: 0o755 })
  const outside = new URL(u); outside.searchParams.set('sslmode', 'disable')
  const reviews = () => spawnSync('bash', [at('scripts/operator.sh'), 'reviews'], { encoding: 'utf8', input: `${outside}\n`, env: { ...process.env, PATH: `${bin}:${process.env['PATH']}` } })
  const early = reviews(); assert.deepEqual([early.status, early.stderr.trim().split('\n').length], [1, 1], early.stderr); assert.match(early.stderr, /先运行 bash scripts\/operator\.sh upgrade.*run bash scripts\/operator\.sh upgrade first/); assert.match(early.stdout, /203\.0\.113\.5\/32\n[^\n]*核对整个地址，四段数字都要和这里一样。只对开头或结尾不够。\n[^]*回到第 1 步，核对整个地址，保存后再运行同一条命令。\n最后：回到 Render，把刚才加入的 IP 从数据库的网络访问设置里删掉。\n$/)
  await migrate(u.toString(), 'up'); const now = reviews(); assert.equal(now.status, 0, now.stderr); assert.match(now.stdout, /asset:skill@1 {2}not_a_judgment[^]*删掉。\n$/); assert.equal(now.stdout.match(/删掉/g)!.length, 1); assert.doesNotMatch(now.stdout, /回到第 1 步/)
  const { status, stdout, stderr } = spawnSync(process.execPath, [at('scripts/unsupported-approvals.ts')], { encoding: 'utf8', env: { ...process.env, MIGRATE_DATABASE_URL: u.toString() } })
  assert.equal(status, 0, stderr); assert.equal(stdout, 'guild: 0 approvals need a new review\nstudio: 1 approvals need a new review\n  asset:skill@1  not_a_judgment\n'); assert.deepEqual(await rows(), before)
})

test('042 and 043 change no record of a database in use; what was checked by the general standard counts only while 043 is there', async () => {
  const url = await backup(), from = async (n: string) => (await query(url, 'SELECT name FROM schema_migrations')).filter((r) => r.name >= n).length
  await query(url, `INSERT INTO reviews(org_id,review_id,target_type,target_id,target_rev,sample_digest,rubric_ref,reviewer_id,reviewer_kind,independent,holdout,verdict,reasons,cases)
    VALUES ('studio','r-own','asset','judgment',1,'s1','judgment@1','user_zhou','human',true,true,'pass','x','[]'), ('studio','r-bad','asset','skill',1,'s2','knowledge@1','user_zhou','human',true,true,'pass','x','[]')`)
  const state = async () => [await readState(url), await query(url, 'SELECT * FROM reviews ORDER BY org_id, review_id'), await query(url, 'SELECT * FROM memberships ORDER BY org_id, user_id')]
  // Every pair that the rules look at: a real standard, something that is none, one that does not exist, the general one for a single asset, and for what it may never measure.
  const faults = async () => { const db = new Db(url, 1); try { return Object.fromEntries((await db.tx({ user: 'user_mei', org: 'studio' }, (tx) => tx.rows(`SELECT target_type||':'||target_id||' '||rubric_ref AS pair, fault FROM rubric_faults(
    ARRAY['asset','asset','asset','asset','asset','capability'],ARRAY['skill','skill','skill','skill','judgment','subtitle-check'],ARRAY[1,1,1,1,1,2],ARRAY['judgment@1','knowledge@1','nothing@1','a2a:general-review@1','a2a:general-review@1','a2a:general-review@1'])`))).map((r) => [r['pair'], r['fault']])) } finally { await db.close() } }
  const now = await faults(), before = await state(), general = 'asset:skill a2a:general-review@1'; assert.equal(now[general], undefined); for (const x of ['asset:judgment', 'capability:subtitle-check']) assert.ok(now[`${x} a2a:general-review@1`], x)
  await migrate(url, 'down', await from('042')); assert.deepEqual(await state(), before); assert.deepEqual(await query(url, `SELECT to_regclass('attention_told') AS t`), [{ t: null }])
  const old = await faults(); assert.ok(old[general], 'the old rule knows no such standard'); assert.deepEqual({ ...old, [general]: undefined }, { ...now, [general]: undefined }, 'and says the same as the new one of everything else')
  await migrate(url, 'up'); assert.deepEqual(await state(), before); assert.deepEqual(await faults(), now)
  // Work goes on, then somebody has to go back: the review stays on record and stops counting, and counts again afterwards.
  await query(url, `INSERT INTO reviews(org_id,review_id,target_type,target_id,target_rev,sample_digest,rubric_ref,reviewer_id,reviewer_kind,independent,holdout,verdict,reasons,cases) VALUES ('studio','r-general','asset','skill',1,'s3','a2a:general-review@1','user_zhou','human',true,true,'pass','x','[]')`)
  const used = await state(); await migrate(url, 'down', await from('043')); assert.deepEqual(await state(), used); assert.ok((await faults())[general]); await migrate(url, 'up'); assert.deepEqual([await state(), await faults()], [used, now])
})

test('going back before 022 or 023 opens nothing that was closed: a pause for checking stops it, and a resource whose own license ended is suspended', async () => {
  const url = await backup(), names = (await query(url, 'SELECT name FROM schema_migrations')).map((r) => r['name'] as string), from = (n: string) => names.filter((x) => x >= n).length
  await query(url, `INSERT INTO licenses(org_id,license_id,label,purposes,can_read,can_modify,can_download,can_export,valid_from,status,created_by) SELECT org_id,l,l,purposes,true,true,true,true,'2026-01-01',CASE l WHEN 'ended' THEN 'revoked' ELSE 'active' END,created_by FROM licenses, unnest('{ended,goes-on}'::text[]) l WHERE org_id='studio'`)
  for (const own of ['ended', 'goes-on']) await query(url, `INSERT INTO assets(org_id,asset_id,kind,maintainer_id) VALUES ('studio','voice-${own}','resource','user_mei');
    INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,export_allowed,payload,digest,applicability,status,verified_at) SELECT org_id,'voice-${own}',1,'resource','声音','user_lin','lin','org',license_id,license_id,true,'${JSON.stringify(complete.resource.payload)}','d',applicability,'verified',now() FROM asset_versions WHERE org_id='studio' AND asset_id='skill' AND revision=1;
    INSERT INTO asset_details(org_id,asset_id,revision,details) VALUES ('studio','voice-${own}',1,'${JSON.stringify({ ...complete.resource.details, rights_ref: own })}')`)
  const readable = async () => { const db = new Db(url, 1); try { return (await db.tx({ user: 'user_zhou', org: 'studio' }, (tx) => tx.rows(`SELECT asset_id FROM asset_access('user_zhou',true,'2026-12-24T08:00:00Z') WHERE can_read AND asset_id LIKE 'voice-%'`))).map((r) => r['asset_id']) } finally { await db.close() } }
  assert.deepEqual(await readable(), ['voice-goes-on'])
  await migrate(url, 'down', from('023')); assert.deepEqual(await readable(), ['voice-goes-on'])
  await query(url, `UPDATE orgs SET access_paused=true WHERE id='studio'`)
  await assert.rejects(migrate(url, 'down', 1), /down 022_access_pause: members and rights of studio are still being checked/)
  await query(url, `UPDATE orgs SET access_paused=false`); assert.deepEqual(await migrate(url, 'down', 1), ['022_access_pause'])
  await migrate(url, 'up'); assert.deepEqual(await readable(), ['voice-goes-on'])
})

test('040 is applied while people work: it never holds two tables, a long reader holds up nobody else for good, and what was broken off goes on', async () => {
  const url = await backup(), later = (await query(url, 'SELECT name FROM schema_migrations')).filter((r) => r.name >= '040').length
  const protectedTables = 'SELECT count(*)::int AS n FROM pg_class WHERE relnamespace=\'public\'::regnamespace AND relkind=\'r\' AND relrowsecurity', open = `${protectedTables} AND NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid=pg_class.oid AND polname='backup_read')`
  await migrate(url, 'down', later); assert.deepEqual(await query(url, open), await query(url, protectedTables))
  const [reader, other] = [new pg.Client({ connectionString: url }), new pg.Client({ connectionString: url })]; await reader.connect(); await other.connect()
  const waiting = async () => { while (!(await other.query(`SELECT 1 FROM pg_locks WHERE NOT granted AND relation='uses'::regclass AND mode='AccessExclusiveLock' AND database=(SELECT oid FROM pg_database WHERE datname=current_database())`)).rowCount) await new Promise((r) => setTimeout(r, 10)) }
  try {
    // As a large export does: one transaction that reads for a while, and then something it has not read yet.
    await reader.query('BEGIN'); await reader.query('SELECT 1 FROM uses'); const up = migrate(url, 'up').then((done) => ({ done }), (e: Error) => ({ e })); await waiting()
    const t = performance.now(); await reader.query('SELECT 1 FROM asset_versions'); assert(performance.now() - t < 500, 'a table it is done with, or has not come to, is free')
    await other.query('SELECT 1 FROM uses'); assert(performance.now() - t < 5000, 'whoever wants the same table waits only for a moment')
    await waiting(); await reader.query('COMMIT'); const r = await up; assert('done' in r, String('e' in r && r.e.message)); assert.equal(r.done.length, later)
    assert.equal((await query(url, open))[0]!['n'], 0)
    // Broken off half way: the tables that have it keep it, and the next run does the others.
    await migrate(url, 'down', later); await reader.query('BEGIN'); await reader.query('SELECT 1 FROM uses'); const cut = migrate(url, 'up').catch((e: Error) => e.message); await waiting()
    await query(url, `SELECT pg_terminate_backend(pid) FROM pg_locks WHERE NOT granted AND relation='uses'::regclass`); assert.match(String(await cut), /040_backup_read/); await reader.query('COMMIT')
    const left = (await query(url, open))[0]!['n']; assert(left > 0 && left < (await query(url, protectedTables))[0]!['n'], String(left))
    assert.equal((await migrate(url, 'up')).length, later); assert.equal((await query(url, open))[0]!['n'], 0)
  } finally { await reader.end(); await other.end() }
})

test('049 comes off again only while nobody has written to the team; the service can step down to a role that reads the one view, and without that it cannot speak for the team', async () => {
  const c = new pg.Client({ connectionString: adminUrl }); await c.connect(); const p = await likeProduction(c, adminUrl)
  const as = async (role: string, sql: string) => {
    const x = new pg.Client({ connectionString: p.login }); await x.connect()
    try { await x.query(`BEGIN; SET LOCAL ROLE ${role}; SELECT set_config('app.user','user_mei',true), set_config('app.org','studio',true)`); return (await x.query(sql)).rows } finally { await x.end() }
  }
  try {
    const db = new Db(p.login, 1); await seedDemo(db); await db.close(); const before = await readState(p.at(p.from))
    const steps = (await query(p.source, 'SELECT name FROM schema_migrations')).filter((r) => r.name >= '049').length
    await migrate(p.source, 'down', steps); await migrate(p.source, 'up'); assert.deepEqual(await readState(p.at(p.from)), before)
    await query(p.at(p.from), `INSERT INTO platform_reports(report_id,user_id,from_org,kind,text,client_kind,created_at) VALUES ('r1','user_mei','studio','problem','made up','codex',now())`)
    assert.deepEqual(await as('a2a_app', 'SELECT text FROM platform_reports'), [{ text: 'made up' }]); assert.deepEqual(await as('a2a_desk', 'SELECT text, needs FROM desk_reports'), [{ text: 'made up', needs: 'new' }])
    assert.deepEqual(await as('a2a_app', `SELECT pg_has_role('a2a_app','a2a_desk','SET') AS may, pg_has_role('a2a_app','a2a_desk','USAGE') AS has`), [{ may: true, has: false }])
    for (const t of ['platform_reports', 'platform_report_events', 'users', 'orgs']) await assert.rejects(as('a2a_desk', `SELECT 1 FROM ${t}`), /permission denied/, t)
    for (const q of ['SELECT 1 FROM desk_reports', `SELECT desk_answer('{r1}','declined')`]) await assert.rejects(as('a2a_app', q), /permission denied/, q)
    await assert.rejects(as('a2a_app', `INSERT INTO platform_report_events(report_id,what,at) VALUES ('r1','declined',now())`), /row-level security/)
    await assert.rejects(migrate(p.source, 'down', steps), /down 049_platform_feedback: people have written to the team here/)
    await query(p.at(p.from), 'DELETE FROM platform_reports'); assert.equal((await migrate(p.source, 'down', steps)).length, steps)
  } finally { await p.drop(); await c.end() }
})

test('a database that takes the connection and never answers is named, instead of waiting without a word', async () => {
  const silent = createServer(() => {}); await new Promise<void>((r) => silent.listen(0, '127.0.0.1', r))
  try {
    const url = `postgresql://someone:hidden-word@127.0.0.1:${(silent.address() as AddressInfo).port}/a2a`
    const r = spawnSync(process.execPath, ['scripts/migrate.ts', 'status'], { cwd: at(''), encoding: 'utf8', timeout: 20_000, env: { ...process.env, MIGRATE_DATABASE_URL: url, MIGRATE_CONNECT_MS: '500' } })
    assert.equal(r.status, 1, r.stderr); assert.match(r.stderr, /did not answer within 0\.5 seconds.*address allowed.*Nothing was changed/); assert.doesNotMatch(r.stdout + r.stderr, /hidden-word/)
  } finally { silent.close() }
})
