import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { rejects, world, type Session, type World } from '../harness.ts'
import { drainOutbox } from '#domain/worker.ts'
import { issueTicket, redeemDownload } from '#domain/downloads.ts'
import { exportJobs } from '#ops/exports.ts'
import { zip } from '#domain/exports/build.ts'
import { sha256 } from '#core/util.ts'
import { connect, deliver } from './business.kit.ts'
import { KINDS } from '#contracts/kinds.ts'
import { accept, arrangeRecords, complete, markVerified, share, submit } from './assets-fixtures.ts'
import { verifyExport } from '../../tools/verify-export.mjs'
import { startTestService } from '../../apps/service/testing.ts'

/** Closing a pool does not wait for the server, so dropping the database afterwards can reach a connection that is already going away. */
const at = (p: string) => fileURLToPath(new URL(`../../${p}`, import.meta.url))
const dir = mkdtempSync(join(tmpdir(), 'a2a-exports-')); after(() => { spawnSync('chmod', ['-R', 'u+w', dir]); rmSync(dir, { recursive: true, force: true }) })
let n = 0
const save = (b: Uint8Array) => { const p = join(dir, `${n++}.zip`); writeFileSync(p, b); return p }
const python = (b: Uint8Array) => { const r = spawnSync('python3', ['-B', at('reference/acceptance/verify_export.py'), save(b), 'studio'], { encoding: 'utf8' }); return { code: r.status, out: r.stdout.trim() } }
const json = (files: Map<string, Uint8Array>, name: string) => JSON.parse(Buffer.from(files.get(name)!).toString())
const lines = (files: Map<string, Uint8Array>, name: string) => Buffer.from(files.get(name)!).toString().split('\n').filter(Boolean).map((l) => JSON.parse(l))

/** The two synthetic batches of reference/fixtures/trial.json, arranged directly. */
async function batches(w: World, change: Record<string, Record<string, unknown>> = {}) {
  const trial = JSON.parse(readFileSync(at('reference/fixtures/trial.json'), 'utf8')).batches
  for (const b of trial) {
    const x = { currency: b.currency, synthetic: true, open: true, submitted: b.submitted, accepted: b.accepted, total_minor: b.total_fen, rework_min: b.rework_min, ...change[b.batch] } as Record<string, any>
    const [id, rev] = b.method.split('@')
    await w.sql(`INSERT INTO batches(org_id,source,batch_id,method_type,method_id,method_rev,currency,definition,market,cohort,window_days,detail_export_allowed,synthetic,digest,created_by) VALUES ('studio',$1,$2,'asset',$3,$4,$5,$6,$7,$8,$9,$10,$11,'d','user_mei')`,
      [b.source, b.batch, id, Number(rev), x['currency'], b.definition, b.market, b.cohort, b.window_days, x['open'], x['synthetic']])
    for (const m of ['submitted', 'accepted', 'total_minor', 'rework_min']) await w.sql(`INSERT INTO observations(org_id,source,batch_id,metric,revision,value,unit,digest,recorded_by) VALUES ('studio',$1,$2,$3,1,$4,'u','d','user_mei')`, [b.source, b.batch, m, x[m]])
  }
}
let f = 0
async function feedback(w: World, note: string, allowed: boolean, ref = 'skill', rev = 1) {
  const id = `fb${++f}`, conn = (await w.connect('zhou', 'codex')).principal.connectionId
  await w.sql(`INSERT INTO uses(org_id,use_id,ref_type,ref_id,ref_rev,user_id,connection_id,client_kind,task_alias,purpose) VALUES ('studio',$1,'asset',$2,$3,'user_zhou',$4,'codex','t','internal_production')`, [`use${id}`, ref, rev, conn])
  await w.sql(`INSERT INTO feedback(org_id,feedback_id,use_id,note,export_allowed,author_id) VALUES ('studio',$1,$2,$3,$4,'user_zhou')`, [id, `use${id}`, note, allowed])
}
async function asset(w: World, id: string, over: { title?: string; scope?: string; payload?: unknown; exportable?: boolean; license?: string; kind?: string; status?: string } = {}) {
  await w.sql(`INSERT INTO assets(org_id,asset_id,kind,maintainer_id) VALUES ('studio',$1,$2,'user_mei')`, [id, over.kind ?? 'knowledge'])
  await w.sql(`INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,export_allowed,payload,digest,status) VALUES ('studio',$1,1,$2,$3,'user_lin','lin',$4,$5,$5,$6,$7,'d',$8)`,
    [id, over.kind ?? 'knowledge', over.title ?? '标题', over.scope ?? 'org', over.license ?? 'studio-internal-demo', over.exportable ?? true, over.payload ?? { source: 's', valid_from: '2026-12-01', scope: 'x' }, over.status ?? 'verified'])
}
const owner = (w: World): Promise<Session> => w.session('mei', 'claude_code', 'studio')
const request = async (s: Session, scope: unknown = 'all'): Promise<string> => (await s.confirmed('request_export', { scope })).export_id
/** Queue, build and download as the owner would. */
async function exported(w: World, mei: Session, scope: unknown = 'all') {
  const id = await request(mei, scope); await drainOutbox(w.env)
  const status = await mei.call('export_status', { export_id: id })
  assert.equal(status.status, 'ready', JSON.stringify(status))
  const d = await redeemDownload(w.env, 'user_mei', (await issueTicket(w.env, 'user_mei', id)).ticket)
  return { id, status, body: d.body, ...verifyExport(d.body, 'studio', { receipt: status.package_digest }) }
}

test('[E01] an ordinary member asking for an export is refused and nothing is produced in the background', async () => {
  const w = await world()
  for (const [user, client] of [['zhou', 'codex'], ['lin', 'claude_code']] as const) await rejects((await w.session(user, client, 'studio')).call('request_export', { scope: 'all' }), 'FORBIDDEN')
  await rejects((await w.connect('mei', 'other', { singleOrg: 'studio' })).call('request_export', {}), 'UNTRUSTED_SESSION')
  await w.sql(`UPDATE memberships SET permissions='{member,maintainer}' WHERE org_id='studio' AND user_id='user_zhou'`)
  const zhou = await w.session('zhou', 'codex', 'studio')
  await rejects(zhou.call('request_export', {}), 'FORBIDDEN')
  for (const op of ['export_status', 'cancel_export']) await rejects(zhou.call(op, { export_id: 'x' }), 'FORBIDDEN')
  await rejects(zhou.call('list_exports'), 'FORBIDDEN')
  await drainOutbox(w.env)
  assert.deepEqual(await w.sql(`SELECT (SELECT count(*) FROM exports) AS exports, (SELECT count(*) FROM outbox WHERE topic LIKE 'export%') AS jobs, (SELECT count(*) FROM confirmations) AS confirmations`), [{ exports: 0, jobs: 0, confirmations: 0 }])
  assert.equal(w.objects.map.size, 0)
})

