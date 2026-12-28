/** What a reader may be shown and recommended now, and who may read what. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { rejects, world, type Session, type World } from '../harness.ts'
import { accept, approve, complete, share, submit, judgeAll } from './assets-fixtures.ts'
import { drainOutbox } from '#domain/worker.ts'
import { sweepExpired } from '../../apps/service/jobs.ts'

const TASK = { task_kinds: ['Show_Check'], languages: ['ZH'], markets: ['demo'] }
const studio = async () => { const w = await world(); return { w, lin: await w.session('lin', 'claude_code', 'studio'), mei: await w.session('mei', 'codex', 'studio'), zhou: await w.session('zhou', 'codex', 'studio') } }
/** Straight into the state other tests prove how to reach. */
async function put(w: World, id: string, over: Record<string, any> = {}): Promise<string> {
  const v = { revision: 1, kind: 'skill', title: `条目 ${id}`, payload: complete.skill.payload, details: null, status: 'verified', scope: 'org', author: 'lin', applicability: TASK, license: 'studio-internal-demo', at: '2026-12-10', ...over }
  await w.sql(`INSERT INTO assets(org_id,asset_id,kind,maintainer_id) VALUES ('studio',$1,$2,'user_mei') ON CONFLICT DO NOTHING`, [id, v.kind])
  await w.sql(`INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,payload,digest,applicability,status,verified_at) VALUES ('studio',$1,$2,$3,$4,'user_'||$5,$5,$6,'r',$7,$8,'d',$9,$10,$11)`,
    [id, v.revision, v.kind, v.title, v.author, v.scope, v.license, v.payload, v.applicability, v.status, v.at])
  if (v.details) await w.sql(`INSERT INTO asset_details(org_id,asset_id,revision,details) VALUES ('studio',$1,$2,$3)`, [id, v.revision, v.details])
  return `${id}@${v.revision}`
}
const needs = (w: World, src: string, dst: string, relation = 'depends_on', requirement = 'required') => { const [a, r] = src.split('@'), [b, s] = dst.split('@')
  return w.sql(`INSERT INTO links(org_id,link_id,src_type,src_id,src_rev,dst_type,dst_id,dst_rev,relation,requirement,basis,created_by,created_at) VALUES ('studio',$1,'asset',$2,$3,'asset',$4,$5,$6,$7,'因为需要','user_mei',$8)`, [`${src}-${dst}-${relation}`, a, r, b, s, relation, requirement, w.clock]) }
const suggest = (s: Session, more = {}) => s.call('suggest_assets', { task_kind: 'show_check', explicit: true, ...more })
const refs = async (s: Session, more = {}): Promise<string[]> => (await suggest(s, more)).cards.map((c: any) => c.ref)
const found = async (s: Session, ref: string) => (await s.call('search_assets', { ref })).items[0]
const verdict = (s: Session, ref: string, over = {}) => s.confirmed('record_review', { target: `asset:${ref}`, sample_digest: 'one', rubric_ref: 'judgment@1', verdict: 'pass', hard_failure: false, blind: true, holdout: true, cases: [{ id: 'c1', result: 'pass' }], reasons: '逐条核对过。', ...over })
const FAILS = { verdict: 'fail', cases: [{ id: 'c1', result: 'fail' }] }

