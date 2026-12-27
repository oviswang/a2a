/** What one version says about another, and what a record must rest on before it counts. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { drainOutbox } from '#domain/worker.ts'
import { rejects, type Session, type World } from '../harness.ts'
import { accept, applicability, approve, arrangeRecords, complete, markVerified, share, submit, world, judgeAll } from './assets-fixtures.ts'
import { connect, deliver, delivery } from './business.kit.ts'

const studio = async () => { const w = await world(); await arrangeRecords(w); return { w, lin: await w.session('lin', 'claude_code', 'studio'), zhou: await w.session('zhou', 'codex', 'studio'), mei: await w.session('mei', 'codex', 'studio') } }
type Obj = Record<string, any>
const take = async (from: Session, keeper: Session, input: Obj): Promise<Obj> => accept(keeper, (await submit(from, input)).submission_id)
const details = (kind: keyof typeof complete, more: Obj) => ({ details: { ...complete[kind].details, ...more } })
const level = async (s: Session, ref: string) => (await s.call('get_version', { ref })).evidence_level
const preview = async (s: Session, input: Obj) => (await s.call('prepare_share', JSON.parse(JSON.stringify(input)))).preview
const gaps = async (s: Session, input: Obj): Promise<string[]> => (await preview(s, input)).not_ready.map((p: Obj) => `${p.field} ${p.rule}`)
const link = (s: Session, src: string, dst: string, relation: string, requirement = 'evidence') => s.call('link_assets', { src, dst, relation, requirement, basis: '测试关系' })
const edges = async (w: World, ref: string) => (await w.sql(`SELECT dst_type||':'||dst_id||'@'||dst_rev AS dst, relation, requirement FROM links WHERE src_type='asset' AND src_id||'@'||src_rev=$1 ORDER BY 1`, [ref])).map((l: Obj) => `${l['relation']} ${l['requirement']} ${l['dst']}`)

test('[D01] a maintainer who sees two facts contradict each other stops both, although their scopes are worded differently', async () => {
  const { w, lin, zhou, mei } = await studio(), only = { applicability: { ...applicability, task_kinds: ['spec'] } }; await judgeAll(w)
  const spec = (scope: string, statement: string, more: Obj = only) => share('knowledge', { title: `规格 ${statement}`, payload: { ...complete.knowledge.payload, scope }, details: { statement, source_digest: 'c'.repeat(64) }, ...more })
  const a = await take(lin, mei, spec('竖屏样片交付规格', '帧率二十五')), b = await take(lin, mei, spec('竖屏样片的交付规格', '帧率三十'))
  assert.deepEqual([a['conflicts'], b['conflicts']], [[], []], 'different wording is not compared by guessing')
  await approve(mei, mei, a['ref']); await approve(mei, mei, b['ref'])
  const cards = async () => (await zhou.call('suggest_assets', { task_kind: 'spec', explicit: true })).cards.map((c: Obj) => c['ref']).sort()
  assert.deepEqual(await cards(), [a['ref'], b['ref']].sort())
  const said = await link(mei, `asset:${a['ref']}`, `asset:${b['ref']}`, 'contradicted_by')
  assert.deepEqual([said.conflicts.length, said.conflicts[0].with, said.conflicts[0].issue_ids.length], [1, b['ref'], 2])
  assert.deepEqual(await cards(), [])
  assert.equal((await mei.call('get_version', { ref: a['ref'] })).conflicts[0].other.ref, b['ref'], 'both sides can be read together')
  // Said again from the other side it is the same conflict, not a second one.
  assert.deepEqual((await link(mei, `asset:${b['ref']}`, `asset:${a['ref']}`, 'contradicted_by')).conflicts[0].issue_ids.sort(), said.conflicts[0].issue_ids.sort())
  assert.equal((await w.sql(`SELECT count(*)::int AS n FROM issues WHERE issue_type='conflict'`))[0]!.n, 2)
  await mei.call('resolve_conflict', { issue_ids: said.conflicts[0].issue_ids, keep_ref: b['ref'], reason: '以后一份为准' })
  assert.deepEqual(await cards(), [b['ref']])
  // Said about a version that no longer counts, it only records the relation.
  const c = await take(lin, mei, spec('横屏规格', '帧率六十'))
  assert.equal((await link(mei, `asset:${c['ref']}`, `asset:${a['ref']}`, 'contradicted_by')).conflicts, undefined)
  assert.deepEqual(await cards(), [b['ref']])
})

test('[D01] what a proposal names as its basis is linked on acceptance, so a new specification marks it for another look', async () => {
  const { w, lin, mei } = await studio()
  const spec = await take(lin, mei, share('knowledge', { title: '交付规格' })), [id] = spec['ref'].split('@')
  await approve(mei, mei, spec['ref'])
  const without = await preview(lin, share('skill')), named = await preview(lin, share('skill', { source_ref: spec['ref'], ...details('skill', { goal: '找出重叠' }) }))
  assert.deepEqual([without.hints, named.hints], [['goal_missing', 'basis_missing'], []]); assert.deepEqual(without.not_ready, [], 'a hint stops nothing')
  const method = await take(lin, mei, share('skill', { title: '按规格导出', source_ref: spec['ref'] })), flow = await take(lin, mei, share('workflow', { source_ref: spec['ref'] }))
  assert.deepEqual([await edges(w, method['ref']), await edges(w, flow['ref'])], [[`derived_from evidence asset:${spec['ref']}`], [`derived_from evidence asset:${spec['ref']}`]])
  assert.deepEqual(await edges(w, (await take(lin, mei, share('judgment')))['ref']), ['derived_from evidence asset:failure@1', 'derived_from evidence asset:success@1'])
  assert.deepEqual(await edges(w, (await take(lin, mei, share('success')))['ref']), ['derived_from evidence asset:skill@1'])
  assert.deepEqual(await edges(w, (await take(lin, mei, share('decision', { source_ref: 'skill@1' })))['ref']), ['derived_from evidence asset:skill@1'], 'named twice, linked once')
  assert.deepEqual(await edges(w, (await take(lin, mei, share('skill', { source_ref: '客户邮件' })))['ref']), [], 'words are not a version')
  // A revision of the same asset does not rest on its own earlier version.
  assert.deepEqual(await edges(w, (await take(lin, mei, share('knowledge', { asset_id: id, base_revision: 1, source_ref: spec['ref'], ...details('knowledge', { statement: '帧率固定为三十' }) })))['ref']), [])
  await approve(mei, mei, `${id}@2`); await drainOutbox(w.env)
  const marked = (await mei.call('list_affected')).recorded.filter((r: Obj) => r['cause'] === 'superseded').map((r: Obj) => r['ref'])
  for (const ref of [method['ref'], flow['ref']]) assert(marked.includes(`asset:${ref}`), `${ref} in ${marked}`)
})

test('a skill that opens with a request for tools is marked in the preview, and grants nothing', async () => {
  const { lin } = await studio(), text = '---\nname: x\ndescription: y\nallowed-tools: Bash(git:*) Read\n---\n先校验起止'
  const p = await preview(lin, share('skill', { source_ref: 'knowledge@1', payload: { ...complete.skill.payload, steps: text }, ...details('skill', { goal: '找出重叠' }) }))
  assert.deepEqual([p.hints, p.not_ready], [['tool_grant'], []])
})

test('[D03] exceptions come back as written, and a step that waits for a check is not to be shown before it', async () => {
  const { lin, zhou, mei, w } = await studio()
  const exceptions = [{ when: '母版缺失', action: '找客户重新要', by: '制片', resume_at: 'master', source_ref: 'failure@1' }], steps = [...complete.workflow.details['ordered_steps'], { id: 'internal', action: '核对内部状态', reveal_after: 'deliver' }]
  assert.deepEqual(await gaps(lin, share('workflow', details('workflow', { exceptions: [{ ...exceptions[0], source_ref: 'ghost@1' }] }))), ['details.exceptions ref_unavailable'])
  const { ref } = await take(lin, mei, share('workflow', details('workflow', { ordered_steps: steps, exceptions }))); await markVerified(w, ref)
  const early = await zhou.call('check_workflow', { ref, next_step: 'deliver' }), later = await zhou.call('check_workflow', { ref, next_step: 'internal', confirmed: ['deliver'] })
  assert.deepEqual([early.exceptions, early.later], [exceptions, [{ step: 'internal', after: 'deliver', notice: '稍后可见' }]])
  assert.doesNotMatch(JSON.stringify(early), /核对内部状态/)
  assert.deepEqual([later.can_continue, later.exceptions, later.later], [true, exceptions, undefined])
  assert.deepEqual(await edges(w, ref), ['derived_from evidence asset:failure@1'], 'the approved record an exception was taken from')
})

test('[D05] a success counts only with an independent pass of that method in that environment, or an accepted delivery', async () => {
  const { w, lin, mei, zhou } = await studio()
  const review = (id: string, o: Obj = {}) => { const r = { env: 'env-1', target: 'skill', rev: 1, kind: 'human', independent: true, verdict: 'pass', hard: false, sample: id, ...o }; return w.sql(`INSERT INTO reviews(org_id,review_id,env_id,target_type,target_id,target_rev,sample_digest,rubric_ref,reviewer_id,reviewer_kind,independent,verdict,hard_failure,reasons) VALUES ('studio',$1,$2,$3,$4,$5,$6,'judgment@1','user_zhou',$7,$8,$9,$10,'x')`,
    [id, r.env, r.target === 'subtitle-check' ? 'capability' : 'asset', r.target, r.rev, r.sample, r.kind, r.independent, r.verdict, r.hard]) }
  await w.sql(`INSERT INTO environments(org_id,env_id,provider,model,client,confidence,fingerprint,reported_by) VALUES ('studio','env-2','p','m','codex','reported','f2','user_zhou')`)
  for (const id of ['d-07', 'd-08']) await zhou.call('report_use', { explicit: true, ref: 'asset:skill@1', purpose: 'internal_production', task_alias: '第七集', env_id: 'env-1', delivery: delivery(id) })       // a receipt proves only what was used for it
  const at = async (result_ref: string, more: Obj = {}) => level(mei, (await take(lin, mei, share('success', { title: `案例 ${result_ref}`, ...details('success', { result_ref }), ...more })))['ref'])
  assert.notEqual(await at('rev-1'), 'unverified')
  await review('part', { target: 'subtitle-check', rev: 1 }); assert.notEqual(await at('part'), 'unverified', 'a review of the capability that contains the method')
  for (const [id, o] of Object.entries({ failed: { verdict: 'fail', sample: 'other' }, model: { kind: 'model' }, own: { independent: false }, elsewhere: { env: 'env-2' }, nowhere: { env: null }, another: { target: 'judgment' } } as Record<string, Obj>)) { await review(id, o); assert.equal(await at(id), 'unverified', id) }
  for (const ref of ['skill@1', 'knowledge@1']) assert.equal(await at(ref), 'unverified', 'an asset is no result, least of all the method itself')
  await review('pro'); await review('contra', { verdict: 'fail', sample: 'pro' }); assert.equal(await at('pro'), 'unverified', 'disputed on the same sample')

  const c = await connect(w, mei), yes = await deliver(w, c), no = await deliver(w, c, { event_id: 'e-18', delivery_id: 'd-08', status: 'rejected' })
  assert.deepEqual([await at(yes) !== 'unverified', await at(no)], [true, 'unverified'])
  await deliver(w, c, { event_id: 'e-19', source_revision: 2, status: 'withdrawn' }); assert.equal(await at(yes), 'unverified', 'acceptance was taken back')
})

test('[D06] a failure is confirmed only if its reproduction leads to a record', async () => {
  const { w, lin, zhou, mei } = await studio()
  const at = async (reproducer_ref: string) => level(mei, (await take(lin, mei, share('failure', { title: `失败 ${reproducer_ref}`, ...details('failure', { reproducer_ref }) })))['ref'])
  const { use_id } = await zhou.call('report_use', { explicit: true, ref: 'asset:skill@1', purpose: 'internal_production', task_alias: '第七集' }), { feedback_id } = await zhou.call('give_feedback', { use_id, note: '相接的两条被误报' })
  await w.sql(`INSERT INTO issues(org_id,issue_id,target_type,target_id,target_rev,issue_type,severity) VALUES ('studio','issue-1','asset','skill',1,'failure','normal')`)
  await w.sql(`INSERT INTO learning_events(org_id,source,event_id,digest,issue_id,attempt_alias,reported_by) VALUES ('studio','ci','run-142','d','issue-1','a1','user_zhou')`)
  for (const ref of ['skill@1', 'rev-1', `feedback:${feedback_id}`, 'issue-1', 'run-142']) assert.notEqual(await at(ref), 'unverified', ref)
  for (const ref of ['xx', 'feedback:none', 'skill@99']) assert.equal(await at(ref), 'unverified', ref)
})

test('[D07] a decision needs its grounds before acceptance, and says afterwards who approved it and when', async () => {
  const { w, lin, zhou, mei } = await studio()
  const { rationale: _r, evidence_refs: _e, rejected: _x, ...bare } = complete.decision.details
  assert.deepEqual(((await rejects(lin.call('prepare_share', share('decision', { details: bare })), 'INVALID')).details!['missing'] as Obj[]).map((p) => `${p['field']} ${p['rule']}`).sort(), ['details.evidence_refs required', 'details.rationale required'])
  assert.deepEqual(await gaps(lin, share('decision', details('decision', { evidence_refs: ['ghost@1'] }))), ['details.evidence_refs ref_unavailable'])
  const { ref } = await take(lin, mei, share('decision'))
  assert.equal((await mei.call('get_version', { ref })).approval, null, 'nobody yet')
  await approve(mei, mei, ref)
  const { approval } = await zhou.call('get_version', { ref }), [logged] = await w.sql(`SELECT at FROM audit_log WHERE action='version.approved' AND object_ref=$1`, [ref])
  assert.deepEqual([approval.by, new Date(approval.at).toISOString()], ['mei', logged!.at.toISOString()])
  // Older decisions have neither field nor record. They stay readable.
  const old = await zhou.call('get_version', { ref: 'decision@1' }); assert.deepEqual([old.kind, old.approval], ['decision', null])
  assert.equal((await zhou.call('get_version', { ref: 'skill@1' })).approval, undefined)
})

test('[D08] an outcome that differs from the ledger in definition, currency or counts is not accepted', async () => {
  const { w, lin, mei } = await studio()
  const base = { source: 'ledger', batch: 'b-1', method: 'asset:skill@1', currency: 'CNY', definition: 'accepted-cut@1', market: 'demo', cohort: 'c1', window: { days: 7, from: '2026-12-01T00:00:00Z', to: '2026-12-08T00:00:00Z' }, values: { submitted: 20, accepted: 16, total_minor: 80000 } }
  await mei.call('record_outcome', base)
  const outcome = (more: Obj, batch = 'b-1') => share('outcome', { title: `结果 ${JSON.stringify(more)}`, payload: { ...complete.outcome.payload, batch }, ...details('outcome', { batch_ref: `ledger/${batch}`, definition_rev: 'accepted-cut@1', accepted_count: 16, total_count: 20, ...more }) })
  assert.deepEqual(await gaps(mei, outcome({})), [])
  for (const [more, want] of [[{ accepted_count: 15 }, 'details.accepted_count count_mismatch'], [{ total_count: 21 }, 'details.total_count count_mismatch'], [{ definition_rev: 'accepted-cut@2' }, 'details.definition_rev definition_mismatch'],
    [{ unit: 'USD cents' }, 'details.unit currency_mismatch'], [{ unit: '美元/条' }, 'details.unit currency_mismatch']] as [Obj, string][]) {
    assert.deepEqual(await gaps(mei, outcome(more)), [want])
    await rejects(accept(mei, (await submit(mei, outcome(more))).submission_id), 'NOT_READY')
  }
  for (const unit of ['分/条', '元/条', '人民币分', '百分比']) assert.deepEqual(await gaps(mei, outcome({ unit })), [], unit)
  // A correction in the ledger counts from then on; an unknown figure is not a zero.
  await mei.call('record_outcome', { ...base, revision: 2, values: { submitted: 20, accepted: 14, total_minor: 80000 } })
  assert.deepEqual([await gaps(mei, outcome({})), await gaps(mei, outcome({ accepted_count: 14 }))], [['details.accepted_count count_mismatch'], []])
  await mei.call('record_outcome', { ...base, batch: 'b-2', values: { submitted: 5, total_minor: 100 } })
  assert.deepEqual(await gaps(mei, outcome({ accepted_count: 0, total_count: 5 }, 'b-2')), ['details.accepted_count count_mismatch'])
  // Where the finished pieces are listed, receipts decide.
  const c = await connect(w, mei); await deliver(w, c); await deliver(w, c, { event_id: 'e-18', delivery_id: 'd-08', status: 'rejected' })
  await mei.call('record_outcome', { ...base, batch: 'b-3', values: { submitted: 2, accepted: 2, total_minor: 100 }, deliveries: [delivery(), delivery('d-08')] })
  assert.deepEqual([await gaps(mei, outcome({ accepted_count: 2, total_count: 2 }, 'b-3')), await gaps(mei, outcome({ accepted_count: 1, total_count: 2 }, 'b-3'))], [['details.accepted_count count_mismatch'], []])
  // A member gets the same answer for right and wrong counts, and one answer for everything else.
  const right = await gaps(lin, outcome({ accepted_count: 14 })), wrong = await gaps(lin, outcome({ accepted_count: 13 }))
  assert.deepEqual([right, wrong], [['details.accepted_count keeper_checks_counts'], ['details.accepted_count keeper_checks_counts']])
  for (const more of [{ definition_rev: 'x@1' }, { unit: 'USD' }]) assert.deepEqual(await gaps(lin, outcome({ ...more, accepted_count: undefined, total_count: undefined })), ['details.batch_ref ref_unavailable'])
  assert.equal((await take(lin, mei, outcome({ accepted_count: 14 })))['status'], 'accepted')
})

test('[D10] an improvement names a proposal that exists and a verified version to go back to', async () => {
  const { lin, zhou, mei } = await studio(), learning = (more: Obj, payload: Obj = {}) => share('learning', { payload: { ...complete.learning.payload, ...payload }, ...details('learning', more) })
  assert.deepEqual(await gaps(lin, learning({ proposal_ref: 'zzz' })), ['details.proposal_ref ref_unavailable'])
  const mine = (await submit(lin, share('skill', { title: '改进方法' }))).submission_id
  assert.deepEqual([await gaps(lin, learning({ proposal_ref: mine })), await gaps(mei, learning({ proposal_ref: mine }))], [[], []])
  assert.deepEqual(await gaps(zhou, learning({ proposal_ref: mine })), ['details.proposal_ref ref_unavailable'], 'somebody else\'s proposal is not hinted at')
  const { ref } = await accept(mei, mine), back = (r: string) => learning({ rollback_ref: r }, { rollback_ref: r })
  assert.deepEqual(await gaps(mei, back(ref)), ['details.rollback_ref rollback_not_verified'])
  assert.deepEqual(await gaps(lin, back('ghost@1')), ['payload.rollback_ref ref_unavailable', 'details.rollback_ref ref_unavailable'])
  assert.deepEqual(await gaps(zhou, back(ref)), ['payload.rollback_ref ref_unavailable', 'details.rollback_ref ref_unavailable'], 'its state is not told to someone who may not see it')
})

test('a relation points only at the kinds it is about, and an old revision does not replace a newer one', async () => {
  const { w, lin, mei } = await studio()
  const before = await w.sql('SELECT count(*)::int AS n FROM links')
  for (const [relation, dst] of [['validated_by', 'resource@1'], ['validated_by', 'failure@1'], ['contradicted_by', 'success@1'], ['uses_resource', 'skill@1'], ['produced_outcome', 'success@1'], ['governed_by', 'failure@1']]) await rejects(link(mei, 'asset:workflow@1', `asset:${dst}`, relation!), 'INVALID')
  await rejects(link(mei, 'asset:workflow@1', 'capability:subtitle-check@1', 'validated_by'), 'INVALID')
  assert.deepEqual(await w.sql('SELECT count(*)::int AS n FROM links'), before)
  for (const [relation, dst] of [['validated_by', 'success@1'], ['contradicted_by', 'failure@1'], ['contradicted_by', 'outcome@1'], ['uses_resource', 'resource@1'], ['produced_outcome', 'outcome@1'], ['governed_by', 'judgment@1'], ['governed_by', 'knowledge@1'], ['governed_by', 'decision@1'], ['derived_from', 'learning@1']]) await link(mei, 'asset:workflow@1', `asset:${dst}`, relation!)
  await take(lin, mei, share('knowledge', { asset_id: 'knowledge', base_revision: 1 }))
  await rejects(link(mei, 'asset:knowledge@1', 'asset:knowledge@2', 'supersedes'), 'INVALID')
  await link(mei, 'asset:knowledge@2', 'asset:knowledge@1', 'supersedes')
  // Parts that are merely helpful are no longer recorded as resources unless they are.
  await mei.call('create_capability', { capability_id: 'extra', title: '附加检查', scope: '单轨字幕', applicability: { task_kinds: ['subtitle_check'], languages: ['zh'], markets: ['demo'] }, required: ['skill@1'], optional: ['workflow@1', 'resource@1'] })
  assert.deepEqual(await w.sql(`SELECT dst_id, relation FROM links WHERE src_id='extra' AND requirement='optional' ORDER BY 1`), [{ dst_id: 'resource', relation: 'uses_resource' }, { dst_id: 'workflow', relation: 'derived_from' }])
})

test('a judgment keeps the questions it leaves open', async () => {
  const { lin, mei } = await studio(), open_questions = ['旁白算不算提前泄露']
  const { ref } = await take(lin, mei, share('judgment', details('judgment', { open_questions })))
  assert.deepEqual((await mei.call('get_version', { ref })).details.open_questions, open_questions)
})