test('[E02] an owner completes a snapshot export: permitted versions and feedback, with correct counts and checksums', async () => {
  // Everything beyond the seeded versions gets there the way members put it there.
  const w = await world(), mei = await owner(w), lin = await w.session('lin', 'claude_code', 'studio'), zhou = await w.session('zhou', 'codex', 'studio')
  for (const b of JSON.parse(readFileSync(at('reference/fixtures/trial.json'), 'utf8')).batches) await mei.call('record_outcome', { source: b.source, batch: b.batch, method: `asset:${b.method}`, currency: b.currency, definition: b.definition, market: b.market, cohort: b.cohort,
    window: { days: b.window_days }, detail_export_allowed: true, synthetic: true, values: { submitted: b.submitted, accepted: b.accepted, total_minor: b.total_fen, rework_min: b.rework_min } })
  const say = async (note: string, export_allowed: boolean) => zhou.call('give_feedback', { use_id: (await zhou.call('report_use', { explicit: true, ref: 'asset:skill@1', purpose: 'internal_production', task_alias: '第七集检查' })).use_id, note, export_allowed })
  await say('相邻时误报\u2028第二行', true); await say('私人备注，不外传', false)
  // Another maintainer takes these in, so the exporting owner is not one of the few who may see the restricted one.
  await w.join('nora', 'studio', ['member', 'maintainer']); const nora = await w.session('nora', 'codex', 'studio')
  const add = async (title: string, more: object) => (await accept(nora, (await submit(lin, share('knowledge', { title, ...more }))).submission_id)).ref.split('@')[0] as string
  const closed = await add('绝密计划', { export_allowed: false }), hidden = await add('限定资料', { audience: 'restricted', reader_ids: ['user_lin'] })
  await mei.confirmed('record_review', { target: 'asset:skill@1', sample_digest: 'sample-one', rubric_ref: 'judgment@1', verdict: 'pass', hard_failure: false, blind: true, holdout: true, cases: [{ id: 'c1', result: 'pass' }], reasons: '梅的内部理由' })

  const c = await mei.call('request_export', { scope: 'all' })
  assert.equal(c.status, 'confirmation_required')
  assert.deepEqual(c.preview.included, { versions: 11, by_kind: { decision: 1, failure: 1, judgment: 1, knowledge: 1, learning: 1, outcome: 1, resource: 1, skill: 2, success: 1, workflow: 1 }, capabilities: 2, deliveries: 0, feedback: 1, reviews: 1, checkpoints: 0, batches: 2 })
  // The owner wrote skill@2 and nora has yet to check it: that opinions on it stay behind is said, whether or not there are any.
  assert.deepEqual(c.preview.excluded, { being_checked: 1, export_not_allowed: 1, feedback_private: 1, restricted: 1 })
  assert.equal(c.preview.evidence_status, 'complete')
  const absent = (text: string) => { for (const x of ['绝密', '限定资料', closed, hidden, '私人备注']) assert(!text.includes(x), x) }
  absent(JSON.stringify(c))
  assert.deepEqual((await mei.call('list_exports')).exports, [], 'nothing starts before the owner confirms')
  await mei.approve(c.intent_id)
  const { export_id } = await mei.call('request_export', {}, { intentId: c.intent_id })
  assert.equal((await mei.call('export_status', { export_id })).status, 'queued')
  const late = await add('快照之后的资料', {})                              // added after the snapshot
  await say('之后才写的反馈', true)
  await drainOutbox(w.env)

  const status = await mei.call('export_status', { export_id }), { ticket } = await issueTicket(w.env, 'user_mei', export_id), got = await redeemDownload(w.env, 'user_mei', ticket)
  assert.equal(status.status, 'ready'); assert.equal(got.package_digest, status.package_digest); assert.equal(sha256(got.body), status.package_digest)
  const { files, manifest, summary } = verifyExport(got.body, 'studio', { receipt: status.package_digest })
  assert.deepEqual([summary.versions, summary.capabilities, summary.feedback, summary.excluded, summary.evidence_status], [11, 2, 2, 4, 'complete'])
  assert.deepEqual(summary.costs.map((x) => x.minor_per_accepted), ['5000', '4500'])
  assert.deepEqual(python(got.body), { code: 0, out: 'PASS export consistency, versions: 11' }, 'the reference verifier agrees')
  const ref = verifyExport(readFileSync(at('reference/fixtures/studio-export.zip')), 'studio')
  for (const v of ref.manifest.versions) assert.deepEqual(json(files, v.path), json(ref.files, v.path))
  assert.deepEqual(Object.keys(ref.manifest).filter((k) => !(k in manifest)), [], 'every manifest field of the reference package is present')
  const { title: _, ...cap } = manifest.capabilities.find((x: any) => x.revision === 2)
  assert.deepEqual(cap, ref.manifest.capabilities[0])
  assert.deepEqual(lines(files, 'excluded.jsonl').map((e) => e.reason).sort(), ['being_checked', 'export_not_allowed', 'feedback_private', 'restricted'])
  assert.equal(lines(files, 'feedback.jsonl')[0].note, '相邻时误报\u2028第二行')
  absent(Buffer.from(got.body).toString()); assert(!Buffer.from(got.body).toString().includes(late))
  assert.doesNotMatch(Buffer.from(got.body).toString(), /之后才写|快照之后|内部理由|user_|GUILD/)
  assert.doesNotMatch(w.logs.join('\n') + JSON.stringify(await w.sql(`SELECT * FROM audit_log`)), /绝密|相邻时误报|assets\/|"ticket"/)
})

test('viewer figures, a leaked sample and the date of the next review go into the package as they stand', async () => {
  const w = await world(), mei = await owner(w)
  const [first, second] = JSON.parse(readFileSync(at('reference/fixtures/trial.json'), 'utf8')).batches, seen = (channel: string, numerator: number | null, denominator: number | null) => ({ metric: 'completion@1', channel, exposure: '推荐', numerator, denominator, source: 'channel-report' })
  for (const b of [first, second]) await mei.call('record_outcome', { source: b.source, batch: b.batch, method: `asset:${b.method}`, currency: b.currency, definition: b.definition, market: b.market, cohort: b.cohort, window: { days: b.window_days }, detail_export_allowed: true, synthetic: true,
    values: { submitted: b.submitted, accepted: b.accepted, total_minor: b.total_fen, rework_min: b.rework_min }, ...(b === first ? { observations: [seen('短视频', 420, 1000), seen('长视频', null, null)] } : {}) })
  for (const sample of ['known', 'kept']) await mei.confirmed('record_review', { target: 'asset:skill@1', sample_digest: sample, rubric_ref: 'judgment@1', verdict: 'pass', hard_failure: false, blind: true, holdout: true, cases: [{ id: 'c1', result: 'pass' }], reasons: '逐条核对' })
  await mei.confirmed('mark_sample_leaked', { sample_digest: 'known', reason: '题目被贴进了群里' })
  await mei.confirmed('approve_version', { ref: 'knowledge@1', reason: '每季核对', revalidate_at: '2027-06-01T00:00:00Z' })
  const { files, manifest, body } = await exported(w, mei), of = (id: string) => manifest.versions.find((v: any) => v.asset_id === id && v.revision === 1)
  assert.deepEqual(json(files, 'evidence.json').batches.map((b: any) => b.observations?.map((o: any) => [o.channel, o.numerator, o.denominator]).sort()), [[['短视频', 420, 1000], ['长视频', null, null]], undefined], 'unknown stays unknown')
  assert.deepEqual(lines(files, 'feedback.jsonl').filter((l) => l.verdict).map((l) => l.sample_leaked ?? false).sort(), [false, true])
  assert.equal(new Date(of('knowledge').revalidate_at).toISOString(), '2027-06-01T00:00:00.000Z'); assert.equal('revalidate_at' in of('skill'), false)
  assert.equal(python(body).code, 0, 'the reference verifier still accepts it')
})

test('[N24] a package whose amounts or batch revision were changed fails against the receipt the service gave, and restoring it gives back nothing', async () => {
  const w = await world(), mei = await owner(w); await batches(w)
  const { status, body } = await exported(w, mei), receipt: string = status.package_digest
  const cli = (tool: string, ...args: string[]) => { const r = spawnSync(process.execPath, [at(`tools/${tool}.mjs`), ...args], { encoding: 'utf8' }); return { code: r.status, out: r.stdout + r.stderr } }
  assert.equal(cli('verify-export', save(body), 'studio', '--receipt', receipt).code, 0, 'the untouched package matches what the service says')
  const edits: [string, (b: any) => void][] = [['amount', (b) => { b.total_fen += 1000 }], ['batch revision', (b) => { b.revision += 1 }], ['method version', (b) => { b.method = 'skill@1' }]]
  for (const [what, edit] of edits) {
    // Every checksum inside is made right again, as a careful forger would.
    const files = new Map([...verifyExport(body, 'studio').files].map(([k, v]) => [k, Buffer.from(v)])), evidence = json(files, 'evidence.json')
    edit(evidence.batches[1]); files.set('evidence.json', Buffer.from(JSON.stringify(evidence) + '\n')); files.delete('SHA256SUMS')
    files.set('SHA256SUMS', Buffer.from([...files].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, b]) => `${sha256(b)}  ${k}\n`).join('')))
    const path = save(await zip(files)), out = join(dir, `n24-${n}`)
    assert.equal(cli('verify-export', path, 'studio').code, 0, `${what}: consistent inside, so only the receipt can tell`)
    for (const args of [['verify-export', path, 'studio'], ['restore-export', path, 'studio', out]] as const) {
      const r = cli(args[0], ...args.slice(1), '--receipt', receipt)
      assert.equal(r.code, 1, what); assert.match(r.out, /RECEIPT_MISMATCH/)
    }
    assert.equal(existsSync(out), false, what)
  }
  // The service keeps answering with its own digest, and even the genuine package carries no person's access.
  assert.equal((await mei.call('export_status', { export_id: status.export_id })).package_digest, receipt)
  assert.doesNotMatch(Buffer.from(body).toString(), /user_|"permissions"|"connection|membership/)
})