test('[D01] a rule that starts later replaces nothing before its date, and does so by itself on that date', async () => {
  const { w, lin, mei, zhou } = await studio(), body = (statement: string, from: string) => ({ payload: { ...complete.knowledge.payload, valid_from: from }, details: { ...complete.knowledge.details, statement }, applicability: TASK }); await judgeAll(w)
  const old = (await accept(mei, (await submit(lin, share('knowledge', body('每秒二十五帧', '2026-12-01T00:00:00+08:00')))).submission_id)).ref, id = old.split('@')[0]; await approve(mei, mei, old)
  const user = await put(w, 'user'); await needs(w, user, old)
  const next = (await accept(mei, (await submit(lin, share('knowledge', { ...body('每秒三十帧', '2027-02-01T00:00:00+08:00'), asset_id: id, base_revision: 1 }))).submission_id)).ref; await approve(mei, mei, next); await w.sql('UPDATE asset_versions SET verified_at=$1 WHERE verified_at>$1', [w.clock])      // the approval itself is possible ahead of time
  const superseded = async (s = mei) => (await s.call('list_affected')).recorded.filter((r: any) => r.cause === 'superseded').map((r: any) => `${r.ref} ${r.cause_ref}`)
  const settle = async () => { await sweepExpired(w.env); await drainOutbox(w.env) }
  await settle()
  assert.deepEqual([(await refs(zhou)).sort(), await superseded()], [[id + '@1', user].sort(), []])
  assert.equal((await zhou.call('search_assets', { query: '每秒' })).items[0].ref, old, 'the one in force is found first')
  assert.equal((await zhou.call('get_version', { ref: old })).newer_version, null)
  const early = await zhou.call('get_version', { ref: next })
  assert.deepEqual([early.usable, early.reason, early.notice.includes('2027-02-01'), early.details.statement], [false, undefined, true, '每秒三十帧'], 'it can be read ahead')
  assert.equal((await mei.call('get_version', { ref: next })).reason, 'not_effective_yet')
  assert.equal((await rejects(zhou.call('report_use', { explicit: true, ref: `asset:${next}`, purpose: 'internal_production', task_alias: 'x' }), 'PRECONDITION')).message, early.notice, 'the reason that reading it gives')
  assert(!JSON.stringify((await suggest(zhou)).cards).includes('已有新版本'))

  w.clock = new Date('2027-02-01T08:00:00Z')
  const [mei2, zhou2] = [await w.session('mei', 'codex', 'studio'), await w.session('zhou', 'codex', 'studio')]
  assert.deepEqual((await refs(zhou2)).sort(), [next, user].sort())
  assert.equal((await zhou2.call('get_version', { ref: old })).newer_version.ref, next)
  assert.equal((await mei2.call('list_affected')).index_pending, true); await settle()
  assert.deepEqual(await superseded(mei2), [`asset:${user} asset:${old}`]); await settle(); assert.equal((await superseded(mei2)).length, 1)
})

test('[D01] a recommendation does not move to a version whose basis does not hold yet', async () => {
  const { w, mei } = await studio(); await judgeAll(w)
  await w.sql(`INSERT INTO environments(org_id,env_id,provider,model,model_revision,client,client_version,tools_digest,config_digest,confidence,fingerprint,reported_by) VALUES ('studio','env-a','p','m','r','c','1','t','c','reported','f','user_mei')`)
  await w.join('ana', 'studio', ['member', 'maintainer']); const ana = await w.session('ana', 'codex', 'studio')
  const make = async (id: string, from: string) => {
    const rule = await put(w, `rule-${id}`, { kind: 'knowledge', status: 'candidate', at: null, payload: { ...complete.knowledge.payload, valid_from: from }, details: complete.knowledge.details })
    await mei.call('create_capability', { capability_id: id, title: id, scope: '单轨', applicability: TASK, required: [rule] })
    await ana.confirmed('record_review', { target: `capability:${id}@1`, env_id: 'env-a', sample_digest: 'one', rubric_ref: 'judgment@1', verdict: 'pass', hard_failure: false, blind: true, holdout: true, cases: [{ id: 'c1', result: 'pass' }], reasons: '逐条核对过。' })
    return mei.call('set_default', { capability_id: id, task_scope: 'show_check', env_id: 'env-a', action: 'promote', to_revision: 1, expected_generation: 0, reason: '设为推荐。' })
  }
  const e = await rejects(make('later', '2027-02-01'), 'NOT_READY')
  assert.deepEqual((e.details!['reasons'] as any[]).map((r) => r.code), ['not_usable_yet'])
  assert.equal((await make('now', '2026-12-01')).status, 'confirmation_required')
})

test('once a newer version was stopped the older one is not offered in its place, unless a recommendation names it', async () => {
  const { w, mei, zhou } = await studio()
  await put(w, 'pair'); await put(w, 'pair', { revision: 2 }); await put(w, 'named'); await put(w, 'named', { revision: 2 })
  assert.deepEqual((await refs(zhou)).sort(), ['named@2', 'pair@2'])
  await w.sql(`INSERT INTO environments(org_id,env_id,provider,model,client,confidence,fingerprint,reported_by) VALUES ('studio','env-a','p','m','c','reported','f','user_mei')`)
  await w.sql(`INSERT INTO capabilities(org_id,capability_id,maintainer_id) VALUES ('studio','cap','user_mei')`)
  await w.sql(`INSERT INTO capability_versions(org_id,capability_id,revision,title,scope,author_id,applicability,status) VALUES ('studio','cap',1,'c','s','user_mei',$1,'verified')`, [TASK])
  await w.sql(`INSERT INTO links(org_id,link_id,src_type,src_id,src_rev,dst_type,dst_id,dst_rev,relation,requirement,basis,created_by) VALUES ('studio','cap-l','capability','cap',1,'asset','named',1,'depends_on','required','x','user_mei')`)
  await w.sql(`INSERT INTO defaults(org_id,capability_id,task_scope,env_id,capability_revision,status,generation,updated_by) VALUES ('studio','cap','other_task','env-a',1,'active',1,'user_mei')`)
  for (const ref of ['pair@2', 'named@2']) await mei.confirmed('suspend_version', { ref, reason: 'critical_failure' })
  assert.deepEqual(await refs(zhou), ['named@1'])
  const [listed, read, kept] = [await found(zhou, 'pair@1'), await zhou.call('get_version', { ref: 'pair@1' }), await found(mei, 'pair@1')]
  assert.deepEqual([listed.usable, read.usable, kept.reason, listed.reason], [false, false, 'newer_version_suspended', undefined]); assert.equal(listed.notice, read.notice); assert.match(read.notice, /较新的版本已停用/)
  // Whoever works with it already is not stopped, and a new approved version ends the matter.
  assert.equal((await suggest(zhou, { in_progress_ref: 'pair@1' })).in_progress.blocked, false)
  await zhou.call('report_use', { explicit: true, ref: 'asset:pair@1', purpose: 'internal_production', task_alias: 'x' })
  await put(w, 'pair', { revision: 3 }); assert.deepEqual((await refs(zhou)).sort(), ['named@1', 'pair@3'])
})

test('[D04] a version that rests on something disputed is not offered, also not as the newer version, until a third person settles it', async () => {
  const { w, mei, zhou } = await studio(); await w.join('ana', 'studio', ['member', 'maintainer']); await w.join('bo', 'studio', ['member', 'maintainer']); await judgeAll(w)
  const ana = await w.session('ana', 'codex', 'studio'), bo = await w.session('bo', 'codex', 'studio')
  await put(w, 'part', { applicability: { task_kinds: ['other'], languages: ['*'], markets: ['*'] } }); await put(w, 'whole'); await put(w, 'whole', { revision: 2 }); await needs(w, 'whole@2', 'part@1')
  const state = async () => [await refs(zhou), (await found(zhou, 'whole@2')).usable, (await zhou.call('get_version', { ref: 'whole@2' })).usable, (await zhou.call('get_version', { ref: 'whole@1' })).newer_version?.ref ?? null]
  const good = [['whole@2'], true, true, 'whole@2']
  await verdict(ana, 'part@1'); assert.deepEqual(await state(), good)
  await verdict(bo, 'part@1', FAILS); assert.deepEqual(await state(), [[], false, false, null])
  assert.deepEqual([(await found(mei, 'whole@2')).reason, (await mei.call('get_version', { ref: 'whole@2' })).reason], ['review_contested', 'review_contested'])
  assert.match((await zhou.call('get_version', { ref: 'whole@2' })).notice, /存在分歧/)
  await mei.confirmed('adjudicate', { target: 'asset:part@1', sample_digest: 'one', verdict: 'pass', reasons: '核对后确认成立。' }); assert.deepEqual(await state(), good)
})