test('the same snapshot gives the same bytes', async () => {
  const w = await world(), mei = await owner(w); await batches(w)
  const a = await exported(w, mei), b = await exported(w, mei)
  assert.equal(a.status.package_digest, b.status.package_digest)
})

test('[E03] access or license changes while queued stop the job, nothing can be downloaded, and the older package is void', async () => {
  const changes: [string, string, (w: World) => Promise<unknown>][] = [
    ['license revoked', 'rights_changed', (w) => w.sql(`UPDATE licenses SET status='revoked' WHERE org_id='studio'`)],
    ['license reaches its end', 'rights_changed', (w) => w.sql(`UPDATE licenses SET valid_until=$1 WHERE org_id='studio'`, [w.clock])],
    ['export permission withdrawn', 'rights_changed', (w) => w.sql(`UPDATE licenses SET can_export=false WHERE org_id='studio'`)],
    ['any narrowing recorded by epoch', 'rights_changed', (w) => w.sql(`UPDATE orgs SET rights_epoch=rights_epoch+1 WHERE id='studio'`)],
    ['owner removed', 'requester_access_changed', (w) => w.sql(`UPDATE memberships SET status='removed', epoch=epoch+1 WHERE org_id='studio' AND user_id='user_mei'`)],
    ['owner left and returned', 'requester_access_changed', (w) => w.sql(`UPDATE memberships SET epoch=epoch+1 WHERE org_id='studio' AND user_id='user_mei'`)],
    ['no longer an owner', 'requester_access_changed', (w) => w.sql(`UPDATE memberships SET permissions='{member}' WHERE org_id='studio' AND user_id='user_mei'`)],
    ['client disconnected', 'connection_revoked', (w) => w.sql(`UPDATE connections SET status='revoked', epoch=epoch+1 WHERE user_id='user_mei'`)],
  ]
  const w = await world()
  await w.join('nora', 'studio', ['member', 'maintainer', 'owner'])
  for (const [what, reason, change] of changes) {
    const mei = await owner(w), old = await exported(w, mei), queued = await request(mei), size = w.objects.map.size
    await change(w)
    await drainOutbox(w.env)
    const [row] = await w.sql('SELECT status, block_reason, object_key, package_digest FROM exports WHERE export_id=$1', [queued])
    assert.deepEqual(row, { status: 'blocked', block_reason: reason, object_key: null, package_digest: null }, what)
    assert.equal(w.objects.map.size, size, `${what}: no file written`)
    const nora = await w.session('nora', 'codex', 'studio')
    assert.equal((await nora.call('export_status', { export_id: old.id })).status, 'blocked', `${what}: the older package is void`)
    for (const id of [queued, old.id]) await assert.rejects(issueTicket(w.env, 'user_mei', id), (e: any) => ['CONFLICT', 'NOT_FOUND'].includes(e.code), what)
    assert.equal((await w.sql(`SELECT count(*) AS n FROM audit_log WHERE action='export.blocked' AND object_ref=$1`, [queued]))[0].n, 1)
    await w.sql(`UPDATE licenses SET status='active', valid_until=NULL, can_export=true WHERE org_id='studio'`)
    await w.sql(`UPDATE memberships SET status='active', permissions='{member,maintainer,owner}' WHERE org_id='studio' AND user_id='user_mei'`)
    await w.sql(`UPDATE exports SET status='blocked' WHERE status='ready'`)      // keep under the live limit
  }
})

test('[E03] the same through the operations people use: each change stops the queued job, and neither a held ticket nor the page gives out the older package', async () => {
  const license = (change: object) => (s: Session) => s.call('manage_license', { license_id: 'studio-internal-demo', ...change }), member = { user_id: 'user_mei' }
  const changes: [string, string, (nora: Session, mei: Session) => Promise<unknown>][] = [
    ['license revoked', 'rights_changed', license({ action: 'revoke' })], ['license no longer allows export', 'rights_changed', license({ action: 'update', can_export: false })],
    ['no longer an owner', 'requester_access_changed', (nora) => nora.confirmed('set_member_permissions', { ...member, permissions: ['member', 'maintainer'] })], ['removed', 'requester_access_changed', (nora) => nora.confirmed('remove_member', member)],
    ['left', 'requester_access_changed', (_n, mei) => mei.confirmed('leave_org', { org_id: 'studio' })], ['client disconnected', 'connection_revoked', (_n, mei) => mei.call('revoke_connection', { connection_id: mei.principal.connectionId })],
  ]
  for (const [what, reason, change] of changes) {
    const w = await world(); await w.join('nora', 'studio', ['member', 'maintainer', 'owner'])
    const mei = await owner(w), nora = await w.session('nora', 'codex', 'studio'), old = await exported(w, mei), { ticket } = await issueTicket(w.env, 'user_mei', old.id), queued = await request(mei)
    await change(nora, mei); await drainOutbox(w.env)
    const seen = async (id: string) => { const s = await nora.call('export_status', { export_id: id }); return [s.status, s.reason] }
    assert.deepEqual([await seen(queued), await seen(old.id)], [['blocked', reason], ['blocked', reason]], what)
    await assert.rejects(redeemDownload(w.env, 'user_mei', ticket), (e: any) => ['CONFLICT', 'NOT_FOUND'].includes(e.code), what)
    for (const id of [queued, old.id]) await assert.rejects(issueTicket(w.env, 'user_mei', id), (e: any) => ['CONFLICT', 'NOT_FOUND'].includes(e.code), what)
    assert.equal(w.objects.map.has(`studio/exports/${queued}.zip`), false, `${what}: the stopped job wrote nothing`)
  }
})

test('[E04] after a package is ready, narrowed rights or a second redemption are refused at the download', async (t) => {
  const w = await world(), mei = await owner(w)
  const first = await exported(w, mei)
  const { ticket } = await issueTicket(w.env, 'user_mei', first.id)
  await rejects(redeemDownload(w.env, 'user_zhou', ticket), 'NOT_FOUND')         // someone else's ticket is not used up
  const race = await Promise.allSettled([1, 2, 3, 4].map(() => redeemDownload(w.env, 'user_mei', ticket)))
  assert.equal(race.filter((r) => r.status === 'fulfilled').length, 1, 'exactly one of four simultaneous attempts succeeds')
  await rejects(redeemDownload(w.env, 'user_mei', ticket), 'CONFLICT')
  await rejects(redeemDownload(w.env, 'user_mei', 'made-up'), 'NOT_FOUND')
  await rejects(issueTicket(w.env, 'user_lin', first.id), 'NOT_FOUND')
  const late = await issueTicket(w.env, 'user_mei', first.id)
  w.advance(6); await rejects(redeemDownload(w.env, 'user_mei', late.ticket), 'CONFLICT'); w.advance(-6)
  const replaced = await issueTicket(w.env, 'user_mei', first.id); await issueTicket(w.env, 'user_mei', first.id)
  await rejects(redeemDownload(w.env, 'user_mei', replaced.ticket), 'NOT_FOUND')
  assert.equal((await w.sql(`SELECT count(*) AS n FROM download_tickets WHERE ticket_hash=$1`, [ticket]))[0].n, 0, 'only the hash is stored')

  // On the real page: the button works while the rights stand, and not after the owner has withdrawn the export permission.
  const s = await startTestService(w); t.after(() => s.close())
  const b = s.browser('mei'), open = async () => b.signedIn(await b.open(`/exports/${first.id}`), 'mei'), page = await open()
  assert.equal((await b.submit(page, {})).status, 200)
  assert.equal((await b.submit(page, {})).status, 409, 'the same page a second time')
  const held = await open(); assert.match(held.text, /name="ticket"/)
  await mei.call('manage_license', { action: 'update', license_id: 'studio-internal-demo', can_export: false })
  const refused = await b.submit(held, {}), again = await open()
  assert.deepEqual([refused.status, refused.headers.get('content-disposition'), again.status], [409, null, 409]); assert.doesNotMatch(again.text, /name="ticket"/)
  assert.equal(w.objects.map.size, 0, 'the file is gone')
  assert.deepEqual(await w.sql('SELECT status, block_reason FROM exports'), [{ status: 'blocked', block_reason: 'rights_changed' }])
  await mei.confirmed('manage_license', { action: 'update', license_id: 'studio-internal-demo', can_export: true })
  await rejects(issueTicket(w.env, 'user_mei', first.id), 'CONFLICT')            // withdrawn for good

  const second = await exported(w, mei), t2 = await issueTicket(w.env, 'user_mei', second.id)
  await w.join('nora', 'studio', ['member', 'maintainer', 'owner'])
  await (await w.session('nora', 'codex', 'studio')).confirmed('remove_member', { user_id: 'user_mei' })
  await rejects(redeemDownload(w.env, 'user_mei', t2.ticket), 'CONFLICT')
  await rejects(issueTicket(w.env, 'user_mei', second.id), 'NOT_FOUND')
})