test('[D04] a reviewer sees neither author nor other opinions of a candidate before giving their own, and both afterwards', async () => {
  const { w, lin, mei, zhou } = await studio(); await put(w, 'draft', { status: 'candidate', at: null }); await judgeAll(w)
  await w.sql(`INSERT INTO grants(org_id,grant_id,asset_id,revision,user_id,actions,purpose,created_by) VALUES ('studio','g-z','draft',1,'user_zhou','{review}','r','user_mei')`)
  const listed = async (s: Session) => (await s.call('search_assets', { ref: 'draft@1', include_candidates: true })).items[0].author
  await mei.call('create_capability', { capability_id: 'cap', title: 'cap', scope: 's', applicability: TASK, required: ['draft@1'] })
  const inside = async (s: Session) => (await s.call('get_capability', { capability_id: 'cap' })).items[0].method[0].author
  await verdict(mei, 'draft@1', { ...FAILS, reasons: '漏了一条。' })
  const before = await zhou.call('get_version', { ref: 'draft@1' })
  assert.deepEqual([before.author, before.opinions, await listed(zhou)], [null, [], null]); assert.match(before.notice, /提交后会显示作者/); assert.ok(before.opinions_note)
  assert(!before.notice.includes('分歧') && !JSON.stringify(before).includes('漏了一条'), 'nor any hint of how others judged')
  assert.deepEqual([(await lin.call('get_version', { ref: 'draft@1' })).author, await inside(mei)], ['lin', 'lin'])
  await w.join('ana', 'studio', ['member', 'maintainer']); assert.equal(await inside(await w.session('ana', 'codex', 'studio')), null)
  await verdict(zhou, 'draft@1')
  const after = await zhou.call('get_version', { ref: 'draft@1' })
  assert.deepEqual([after.author, await listed(zhou), after.opinions.map((o: any) => o.reasons).sort()], ['lin', 'lin', ['漏了一条。', '逐条核对过。'].sort()])
  const page = await mei.call('record_review', { target: 'asset:draft@1', sample_digest: 'two', rubric_ref: 'judgment@1', verdict: 'pass', hard_failure: false, blind: true, holdout: true, cases: [{ id: 'c1', result: 'pass' }], reasons: '第二份样本。' })
  assert.match(page.preview['盲评'], /自己声明/)
})

test('[D09] a resource stops with the license it is used under, and comes back with it', async () => {
  const { w, mei, zhou } = await studio()
  await mei.confirmed('manage_license', { action: 'create', license_id: 'voice', label: '配音授权', purposes: ['internal_production'], can_read: true, valid_until: '2027-03-01T00:00:00Z' })
  const voice = await put(w, 'voice', { kind: 'resource', payload: complete.resource.payload, details: { ...complete.resource.details, rights_ref: 'voice', allowed_uses: ['internal_production'] } }), method = await put(w, 'method'); await needs(w, method, voice, 'uses_resource')
  const plain = await put(w, 'plain', { kind: 'resource', payload: complete.resource.payload, details: { ...complete.resource.details, rights_ref: 'never-recorded' } })
  const use = (ref: string) => zhou.call('report_use', { explicit: true, ref: `asset:${ref}`, purpose: 'internal_production', task_alias: 'x' })
  assert.deepEqual([(await refs(zhou)).sort(), (await found(zhou, voice)).valid_until], [['method@1', 'plain@1', 'voice@1'], '2027-03-01T00:00:00.000Z'])
  assert.equal((await mei.call('list_licenses')).items.find((l: any) => l.license_id === 'voice').versions, 1)
  await use(method)
  await mei.call('manage_license', { action: 'revoke', license_id: 'voice' })
  assert.deepEqual(await refs(zhou), [plain], 'one whose license was never recorded stays as it was')
  // The method can still be read, so the refusal says what reading it says, and not which part it is about. The part itself cannot, and says nothing.
  assert.equal((await rejects(use(method), 'PRECONDITION')).message, '这个版本目前不建议使用，请先联系维护人。'); assert.equal((await zhou.call('get_version', { ref: method })).notice, '这个版本目前不建议使用，请先联系维护人。')
  await rejects(use(voice), 'NOT_FOUND'); await rejects(zhou.call('get_version', { ref: voice }), 'NOT_FOUND')
  assert.equal((await found(mei, method)).reason, 'requirement_unavailable')
  const right = async () => (await w.env.db.tx({ user: 'user_mei', org: 'studio' }, (tx) => tx.one(`SELECT can_read, can_export, reason FROM asset_access('user_mei',true,$1) WHERE asset_id='voice'`, [w.clock])))
  assert.deepEqual(await right(), { can_read: false, can_export: false, reason: 'license_revoked' })
  await drainOutbox(w.env); assert.deepEqual((await mei.call('list_affected')).recorded.map((r: any) => [r.ref, r.cause_ref, r.cause]), [[method, voice], [voice, voice]].map(([a, b]) => [`asset:${a}`, `asset:${b}`, 'license_revoked']))
  await w.sql(`UPDATE licenses SET status='active' WHERE license_id='voice'`); w.clock = new Date('2027-03-02T00:00:00Z'); assert.equal((await right())!['reason'], 'license_expired')
})

test('[D09] a purpose must be allowed by the license and by every resource it needs, however deep', async () => {
  const { w, zhou } = await studio(), resource = { kind: 'resource', payload: complete.resource.payload }
  const voice = await put(w, 'voice', { ...resource, details: { ...complete.resource.details, rights_ref: 'studio-internal-demo', allowed_uses: ['internal_review'] } })
  for (const [a, b] of [['mid', 'voice'], ['top', 'mid']] as const) await needs(w, await put(w, a), `${b}@1`)
  const use = (ref: string, purpose: string) => zhou.call('report_use', { explicit: true, ref: `asset:${ref}`, purpose, task_alias: 'x' })
  for (const ref of ['voice@1', 'mid@1', 'top@1']) { await rejects(use(ref, 'internal_production'), 'PRECONDITION'); await use(ref, 'internal_review') }
  assert.deepEqual([await refs(zhou, { purpose: 'internal_production' }), (await refs(zhou, { purpose: 'internal_review' })).length], [[], 3])
  await put(w, 'plain', resource); await use('plain@1', 'internal_production')        // an older record without the field
  assert.equal(voice, 'voice@1')
})

test('[D09] a newer resource asks for another look at what uses the old one', async () => {
  const { w, zhou, mei } = await studio(), over = { kind: 'resource', payload: complete.resource.payload, details: { ...complete.resource.details, rights_ref: 'studio-internal-demo' } }
  await needs(w, await put(w, 'method'), await put(w, 'voice', over), 'uses_resource'); await put(w, 'voice', { ...over, revision: 2, status: 'candidate', at: null })
  await w.sql(`UPDATE asset_versions SET status='verified', verified_at=$1 WHERE asset_id='voice' AND revision=2`, [w.clock]); await drainOutbox(w.env)
  assert.deepEqual((await mei.call('list_affected')).recorded.map((r: any) => [r.ref, r.cause_ref, r.cause]), [['asset:method@1', 'asset:voice@1', 'superseded']])
  assert((await suggest(zhou)).cards.find((c: any) => c.ref === 'method@1').limits.includes('依据 voice@1 已有新版本 voice@2，待复核'))
})