test('[E06] a private draft or another organization\'s marker in the package fails the content check, stops release and is recorded', async () => {
  const w = await world(), mei = await owner(w), secret = '字幕草稿 LOCAL-DRAFT-ONLY'
  const poison: [string, string, () => Promise<unknown>, () => Promise<unknown>][] = [
    ['draft-note@1', 'local_draft', () => asset(w, 'draft-note', { title: secret }), () => w.sql(`UPDATE asset_versions SET export_allowed=false WHERE asset_id='draft-note'`)],
    ['from-guild@1', 'foreign_org_marker', () => asset(w, 'from-guild', { payload: { source: '协会旧规则 GUILD-ONLY', valid_from: '2026-12-01', scope: 'x' } }), () => w.sql(`UPDATE asset_versions SET export_allowed=false WHERE asset_id='from-guild'`)],
    ['skill@1', 'foreign_org_marker', () => feedback(w, '粘贴的记录 {"org": "guild"}', true), async () => {}],
  ]
  for (const [ref, rule, add, remove] of poison) {
    await add()
    const c = await mei.call('request_export', {}); assert.equal(c.preview.content_problems, 1)
    await mei.approve(c.intent_id); const { export_id } = await mei.call('request_export', {}, { intentId: c.intent_id })
    await drainOutbox(w.env)
    const s = await mei.call('export_status', { export_id })
    assert.deepEqual([s.status, s.reason, s.problems], ['blocked', 'content_check_failed', [{ ref, rules: [rule] }]])
    assert.equal(w.objects.map.size, 0)
    await rejects(issueTicket(w.env, 'user_mei', export_id), 'CONFLICT')
    const events = await w.sql(`SELECT object_ref, detail FROM audit_log WHERE action='export.content_blocked' AND detail->>'export_id'=$1`, [export_id])
    assert.deepEqual(events, [{ object_ref: ref, detail: { export_id, rules: [rule] } }])
    await remove()
  }
  assert.doesNotMatch(w.logs.join('\n') + JSON.stringify(await w.sql('SELECT * FROM audit_log')), /字幕草稿|协会旧规则|粘贴的记录/)
  await w.sql('ALTER TABLE feedback DISABLE TRIGGER ALL'); await w.sql('DELETE FROM feedback')
  await asset(w, 'plain', { title: 'READ-ONLY 与 STUDIO-ONLY 不是其他组织的标记' })
  await exported(w, mei)                                   // clean again, so it goes out
})

test('[A08] when a dependency\'s license ends, distribution stops and the old package that contains it cannot be downloaded', async () => {
  const w = await world(), mei = await owner(w), zhou = await w.session('zhou', 'codex', 'studio')
  await w.sql(`INSERT INTO licenses(org_id,license_id,label,can_read,can_download,can_export,valid_from,valid_until,created_by) VALUES ('studio','short','short',true,true,true,'2026-12-01','2026-12-24T12:00:00Z','user_mei')`)
  await asset(w, 'glossary', { license: 'short' })
  await w.sql(`INSERT INTO links(org_id,link_id,src_type,src_id,src_rev,dst_type,dst_id,dst_rev,relation,requirement,basis,created_by) VALUES ('studio','lx','capability','subtitle-check',1,'asset','glossary',1,'depends_on','required','t','user_mei')`)
  const distributed = async () => ({
    version: await zhou.call('get_version', { ref: 'glossary@1' }).then((v) => v.usable, (e) => e.code), found: (await zhou.call('search_assets', { ref: 'glossary@1' })).items.length,
    capability: await zhou.call('get_capability', { capability_id: 'subtitle-check', revision: 1 }).then((c) => c.items.some((i: any) => i.available), (e) => e.code),
  })
  const e = await exported(w, mei), { ticket } = await issueTicket(w.env, 'user_mei', e.id)
  assert.deepEqual(await distributed(), { version: true, found: 1, capability: true })
  assert.ok((await zhou.call('request_download', { ref: 'glossary@1' })).content.length > 0)
  assert(e.manifest.capabilities.some((c: any) => c.revision === 1 && c.required.includes('glossary@1')))
  w.advance(4 * 60)                                        // nothing is written: the license simply ends
  const after = await distributed()
  await rejects(zhou.call('request_download', { ref: 'glossary@1' }), 'NOT_FOUND')
  assert.deepEqual([after.version, after.found], ['NOT_FOUND', 0]); assert([false, 'NOT_FOUND'].includes(after.capability), String(after.capability))
  assert.deepEqual([(await mei.call('export_status', { export_id: e.id })).status, (await mei.call('export_status', { export_id: e.id })).reason], ['blocked', 'rights_changed'])
  await rejects(redeemDownload(w.env, 'user_mei', ticket), 'CONFLICT')
  await rejects(issueTicket(w.env, 'user_mei', e.id), 'CONFLICT')
  const next = await exported(w, mei)
  assert.deepEqual(next.manifest.capabilities.map((c: any) => c.revision), [2], 'the capability that needs it is left out')
  assert.equal(next.status.contents.excluded.license_expired, 1)
})