test('a callable method is found with its inputs and outputs by everyone, and read only by those who maintain, wrote or review it', async () => {
  const { w, lin, mei, zhou } = await studio(), secret = '先核对秘制口诀'; await judgeAll(w)
  const input = share('skill', { title: '口型检查', audience: 'callable', export_allowed: false, applicability: TASK, payload: { inputs: '两段口型时间', steps: secret, outputs: '是否错位' } })
  for (const [over, why] of [[{ export_allowed: true }, /不能允许导出/], [{ reader_ids: ['user_zhou'] }, /不需要指定读者/]] as const) assert.match((await rejects(lin.call('prepare_share', { ...input, ...over }), 'INVALID')).message, why)
  await rejects(lin.call('prepare_share', share('decision', { audience: 'callable', export_allowed: false })), 'INVALID')
  await rejects((await w.connect('lin', 'chatgpt', { singleOrg: 'studio' })).call('prepare_share', input), 'UNTRUSTED_SESSION')
  const p = await lin.call('prepare_share', input); assert.deepEqual([p.preview.audience, p.preview.readers], ['callable', 'callable'])
  await lin.approve(p.intent_id); const { submission_id } = await lin.call('commit_share', { intent_id: p.intent_id })
  const { ref } = await accept(mei, submission_id); assert.equal((await found(zhou, ref)), undefined, 'not before it is approved')
  assert.equal(await approve(mei, mei, ref), undefined)

  const open = (await zhou.call('search_assets', { query: '口型时间' })).items[0], read = await zhou.call('get_version', { ref })
  assert.deepEqual([open.ref, open.summary, open.usable, open.notice], [ref, '两段口型时间', false, read.notice]); assert.match(read.notice, /没有获准的远端能力/)
  assert.deepEqual([read.payload, read.details, read.digest, read.usable, read.scope], [{ inputs: '两段口型时间', outputs: '是否错位' }, { input_schema: complete.skill.details.input_schema, output_schema: complete.skill.details.output_schema }, null, false, 'callable'])
  assert.deepEqual((await zhou.call('search_assets', { query: '秘制口诀' })).items, [], 'not even that the steps match')
  assert.deepEqual([(await lin.call('get_version', { ref })).payload.steps, (await mei.call('get_version', { ref })).payload.steps], [secret, secret])
  const shared = await (await w.connect('mei', 'chatgpt', { singleOrg: 'studio' })).call('get_version', { ref }); assert.equal(shared.payload.steps, undefined, 'not in a session that may mix organizations')

  assert.deepEqual([await refs(zhou), await refs(mei)], [[], []])
  await rejects(zhou.call('request_download', { ref }), 'NOT_FOUND'); await rejects(mei.call('request_download', { ref }), 'FORBIDDEN')
  await rejects(zhou.call('report_use', { explicit: true, ref: `asset:${ref}`, purpose: 'internal_production', task_alias: 'x' }), 'NOT_FOUND')
  await rejects(zhou.call('propose_change', { baseline_ref: ref, ...complete.skill, counterexample: { input: 'a', expected: 'b', observed: 'c' }, expected_change: 'x', regression_refs: [], rollback_ref: ref, rollback_when: '再次误报' }), 'NOT_FOUND')
  const id = ref.split('@')[0]
  await rejects(mei.call('grant_access', { asset_id: id, user_id: 'user_zhou', actions: ['read', 'download'], purpose: 'x' }), 'INVALID')
  await mei.confirmed('grant_access', { asset_id: id, user_id: 'user_zhou', actions: ['review'], purpose: '复验' }); assert.equal((await zhou.call('get_version', { ref })).payload.steps, secret)
  // Whoever may review it does not decide that everybody may read it.
  await rejects(zhou.call('prepare_share', { ...input, asset_id: id, base_revision: 1, audience: 'org' }), 'FORBIDDEN')
  assert.equal((await zhou.call('prepare_share', { ...input, asset_id: id, base_revision: 1 })).status, 'confirmation_required')
  assert.equal((await mei.call('prepare_share', { ...input, asset_id: id, base_revision: 1, audience: 'org' })).status, 'confirmation_required')
  // A restricted one stays as closed as it was for people who may not open it.
  await put(w, 'shut', { scope: 'restricted', author: 'mei' }); await w.sql(`INSERT INTO grants(org_id,grant_id,asset_id,revision,user_id,actions,purpose,created_by) VALUES ('studio','g-s','shut',1,'user_zhou','{read}','r','user_mei')`)
  await rejects(zhou.call('prepare_share', { ...input, asset_id: 'shut', base_revision: 1 }), 'FORBIDDEN')
})

test('list_access shows its maintainer who may read an asset, and nobody else that it exists', async () => {
  const { w, lin, mei, zhou } = await studio(); await w.join('ana', 'studio', ['member', 'maintainer']); const ana = await w.session('ana', 'codex', 'studio')
  await put(w, 'shut', { scope: 'restricted', author: 'mei' }); await put(w, 'shut', { revision: 2, scope: 'restricted', author: 'mei', status: 'candidate', at: null })
  const give = (user_id: string, more = {}) => mei.confirmed('grant_access', { asset_id: 'shut', user_id, actions: ['read'], purpose: '参与复验', ...more })
  const [all, one] = [await give('user_zhou'), await give('user_lin', { revision: 1, actions: ['read', 'download'] })]
  await give('user_lin', { valid_until: '2026-12-24T09:00:00Z' }); const gone = await give('user_ana'); await mei.call('revoke_access', { grant_id: gone.grant_id }); w.advance(61)
  const got = await mei.call('list_access', { asset_id: 'shut' })
  assert.deepEqual([got.maintainer, got.versions.map((v: any) => [v.revision, v.status, v.scope])], ['mei', [[2, 'candidate', 'restricted'], [1, 'verified', 'restricted']]])
  assert.deepEqual(got.grants.map((g: any) => [g.grant_id, g.member, g.actions, g.revision, g.valid_until]).sort(), [[all.grant_id, 'zhou', ['read'], null, null], [one.grant_id, 'lin', ['read', 'download'], 1, null]].sort(), 'only what is in force')
  assert.deepEqual((await mei.call('list_access', { asset_id: 'shut', revision: 2 })).grants.map((g: any) => g.member), ['zhou'])
  const first = await mei.raw('list_access', { asset_id: 'shut', limit: 1 }), next = first.next_cursor ?? (first.data as any).next_cursor; assert.ok(next)
  const second = await mei.call('list_access', { asset_id: 'shut', limit: 1, cursor: next }); assert.notEqual(second.grants[0].grant_id, (first.data as any).grants[0].grant_id)
  for (const s of [lin, zhou]) await rejects(s.call('list_access', { asset_id: 'shut' }), 'FORBIDDEN')
  await rejects(ana.call('list_access', { asset_id: 'shut' }), 'NOT_FOUND'); await rejects(ana.call('list_access', { asset_id: 'skill' }), 'FORBIDDEN')
  await rejects((await w.connect('mei', 'chatgpt', { singleOrg: 'studio' })).call('list_access', { asset_id: 'shut' }), 'UNTRUSTED_SESSION')
  await rejects((await w.session('lin', 'claude_code', 'guild')).call('list_access', { asset_id: 'shut' }), 'NOT_FOUND')
  await mei.call('revoke_access', { grant_id: all.grant_id }); await rejects(zhou.call('get_version', { ref: 'shut@1' }), 'NOT_FOUND')
})

test('suggestions: capitals do not matter, what is too long is named, and without a match the titles are listed', async () => {
  const { w, zhou } = await studio()
  await put(w, 'long', { title: '很长的方法', payload: { ...complete.skill.payload, steps: '逐条核对。'.repeat(300) }, at: '2026-12-20' }); await put(w, 'short')
  await put(w, 'dead', { payload: { ...complete.skill.payload, steps: '逐条核对。'.repeat(300) } }); await needs(w, 'dead@1', await put(w, 'off', { status: 'suspended' }))
  const got = await suggest(zhou, { task_kind: 'SHOW_check', language: 'zh', market: 'DEMO' })
  assert.deepEqual([got.cards.map((c: any) => c.ref), got.reduced_by_budget, got.omitted.map((o: any) => [o.ref, o.title, o.est_tokens > 1200]), got.known_task_kinds], [['short@1'], true, [['long@1', '很长的方法', true]], ['subtitle_check']], 'and the name that shares a word, which holds methods on none of the cards')
  assert.equal((await zhou.call('search_assets', { task_kind: 'show_check', language: 'zh' })).items.length, 3)
  const none = await suggest(zhou, { task_kind: 'show_checking' })
  assert.deepEqual([none.cards, none.known_task_kinds, none.omitted], [[], undefined, undefined]); for (const ref of ['long@1', 'short@1', 'skill@1']) assert.ok(none.titles.items.some((x: string) => x.startsWith(`${ref} `)), ref); assert.ok(!none.titles.items.some((x: string) => x.startsWith('dead@') || x.startsWith('off@')))
  await put(w, 'shut', { scope: 'restricted', author: 'mei', applicability: { ...TASK, task_kinds: ['quiet_work'] } }); assert.deepEqual((await suggest(zhou, { task_kind: 'show_checking' })), none)
})