test('[K05][D09] when a required resource expires it is no longer recommended or served, the old package is void, and another organization learns nothing', async () => {
  const w = await world(); w.clock = new Date('2027-04-30T20:00:00Z')
  await w.join('ana', 'studio', ['member', 'maintainer'])
  const mei = await owner(w), ana = await w.session('ana', 'claude_code', 'studio'), zhou = await w.session('zhou', 'codex', 'studio', await w.connect('zhou', 'codex', { autoLookup: true })), terms = { task_kinds: ['subtitle_check'], languages: ['zh'], markets: ['demo'] }
  // A version that cannot do without resource@1, reviewed by someone who wrote none of it and made the default.
  await mei.confirmed('set_org_controls', { auto_suggest: true })
  const { env_id } = await mei.call('report_model_version', { provider: 'p', model: 'm', model_revision: 'r1', client: 'codex', client_version: '1', tools_digest: sha256('t'), config_digest: sha256('c'), confidence: 'reported' })
  const { ref } = await mei.call('publish_capability_version', { capability_id: 'subtitle-check', base_revision: 2, title: '字幕边界检查', scope: '单轨', applicability: terms, required: ['knowledge@1', 'skill@1', 'workflow@1', 'judgment@1', 'resource@1'] })
  assert.equal(ref, 'subtitle-check@3')
  await ana.confirmed('record_review', { target: `capability:${ref}`, env_id, sample_digest: 'holdout-1', rubric_ref: 'judgment@1', verdict: 'pass', hard_failure: false, blind: true, holdout: true, cases: [{ id: 'c1', result: 'pass' }], reasons: '新片段逐条核对，可用。' })
  await mei.confirmed('set_default', { capability_id: 'subtitle-check', task_scope: 'subtitle_check', env_id, action: 'promote', to_revision: 3, expected_generation: 0, reason: '独立复验已通过' })
  const task = { task_kind: 'subtitle_check', language: 'zh', market: 'demo', env_id }
  const recommended = async () => (await zhou.call('get_capability', { capability_id: 'subtitle-check', ...task }).then((c) => c.items, () => [])).some((i: any) => i.recommendation.recommended)
  const suggested = async () => JSON.stringify(await zhou.call('suggest_assets', task))
  assert.equal(await recommended(), true); assert.match(await suggested(), /resource@1|subtitle-check@3/)
  const e = await exported(w, mei), { ticket } = await issueTicket(w.env, 'user_mei', e.id)

  w.advance(5 * 60)                                        // resource@1 ended at midnight UTC
  assert.equal(await recommended(), false); assert.doesNotMatch(await suggested(), /resource@1|subtitle-check@3/)
  await rejects(zhou.call('get_version', { ref: 'resource@1' }), 'NOT_FOUND')
  assert.equal((await mei.call('export_status', { export_id: e.id })).status, 'blocked')
  // Same person, now working for the other organization, with the old link and the old download in hand.
  await w.sql(`INSERT INTO memberships(org_id,user_id,alias,permissions) VALUES ('guild','user_mei','mei','{member,maintainer,owner}')`)
  const guild = await w.session('mei', 'claude_code', 'guild')
  await rejects(guild.call('get_version', { ref: 'resource@1' }), 'NOT_FOUND')
  for (const op of ['export_status', 'cancel_export']) assert.deepEqual((await rejects(guild.call(op, { export_id: e.id }), 'NOT_FOUND')).message, (await rejects(guild.call(op, { export_id: 'never-existed' }), 'NOT_FOUND')).message)
  assert.deepEqual((await guild.call('list_exports')).exports, [])
  assert.doesNotMatch(JSON.stringify(await guild.call('search_assets', { query: '资源' })), /resource@1|studio/)
  const err = await rejects(redeemDownload(w.env, 'user_mei', ticket), 'CONFLICT')
  assert.doesNotMatch(err.message + JSON.stringify(err.details ?? {}), /studio|工作室|resource/)
  await rejects(issueTicket(w.env, 'user_mei', e.id), 'CONFLICT')
})

test('[N23] figures may leave but their detail may not: marked as not recomputable, without the source and without zeros', async () => {
  const w = await world(), mei = await owner(w)
  const said = (id: 'A' | 'B', over: object = {}) => ({ source: `synthetic-ledger-${id}`, batch: `demo-${id}`, method: `asset:skill@${id === 'A' ? 1 : 2}`, currency: 'CNY', definition: 'v1', market: 'demo', cohort: 'zh', window: { days: 7 }, synthetic: true, detail_export_allowed: id === 'A',
    values: id === 'A' ? { submitted: 20, accepted: 16, total_minor: 80000, rework_min: 240 } : { submitted: 20, accepted: 18, total_minor: 81000, rework_min: 150 }, ...over })
  for (const id of ['A', 'B'] as const) await mei.call('record_outcome', said(id))
  await feedback(w, '见 synthetic-ledger-B 的明细', true)
  const c = await mei.call('request_export', {})
  assert.deepEqual([c.preview.evidence_status, c.preview.included.batches, c.preview.withheld_batches], ['partial', 1, 1])
  const { body, files, summary } = await exported(w, mei), evidence = json(files, 'evidence.json')
  assert.equal(summary.evidence_status, 'partial')
  assert.deepEqual(evidence.withheld, [{ id: 'withheld-01', org: 'studio', recomputable: false, reason: 'detail_restricted', metric: { name: 'cost_per_accepted', currency: 'CNY', minor_per_accepted: 4500, rounded: true } }])
  assert.deepEqual(evidence.batches.map((b: any) => b.batch), ['demo-A'])
  assert.doesNotMatch(Buffer.from(body).toString() + JSON.stringify(c), /ledger-B|demo-B|81000/)
  assert.deepEqual(lines(files, 'excluded.jsonl').filter((e) => e.reason === 'evidence_restricted').map((e) => e.type), ['feedback', 'version'])
  // Closing the detail later voids a package that contains it.
  const open = await exported(w, mei), { ticket } = await issueTicket(w.env, 'user_mei', open.id)
  await mei.call('record_outcome', said('A', { revision: 2, detail_export_allowed: false }))
  await rejects(redeemDownload(w.env, 'user_mei', ticket), 'CONFLICT')
  const none = await exported(w, mei)
  assert.equal(none.summary.evidence_status, 'unavailable')
  assert.doesNotMatch(Buffer.from(none.body).toString(), /ledger-A|demo-A|80000/)
})

test('unknown figures, real data and other currencies are stated as they are', async () => {
  const w = await world(), mei = await owner(w)
  await batches(w, { 'demo-A': { accepted: null, synthetic: false }, 'demo-B': { currency: 'USD', synthetic: false, accepted: 0 } })
  await w.sql(`INSERT INTO observations(org_id,source,batch_id,metric,revision,value,unit,supersedes,digest,recorded_by) VALUES ('studio','synthetic-ledger-B','demo-B','total_minor',2,81500,'u',1,'d2','user_mei')`)
  const { files, summary } = await exported(w, mei), evidence = json(files, 'evidence.json')
  assert.equal(evidence.synthetic, false)
  assert.deepEqual(evidence.withheld, [{ id: 'withheld-01', org: 'studio', source: 'synthetic-ledger-A', batch: 'demo-A', recomputable: false, reason: 'value_unknown', missing: ['accepted'] }])
  assert.equal(evidence.batches[0].total_minor, 81500, 'the latest correction'); assert.equal('total_fen' in evidence.batches[0], false)
  assert.deepEqual(summary.costs, [{ source: 'synthetic-ledger-B', batch: 'demo-B', currency: 'USD', minor_per_accepted: null }])
  // With no recorded batch at all, the result says so instead of claiming to be complete.
  const w2 = await world(), bare = await exported(w2, await owner(w2))
  assert.equal(bare.summary.evidence_status, 'unavailable')
  assert.deepEqual(json(bare.files, 'evidence.json').withheld, [{ id: 'withheld-01', org: 'studio', ref: 'outcome@1', recomputable: false, reason: 'not_recorded' }])
})

test('figures recorded through the ordinary operation, and corrected there, are the ones exported', async () => {
  const w = await world(), mei = await owner(w)
  const said = { source: 'synthetic-ledger-B', batch: 'demo-B', method: 'asset:skill@2', currency: 'CNY', definition: 'v1', market: 'demo', cohort: 'zh', window: { days: 7 }, detail_export_allowed: true, synthetic: true }
  await mei.call('record_outcome', { ...said, values: { submitted: 20, accepted: 18, total_minor: 80000, rework_min: 150 } })
  await mei.call('record_outcome', { ...said, revision: 2, values: { submitted: 20, accepted: 18, total_minor: 81000, rework_min: 150 } })
  const e = await exported(w, mei)
  assert.deepEqual([e.summary.evidence_status, e.summary.costs.map((c) => c.minor_per_accepted)], ['complete', ['4500']])
  assert.equal(python(e.body).code, 0)
  // Closing the detail through the same operation voids the package.
  await mei.call('record_outcome', { ...said, revision: 3, detail_export_allowed: false, values: { submitted: 20, accepted: 18, total_minor: 81000, rework_min: 150 } })
  assert.equal((await mei.call('export_status', { export_id: e.id })).status, 'blocked')
})

test('of every kind only what may leave does: what its license keeps here and what is for some people only stays, counted and not named', async () => {
  const w = await world(), mei = await owner(w); await arrangeRecords(w); await w.sql('UPDATE batches SET detail_export_allowed=true')
  await w.sql(`INSERT INTO licenses(org_id,license_id,label,purposes,can_read,can_modify,can_download,can_export,valid_from,created_by) VALUES ('studio','stays-here','stays-here','{internal_production,internal_review}',true,true,true,false,'2026-12-01T00:00:00Z','user_mei')`)
  for (const kind of KINDS) for (const [id, over] of [['free', {}], ['kept', { license: 'stays-here' }], ['few', { scope: 'restricted' }]] as const) await asset(w, `${id}-${kind}`, { kind, title: `${id.toUpperCase()}-SEAL ${kind}`, payload: complete[kind].payload, ...over })
  for (const kind of KINDS) {
    const { preview } = await mei.call('request_export', { scope: { kinds: [kind] } }), n = (await w.sql(`SELECT count(*)::int AS n FROM asset_versions WHERE org_id='studio' AND kind=$1 AND status<>'draft' AND asset_id NOT LIKE 'kept-%' AND asset_id NOT LIKE 'few-%'`, [kind]))[0]!['n']
    assert.equal(preview.included.versions, n, kind); assert.deepEqual([preview.excluded.license_denies_export, preview.excluded.restricted], [1, 1], `${kind}: ${JSON.stringify(preview.excluded)}`)
    // Asking for the one version does not get around it either.
    await rejects(mei.call('request_download', { ref: `few-${kind}@1` }), 'NOT_FOUND')
  }
  const { files, manifest, status } = await exported(w, mei), inside = manifest.versions.map((v: any) => `${v.asset_id}@${v.revision}`), all = [...files.values()].map((b) => Buffer.from(b as Uint8Array).toString()).join('\n')
  for (const kind of KINDS) assert.ok(inside.includes(`free-${kind}@1`) && !inside.includes(`kept-${kind}@1`) && !inside.includes(`few-${kind}@1`), kind)
  assert.deepEqual([status.contents.excluded.license_denies_export, status.contents.excluded.restricted], [KINDS.length, KINDS.length])
  assert.match(all, /FREE-SEAL/); assert.doesNotMatch(all, /KEPT-SEAL|FEW-SEAL|kept-|few-/)
})

test('a capability missing any reference is left out while its permitted parts stay', async () => {
  const w = await world(), mei = await owner(w); await batches(w)
  await w.sql(`UPDATE asset_versions SET export_allowed=false WHERE asset_id='resource'`)
  const all = await exported(w, mei)
  assert.deepEqual([all.summary.versions, all.summary.capabilities], [10, 0])
  assert.deepEqual(all.status.contents.excluded, { export_not_allowed: 1, reference_not_exported: 2 })
  const some = await exported(w, mei, { kinds: ['skill', 'workflow'], exclude: ['skill@1'] })
  assert.deepEqual(some.manifest.versions.map((v: any) => v.path), ['assets/skill/2.json', 'assets/workflow/1.json'])
  assert.equal(some.manifest.scope, 'kinds:skill,workflow;with_owner_exclusions')
  // An item that spells out a version the owner may not see stays behind too.
  await asset(w, 'sealed', { scope: 'restricted' }); await asset(w, 'gossip', { payload: { source: '参见 sealed@1', valid_from: '2026-12-01', scope: 'x' } })
  const third = await exported(w, mei)
  assert.equal(third.status.contents.excluded.mentions_restricted, 1); assert.doesNotMatch(Buffer.from(third.body).toString(), /sealed/)
})

test('expiry, cancelling, pausing and listing', async () => {
  const w = await world(), mei = await owner(w), a = await exported(w, mei), { ticket } = await issueTicket(w.env, 'user_mei', a.id)
  const b = await request(mei); await mei.call('cancel_export', { export_id: b }); await drainOutbox(w.env)
  assert.deepEqual([(await mei.call('export_status', { export_id: b })).reason, w.objects.map.size], ['cancelled', 1])
  await w.sql(`UPDATE orgs SET exports_paused=true WHERE id='studio'`)
  await rejects(mei.call('request_export', {}), 'UNAVAILABLE'); await rejects(redeemDownload(w.env, 'user_mei', ticket), 'UNAVAILABLE')
  await w.sql(`UPDATE orgs SET exports_paused=false WHERE id='studio'`)
  assert.equal((await redeemDownload(w.env, 'user_mei', ticket)).package_digest, a.status.package_digest, 'a pause neither voids the package nor uses the ticket')
  const page = await mei.raw('list_exports', { limit: 1 }), rest = await mei.raw('list_exports', { limit: 1, cursor: page.next_cursor })
  assert.deepEqual([...page.data.exports, ...rest.data.exports].map((x: any) => x.export_id).sort(), [a.id, b].sort()); assert.equal(rest.next_cursor, undefined)

  await w.sql(`UPDATE outbox SET next_at=now() WHERE topic='export.expire'`)
  await drainOutbox(w.env)
  assert.equal((await mei.call('export_status', { export_id: a.id })).status, 'ready', 'an early job does not expire anything')
  w.advance(24 * 60)
  await rejects(issueTicket(w.env, 'user_mei', a.id), 'CONFLICT')
  await w.sql(`UPDATE outbox SET next_at=now() WHERE topic='export.expire'`)
  await drainOutbox(w.env)
  assert.equal(w.objects.map.size, 0)
  assert.deepEqual(await w.sql(`SELECT status, frozen FROM exports WHERE export_id=$1`, [a.id]), [{ status: 'expired', frozen: {} }])
  assert.equal((await w.sql('SELECT count(*) AS n FROM download_tickets'))[0].n, 0)
  assert.equal(typeof exportJobs['export.expire'], 'function')
})

test('a storage failure keeps the ticket, a damaged file is never handed out, and a failed build is retried', async () => {
  const w = await world(), mei = await owner(w), put = w.objects.put
  const id = await request(mei)
  w.objects.put = async () => { throw Object.assign(new Error('down'), { code: 'STORE_DOWN' }) }
  await drainOutbox(w.env)
  assert.equal((await mei.call('export_status', { export_id: id })).status, 'building')
  w.objects.put = put; await w.sql(`UPDATE outbox SET next_at=now() WHERE topic='export.build'`); await drainOutbox(w.env)
  assert.equal((await mei.call('export_status', { export_id: id })).status, 'ready')
  const { ticket } = await issueTicket(w.env, 'user_mei', id), key = `studio/exports/${id}.zip`, body = w.objects.map.get(key)!
  w.objects.map.set(key, body.slice(0, -1)); await rejects(redeemDownload(w.env, 'user_mei', ticket), 'UNAVAILABLE')
  w.objects.map.set(key, body); assert.equal((await redeemDownload(w.env, 'user_mei', ticket)).body.length, body.length)
})