test('a failure sample is suggested as a warning, and a decision shows what came of it', async () => {
  const { w, lin, mei, zhou } = await studio()
  await put(w, 'fails', { kind: 'failure', payload: { ...complete.failure.payload, observed: '误'.repeat(200) } })
  const [first] = (await suggest(zhou)).cards[0].limits; assert.match(first, /^这是已知失败：实际是“误+…”，预期是“不重叠”。遇到同样情况请停下。$/); assert(first.length < 200)
  const decision = await put(w, 'choice', { kind: 'decision', payload: complete.decision.payload, details: complete.decision.details })
  await put(w, 'result', { kind: 'outcome', payload: complete.outcome.payload, title: '返工减少' }); await put(w, 'hidden', { kind: 'failure', payload: complete.failure.payload, scope: 'restricted', author: 'mei', title: '受限反证' })
  assert.deepEqual((await zhou.call('get_version', { ref: decision })).later_results, [])
  await needs(w, decision, 'result@1', 'produced_outcome', 'evidence'); await needs(w, decision, 'hidden@1', 'contradicted_by', 'evidence')
  const seen = async (s: Session) => (await s.call('get_version', { ref: decision })).later_results.map((r: any) => [r.relation, r.ref, r.title, new Date(r.linked_at).getTime() === w.clock.getTime()])
  assert.deepEqual([await seen(zhou), (await seen(mei)).length], [[['produced_outcome', 'result@1', '返工减少', true]], 2])
  assert.match((await zhou.call('get_version', { ref: 'result@1' })).notice, /金额明细只对维护人开放/); assert.equal((await mei.call('get_version', { ref: 'result@1' })).notice, '这是观察结果。两批前后的差异不能证明由某个版本导致，也不能外推到其他市场或时间。')
  assert.equal((await lin.call('get_version', { ref: 'choice@1' })).notice, undefined)
})

test('search: the title counts most, what was found is on record without the words asked for, and a title that says nothing is not accepted', async () => {
  const { w, lin, mei, zhou } = await studio()
  await put(w, 'body', { title: '别的', payload: { ...complete.skill.payload, steps: '比较响度峰值' }, at: '2026-12-20' }); await put(w, 'named', { title: '响度检查', at: '2026-12-01' })
  assert.deepEqual((await zhou.call('search_assets', { query: '响度' })).items.map((i: any) => i.ref), ['named@1', 'body@1'])
  await zhou.call('search_assets', { query: '!' })
  const log = await w.sql(`SELECT object_ref AS ref, detail FROM audit_log WHERE action='asset.searched' ORDER BY detail->>'count' DESC`)
  assert.deepEqual(log.map((l: any) => [l.ref, l.detail]), [[null, { count: 2 }]], 'an empty search leaves nothing')
  assert.deepEqual((await rejects(lin.call('prepare_share', share('skill', { title: '待补' })), 'INVALID')).details!['missing'], [{ field: 'title', rule: 'placeholder' }])
  const s = await submit(lin, share('skill', { title: '先有标题' })); await w.sql(`UPDATE submissions SET content=jsonb_set(content,'{title}','"待补"') WHERE submission_id=$1`, [s.submission_id]); const e = await rejects(accept(mei, s.submission_id), 'NOT_READY')
  assert.deepEqual(e.details!['problems'], [{ field: 'title', rule: 'placeholder' }])
})

test('migration 023 applies to a filled database, and taking it back narrows what was only findable', async () => {
  const { w, zhou } = await studio(), file = (d: string) => readFileSync(new URL(`../../db/migrations/023_showing.${d}.sql`, import.meta.url), 'utf8')
  await put(w, 'old', { kind: 'knowledge', payload: { ...complete.knowledge.payload, valid_from: '去年起' }, details: complete.knowledge.details }); await put(w, 'call', { scope: 'callable' })
  assert.equal((await found(zhou, 'old@1')).usable, true, 'a date nobody can read stops nothing'); assert.ok(await found(zhou, 'call@1'))
  const access = () => w.env.db.tx({ user: 'user_zhou', org: 'studio' }, (tx) => tx.rows(`SELECT asset_id, revision, can_see, can_read, can_download, can_export, can_review, usable FROM asset_access('user_zhou',true,$1) WHERE asset_id<>'call' ORDER BY 1,2`, [w.clock])), before = await access()
  await w.sql(file('down')); assert.deepEqual(await access(), before)
  assert.deepEqual(await w.sql(`SELECT scope FROM asset_versions WHERE asset_id='call'`), [{ scope: 'restricted' }])
  await assert.rejects(w.sql(`UPDATE asset_versions SET scope='org' WHERE asset_id='call'`), 'a version stays immutable')
  await w.sql(file('up')); assert.deepEqual(await access(), before); assert.equal(await found(zhou, 'call@1'), undefined)
})