test('[T12] with the service unreachable, the package alone is verified and rebuilt into its permitted versions and index', async (t) => {
  const w = await world(), mei = await owner(w); await batches(w)
  const e = await exported(w, mei), path = save(e.body), out = join(dir, 'rebuilt')
  // A network namespace of its own: no route anywhere, not even to this machine's database.
  const offline = (...cmd: string[]) => spawnSync('unshare', ['-rn', ...cmd], { env: { PATH: process.env['PATH'] }, encoding: 'utf8' })
  if (offline('true').status !== 0) return t.skip('this machine does not allow network namespaces, so being offline cannot be proven here')
  assert.equal(offline(process.execPath, '-e', `require('net').connect(${new URL(w.url).port},'127.0.0.1').on('connect',()=>process.exit(0)).on('error',()=>process.exit(7))`).status, 7, 'the original service cannot be reached')
  const r = offline(process.execPath, at('tools/restore-export.mjs'), path, 'studio', out, '--receipt', e.status.package_digest)
  assert.equal(r.status, 0, r.stderr)
  const index = JSON.parse(readFileSync(join(out, 'INDEX.json'), 'utf8'))
  assert.deepEqual(index.capability_index.map((c: any) => [c.ref, c.required.map((x: any) => x.ref)]), e.manifest.capabilities.map((c: any) => [`${c.id}@${c.revision}`, c.required]))
  assert.deepEqual([index.capability_index.length, index.version_index.length, index.receipt], [2, 11, 'matched'])
  for (const v of index.version_index) assert.equal(sha256(readFileSync(join(out, v.path))), v.digest)
  for (const c of index.capability_index) for (const x of [...c.required, ...c.evidence, ...c.optional]) assert(existsSync(join(out, x.path)))
  assert.deepEqual(index.costs.map((c: any) => c.minor_per_accepted), ['5000', '4500'])
  assert.doesNotMatch(readFileSync(join(out, 'INDEX.json'), 'utf8') + Buffer.from(e.body).toString(), /user_mei|@demo\.invalid|token|epoch|"permissions":\s*\{/)
})

test('[N22] a package this service made: taking out the permitted batch detail and rewriting every checksum no longer verifies', async () => {
  const w = await world(), mei = await owner(w); await batches(w)
  const e = await exported(w, mei); assert.deepEqual([e.manifest.evidence_status, e.manifest.batch_count], ['complete', 2])
  const without = (keep: number[], count: number) => {
    const f = new Map([...e.files].map(([k, v]) => [k, Buffer.from(v)])), put = (k: string, v: unknown) => f.set(k, Buffer.from(JSON.stringify(v) + '\n')), evidence = json(e.files, 'evidence.json')
    put('evidence.json', { ...evidence, batches: evidence.batches.filter((_: unknown, i: number) => keep.includes(i)) }); put('manifest.json', { ...json(e.files, 'manifest.json'), batch_count: count })
    f.delete('SHA256SUMS')
    return zip(f.set('SHA256SUMS', Buffer.from([...f].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, b]) => `${sha256(b)}  ${k}\n`).join(''))))
  }
  const code = async (b: Promise<Buffer>, opts = {}) => { try { verifyExport(await b, 'studio', opts); return 'passed' } catch (x) { return (x as { code: string }).code } }
  assert.equal(await code(without([0, 1], 2)), 'passed', 'rewriting alone is not what is refused')
  for (const keep of [[0], [1], []]) { assert.equal(await code(without(keep, 2)), 'BAD_COUNT'); assert.equal(python(await without(keep, 2)).code, 1) }
  assert.equal(await code(without([], 0)), 'EVIDENCE_INCOMPLETE')
  const cited = json(e.files, 'evidence.json').batches.findIndex((b: any) => b.batch === 'demo-B')
  assert.equal(await code(without([1 - cited], 1)), 'EVIDENCE_INCOMPLETE')
  assert.equal(await code(without([cited], 1), { receipt: e.status.package_digest }), 'RECEIPT_MISMATCH', 'a batch no result cites is only missed by the trusted receipt')
})

test('only what the owner previewed leaves: later additions are left out and counted, changed figures need a new look', async () => {
  const w = await world(), mei = await owner(w); await batches(w); await feedback(w, '先前的反馈', true)
  const asked = await mei.call('request_export', {})
  await mei.approve(asked.intent_id)
  await asset(w, 'late-one', { title: '后来的资料' }); await asset(w, 'late-two'); await feedback(w, '后来的反馈', true)
  await w.sql(`INSERT INTO capabilities(org_id,capability_id,maintainer_id) VALUES ('studio','late-cap','user_mei')`)
  await w.sql(`INSERT INTO capability_versions(org_id,capability_id,revision,title,scope,author_id,applicability,status) VALUES ('studio','late-cap',1,'后来的能力','x','user_mei','{}','verified')`)
  await w.sql(`INSERT INTO reviews(org_id,review_id,target_type,target_id,target_rev,sample_digest,rubric_ref,reviewer_id,reviewer_kind,independent,verdict,reasons) VALUES ('studio','late-review','asset','skill',1,'s','judgment@1','user_zhou','human',true,'pass','对')`)
  await w.sql(`UPDATE asset_versions SET export_allowed=false WHERE asset_id='decision'`)
  const { export_id, contents } = await mei.call('request_export', {}, { intentId: asked.intent_id }), shown = asked.preview.included
  assert.deepEqual([contents.feedback, contents.reviews, contents.excluded.added_after_preview], [shown.feedback, shown.reviews, 5])
  assert(contents.versions < shown.versions, 'what may no longer leave is dropped too')
  await drainOutbox(w.env)
  const d = await redeemDownload(w.env, 'user_mei', (await issueTicket(w.env, 'user_mei', export_id)).ticket)
  assert.doesNotMatch(Buffer.from(d.body).toString(), /late-|后来的/); assert.match(Buffer.from(d.body).toString(), /先前的反馈/)
  assert.equal(python(d.body).code, 0)

  const again = await mei.call('request_export', {}); await mei.approve(again.intent_id)
  await w.sql(`INSERT INTO observations(org_id,source,batch_id,metric,revision,value,unit,digest,recorded_by) SELECT org_id,source,batch_id,metric,2,value+1,unit,digest,recorded_by FROM observations WHERE metric='total_minor'`)
  await rejects(mei.call('request_export', {}, { intentId: again.intent_id }), 'CONFIRMATION_REQUIRED')
  assert.equal((await w.sql('SELECT * FROM exports')).length, 1)
})

test('feedback and capability text that names a hidden version stays behind like any other text', async () => {
  const w = await world(), mei = await owner(w)
  await asset(w, 'hidden-brief', { scope: 'restricted' })
  await feedback(w, '和 hidden-brief@1 的规定不一致', true); await feedback(w, '普通反馈', true)
  await w.sql(`INSERT INTO uses(org_id,use_id,ref_type,ref_id,ref_rev,user_id,connection_id,client_kind,task_alias,purpose) SELECT org_id,'use-c',ref_type,ref_id,ref_rev,user_id,connection_id,client_kind,'t2',purpose FROM uses LIMIT 1`)
  await w.sql(`INSERT INTO feedback(org_id,feedback_id,use_id,note,counterexample,export_allowed,author_id) VALUES ('studio','fb-c','use-c','见反例','{"input":"按 hidden-brief@1 执行"}',true,'user_zhou')`)
  await w.sql(`UPDATE capability_versions SET scope='按 hidden-brief@1 执行' WHERE org_id='studio' AND revision=1`)
  const e = await exported(w, mei)
  assert.deepEqual([e.status.contents.excluded.mentions_restricted, e.status.contents.feedback, e.summary.capabilities], [3, 1, 1])
  assert.doesNotMatch(Buffer.from(e.body).toString(), /hidden-brief/)
})

test('checking exports never makes an owner\'s change of rights fail', async () => {
  const w = await world(), mei = await owner(w), id = await request(mei)
  // Narrowing takes the member's row first and the organization's after it. A reader in between must wait on the first without holding the second.
  await drainOutbox(w.env)
  const { ticket } = await issueTicket(w.env, 'user_mei', id), admin = await w.admin.connect()
  try {
    await admin.query('BEGIN'); await admin.query(`UPDATE memberships SET epoch=epoch WHERE org_id='studio' AND user_id='user_mei'`)
    const reading = (await owner(w)).call('list_exports'), fetching = rejects(redeemDownload(w.env, 'user_mei', ticket), 'CONFLICT')
    await new Promise((r) => setTimeout(r, 150))
    await admin.query(`SET LOCAL lock_timeout='2s'`); await admin.query(`UPDATE download_tickets SET expires_at=expires_at`); await admin.query(`UPDATE orgs SET rights_epoch=rights_epoch+1 WHERE id='studio'`)
    await admin.query('COMMIT')
    assert.deepEqual((await reading).exports.map((x: any) => [x.export_id, x.status]), [[id, 'blocked']]); await fetching
  } finally { admin.release() }
})

test('listing exports of several owners, or asking for a new download while one is starting, never locks anyone out', async () => {
  const w = await world(), mei = await owner(w); await w.join('ana', 'studio', ['member', 'maintainer', 'owner'])
  await request(await w.session('ana', 'codex', 'studio')); w.advance(1); const id = await request(mei)
  await drainOutbox(w.env)
  const { ticket } = await issueTicket(w.env, 'user_mei', id), admin = await w.admin.connect(), pause = () => new Promise((r) => setTimeout(r, 200))
  try {
    // Ana's rights change: her row, then the organization's. The list looks at mei's export first.
    await admin.query('BEGIN'); await admin.query(`UPDATE memberships SET epoch=epoch WHERE org_id='studio' AND user_id='user_ana'`)
    const reading = mei.call('list_exports'); await pause()
    await admin.query(`SET LOCAL lock_timeout='500ms'`); await admin.query(`UPDATE orgs SET rights_epoch=rights_epoch WHERE id='studio'`); await admin.query('COMMIT')
    assert.deepEqual((await reading).exports.map((x: any) => x.status), ['ready', 'ready'])
    // A new ticket: the export, then the tickets it replaces.
    await admin.query('BEGIN'); await admin.query('SELECT 1 FROM exports WHERE export_id=$1 FOR UPDATE', [id])
    const fetching = rejects(redeemDownload(w.env, 'user_mei', ticket), 'CONFLICT'); await pause()
    await admin.query(`SET LOCAL lock_timeout='500ms'`); await admin.query('DELETE FROM download_tickets WHERE export_id=$1', [id]); await admin.query('COMMIT')
    await fetching
  } finally { await admin.query('ROLLBACK'); admin.release() }
})

test('pieces listed in two batches are pointed out, so nobody adds the batches up', async () => {
  const w = await world(), mei = await owner(w)
  const c = await connect(w, mei), piece = (id: string) => ({ project: 'story-in-house', delivery_id: id, revision: 1 })
  for (const id of ['a', 'b', 'c']) await deliver(w, c, { event_id: `twice-${id}`, delivery_id: id })
  const said = { source: 'loomore', method: 'asset:skill@2', currency: 'CNY', definition: 'v1', market: 'demo', cohort: 'zh', window: { days: 7 }, detail_export_allowed: true, synthetic: true }
  for (const [batch, ids] of [['one', ['a', 'b']], ['two', ['b', 'c']]] as const)
    await mei.call('record_outcome', { ...said, batch, values: { submitted: 2, accepted: 2, total_minor: 5000, rework_min: 0 }, deliveries: ids.map(piece) })
  const e = await exported(w, mei)
  assert.deepEqual([json(e.files, 'evidence.json').batches.length, json(e.files, 'evidence.json').pieces_in_several_batches, e.summary.repeated_pieces], [2, 1, 1])
})

test('delivery forms leave with everything they need and load: templates, checks and author, checked again offline, and nothing about why one stayed behind', async () => {
  const w = await world(), mei = await owner(w), text = '先校验起止，再判断是否重叠。'; await batches(w)
  const make = (over: Record<string, unknown> = {}) => mei.call('publish_delivery', { capability: 'subtitle-check@1', form: 'full', template: text, required_checks: ['反转镜头人工复审'], ...over })
  const full = await make(), { env_id } = await mei.call('report_model_version', { provider: 'demo', model: 'm', model_revision: '1', client: 'claude_code', client_version: '2', tools_digest: 'a'.repeat(64), config_digest: 'b'.repeat(64), confidence: 'reported' })
  const bound = await make({ delivery_id: 'subtitle-check.bound', context_refs: ['knowledge@1'], env_ids: [env_id] })
  const c = await mei.call('request_export', { scope: 'all' }); assert.equal(c.preview.included.deliveries, 2); assert.equal(c.preview.excluded.reference_not_exported, undefined)
  await mei.approve(c.intent_id); await make({ template: '预览之后才写的模板正文。', delivery_id: 'subtitle-check.late' })
  const { export_id } = await mei.call('request_export', {}, { intentId: c.intent_id }); await drainOutbox(w.env)
  const status = await mei.call('export_status', { export_id }), { body } = await redeemDownload(w.env, 'user_mei', (await issueTicket(w.env, 'user_mei', export_id)).ticket), { manifest, summary } = verifyExport(body, 'studio', { receipt: status.package_digest })
  assert.deepEqual([status.contents.deliveries, status.contents.excluded.added_after_preview, summary.deliveries], [2, 1, 2])
  assert.deepEqual(manifest.deliveries.map((d: any) => [`${d.id}@${d.revision}`, d.capability, d.form, d.template, d.required_checks, d.context_refs, d.author_alias, d.digest]),
    [[bound.delivery, 'subtitle-check@1', 'full', text, ['反转镜头人工复审'], ['knowledge@1'], 'mei', bound.digest], [full.delivery, 'subtitle-check@1', 'full', text, ['反转镜头人工复审'], [], 'mei', full.digest]].sort((a, b) => (a[0]! < b[0]! ? -1 : 1)))
  assert.doesNotMatch(Buffer.from(body).toString(), new RegExp(`预览之后才写|user_mei|${env_id}`))
  // Without an asset that the capability needs, neither it nor any of its forms leaves.
  const extra = (await accept(mei, (await submit(await w.session('lin', 'claude_code', 'studio'), share('knowledge', { title: '另一份规格' }))).submission_id)).ref; await markVerified(w, extra)
  await make({ delivery_id: 'subtitle-check.more', context_refs: [extra] })
  const less = await exported(w, mei, { exclude: [extra] }); assert.deepEqual([less.manifest.deliveries.length, less.manifest.deliveries.some((d: any) => d.id === 'subtitle-check.more'), less.status.contents.excluded], [3, false, { left_out_by_owner: 1, reference_not_exported: 1 }])
  const partly = await exported(w, mei, { exclude: ['knowledge@1'] }); assert.deepEqual([partly.manifest.capabilities, partly.manifest.deliveries, partly.status.contents.excluded.reference_not_exported >= 3], [[], [], true])
  const none = await exported(w, mei, { kinds: ['resource'] }); assert.deepEqual([none.manifest.deliveries, none.summary.deliveries], [[], 0]); assert.equal(none.status.contents.excluded.reference_not_exported >= 3, true)
  assert.doesNotMatch(Buffer.from(none.body).toString(), /subtitle-check|先校验起止/)
  // Offline: an entry that points outside the package, was cut or is missing is refused, and the rebuilt index lists the rest.
  const files = verifyExport(body, 'studio').files, refused = async (edit: (m: any) => void, code: string) => {
    const f = new Map([...files].map(([k, v]) => [k, Buffer.from(v)])), m = json(f, 'manifest.json'); edit(m); f.set('manifest.json', Buffer.from(JSON.stringify(m) + '\n')); f.delete('SHA256SUMS')
    f.set('SHA256SUMS', Buffer.from([...f].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, b]) => `${sha256(b)}  ${k}\n`).join('')))
    const changed = await zip(f); assert.throws(() => verifyExport(changed, 'studio'), (e: any) => e.code === code, code)
  }
  await refused((m) => { m.deliveries[0].context_refs = ['hidden@1'] }, 'BAD_REFERENCE'); await refused((m) => { m.deliveries[0].capability = 'other@1' }, 'BAD_REFERENCE')
  await refused((m) => { m.deliveries.pop() }, 'BAD_COUNT'); await refused((m) => { m.deliveries[0].template = '' }, 'BAD_DELIVERY'); await refused((m) => { m.deliveries[1] = m.deliveries[0] }, 'BAD_DELIVERY')
  assert.equal(python(body).code, 0, 'the reference verifier still accepts the package')
  const out = join(dir, 'with-deliveries'), r = spawnSync(process.execPath, [at('tools/restore-export.mjs'), save(body), 'studio', out], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /交付形式 2/)
  assert.deepEqual(JSON.parse(readFileSync(join(out, 'INDEX.json'), 'utf8')).delivery_index.map((d: any) => d.ref), [bound.delivery, full.delivery].sort()); assert.ok(readFileSync(join(out, 'INDEX.md'), 'utf8').includes(full.delivery))
})

test('a template with a secret stops the package like any other text', async () => {
  const w = await world(), mei = await owner(w)
  const { delivery } = await mei.call('publish_delivery', { capability: 'subtitle-check@1', form: 'full', template: '先校验起止，再判断是否重叠。', required_checks: ['反转镜头人工复审'] })
  await w.sql(`ALTER TABLE delivery_versions DISABLE TRIGGER USER`); await w.sql(`UPDATE delivery_versions SET template='password: hunter2hunter2'`)
  const id = await request(mei); await drainOutbox(w.env); const s = await mei.call('export_status', { export_id: id })
  assert.deepEqual([s.status, s.reason, s.problems.map((p: any) => p.ref)], ['blocked', 'content_check_failed', [delivery]])
})
