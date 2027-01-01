/** What happens after a problem was closed, moved or stopped: follow-ups, split issues, changed sources, and what a person is told on opening the organization. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { rejects, world, type Session, type World } from '../harness.ts'
import { accept, applicability, approve, complete, markVerified, share, submit, traces } from './assets-fixtures.ts'
import { drainOutbox } from '#domain/worker.ts'

const DAY = 86_400_000
/** Two days pass, so every session is opened again. */
async function studio() {
  const w = await world(); await w.join('ana', 'studio', ['member', 'maintainer'])
  const at = (u: string) => w.session(u, 'claude_code', 'studio')
  return { w, at, mei: await at('mei'), ana: await at('ana'), zhou: await at('zhou'), lin: await at('lin') }
}
let n = 0
const report = (s: Session, more: Record<string, unknown> = {}) => s.call('record_learning_event', { source: 'companion', event_id: `loop-${++n}`, target: 'capability:subtitle-check@1', issue_type: 'boundary_false_positive', severity: 'normal', attempt_alias: `try-${n}`, trait: 'touching', ...more })
const issueOf = async (s: Session, id: string) => (await s.call('list_issues')).issues.find((i: any) => i.issue_id === id)
const close = (w: World, s: Session, issue_id: string, follow_up_by = 'zhou', days = 2) => s.call('close_issue', { issue_id, changed: '首尾相接不再误报。', follow_up_by, watch_until: new Date(w.clock.getTime() + days * DAY).toISOString() })
/** Selects the organization the way a person does, and returns what the opened session is told. */
async function open(w: World, user: string) {
  const s = await w.connect(user), verifier = 'v'.repeat(43), challenge = createHash('sha256').update(verifier).digest('base64url'), sel = await s.call('select_org', { org_id: 'studio', challenge })
  assert.equal(sel.attention, undefined, 'nothing is said before the person has approved')
  await w.env.db.tx({ user: s.user }, (tx) => tx.run(`UPDATE context_intents SET status='approved' WHERE id=$1`, [sel.binding_id]))
  return s.call('redeem_context', { binding_id: sel.binding_id, verifier })
}

test('a closed issue whose watch has ended is due, for its maintainers and the person who agreed to look, until somebody says how it went', async () => {
  const { w, at, mei, zhou } = await studio(), { issue_id } = await report(zhou)
  await close(w, mei, issue_id)
  assert.deepEqual((await mei.call('list_due_reviews')).follow_ups, [], 'not before the watch ends')
  await rejects(zhou.call('record_follow_up', { issue_id, result: 'held', note: '用了三次，没有再出现。' }), 'PRECONDITION')
  w.advance(2 * 24 * 60 + 1); const [mei2, zhou2, lin2] = [await at('mei'), await at('zhou'), await at('lin')]
  const [due] = (await mei2.call('list_due_reviews')).follow_ups
  assert.deepEqual([due.issue_id, due.target, due.follow_up_by, due.still_member, due.mine], [issue_id, 'capability:subtitle-check@1', 'zhou', true, false])
  assert.deepEqual((await zhou2.call('list_due_reviews')).follow_ups.map((f: any) => [f.issue_id, f.mine]), [[issue_id, true]])
  assert.deepEqual((await lin2.call('list_due_reviews')).follow_ups, [], 'other members are not concerned')
  assert.deepEqual((await open(w, 'zhou')).attention, { stopped_uses: 0, proposals: 0, follow_ups: 1, refs: [issue_id], message: `1 个已关闭的问题等你回访。可以在这里处理：https://a2a.test/do/report/${issue_id}` })
  await rejects(lin2.call('record_follow_up', { issue_id, result: 'held', note: '看起来没有问题。' }), 'NOT_FOUND')
  await rejects(zhou2.call('record_follow_up', { issue_id, result: 'held', note: '待补待补'.slice(0, 2) }), 'INVALID')
  assert.equal((await zhou2.call('record_follow_up', { issue_id, result: 'not_observed', note: '这两天没有用到。' })).status, 'closed')
  await rejects(zhou2.call('record_follow_up', { issue_id, result: 'held', note: '改口说没有再出现。' }), 'CONFLICT')
  assert.deepEqual((await mei2.call('list_due_reviews')).follow_ups, [])
  const seen = await issueOf(mei2, issue_id); assert.deepEqual([seen.follow_up_result, seen.follow_up_note], ['not_observed', '这两天没有用到。'])
  assert.equal((await open(w, 'zhou')).attention, undefined)
  // The next closing starts its own watch.
  await report(zhou2); await close(w, mei2, issue_id)
  assert.equal((await issueOf(mei2, issue_id)).follow_up_result, null)
  assert.deepEqual(await zhou2.call('record_follow_up', { issue_id, result: 'recurred', note: '今天又出现一次误报。' }), { issue_id, result: 'recurred', status: 'reopened' })
  assert.equal((await issueOf(mei2, issue_id)).status, 'reopened')
  // Somebody who has left cannot look; whoever is due to act sees that.
  await close(w, mei2, issue_id); await zhou2.confirmed('leave_org', { org_id: 'studio' }); w.advance(2 * 24 * 60 + 1)
  assert.equal((await (await at('mei')).call('list_due_reviews')).follow_ups[0].still_member, false)
})

test('a mixed issue is split: both sides are counted again, the reports stay untouched, and a resent one follows its report', async () => {
  const { w, mei, ana, zhou } = await studio(), a = 'try-a', b = 'try-b'
  const first = await report(zhou, { event_id: 's1', attempt_alias: a }), other = { source: 'companion', event_id: 's2', target: 'capability:subtitle-check@1', issue_type: 'boundary_false_positive', severity: 'critical', attempt_alias: b, trait: 'touching', evidence: { observed: '漏报' } }
  await zhou.call('record_learning_event', other); await report(zhou, { event_id: 's3', attempt_alias: b })
  const stored = () => w.sql('SELECT * FROM learning_events ORDER BY event_id'), before = await stored()
  const move = (more: object = {}) => ({ issue_id: first.issue_id, events: [{ source: 'companion', event_id: 's2' }, { source: 'companion', event_id: 's3' }], issue_type: 'missed_overlap', reason: '这两条是漏报，原因不同。', ...more })
  await rejects(zhou.call('split_issue', move()), 'FORBIDDEN'); await rejects(ana.call('split_issue', move()), 'FORBIDDEN')
  await rejects(mei.call('split_issue', move({ events: [{ source: 'companion', event_id: 'none' }] })), 'NOT_FOUND')
  await rejects(mei.call('split_issue', move({ events: ['s1', 's2', 's3'].map((event_id) => ({ source: 'companion', event_id })) })), 'INVALID')
  await rejects(mei.call('split_issue', move({ issue_type: undefined, trait: 'touching' })), 'CONFLICT')
  const r = await mei.call('split_issue', move())
  assert.deepEqual([r.occurrences, r.new_occurrences, r.moved], [1, 1, 2], 'two reports of one attempt are one failure')
  assert.deepEqual(await stored(), before)
  const [left, moved] = [await issueOf(mei, first.issue_id), await issueOf(mei, r.new_issue_id)]
  assert.deepEqual([left.occurrences, left.severity, left.attempts.map((x: any) => x.event_id)], [1, 'normal', ['s1']])
  assert.deepEqual([moved.occurrences, moved.severity, moved.issue_type, moved.trait, moved.attempts.map((x: any) => x.event_id).sort()], [1, 'critical', 'missed_overlap', '', ['s2', 's3']])
  assert.equal((await zhou.call('record_learning_event', other)).issue_id, r.new_issue_id)
  assert.deepEqual(new Set((await zhou.call('my_feedback_receipts')).receipts.map((x: any) => x.issue_type)), new Set(['boundary_false_positive', 'missed_overlap']))
  // Who moved what, and why, is kept and cannot be rewritten.
  assert.deepEqual((await w.sql('SELECT event_id, from_issue, to_issue, reason, moved_by FROM learning_event_moves ORDER BY event_id')).map((m) => Object.values(m)), ['s2', 's3'].map((e) => [e, first.issue_id, r.new_issue_id, '这两条是漏报，原因不同。', 'user_mei']))
  await assert.rejects(w.env.db.tx({ user: 'user_mei', org: 'studio' }, (tx) => tx.run(`UPDATE learning_event_moves SET reason='x'`)))
  for (const [user, org, rows] of [['user_lin', 'guild', 0], ['user_mei', 'studio', 2]] as const) assert.equal((await w.env.db.tx({ user, org }, (tx) => tx.rows('SELECT 1 FROM learning_event_moves'))).length, rows)
  assert.deepEqual(await w.env.db.tx({ user: 'user_lin', org: 'guild' }, (tx) => tx.rows('SELECT 1 FROM learning_events_now')), [], 'the view keeps organizations apart as well')
  assert.equal((await w.sql(`SELECT detail FROM audit_log WHERE action='issue.split'`)).length, 1)
})

test('splitting never lifts a stop: the side with the critical report keeps the confirmation', async () => {
  const { w, mei, zhou } = await studio(), target = 'capability:subtitle-check@1'
  const bad = await report(mei, { event_id: 'k1', severity: 'critical' }); await report(zhou, { event_id: 'k2' })
  const stops = async () => (await mei.call('get_capability', { capability_id: 'subtitle-check', revision: 1 })).items[0], confirmed = async (id: string) => (await w.sql('SELECT confirmed_at IS NOT NULL AS yes FROM issues WHERE issue_id=$1', [id]))[0].yes
  const before = await stops()
  assert.equal(await confirmed(bad.issue_id), true)
  const r = await mei.call('split_issue', { issue_id: bad.issue_id, events: [{ source: 'companion', event_id: 'k1' }], trait: 'nested', reason: '这条是另一种情况。' })
  const [left, moved] = [await issueOf(mei, bad.issue_id), await issueOf(mei, r.new_issue_id)]
  assert.deepEqual([left.severity, await confirmed(bad.issue_id), moved.severity, await confirmed(r.new_issue_id)], ['normal', false, 'critical', true]); assert.equal(moved.target, target)
  assert.deepEqual(await stops(), before); assert.match(JSON.stringify(before), /open_critical|critical|关键问题/)
})

test('[D01] a changed source puts the facts that name it, and what needs or cites them, on the list to check again', async () => {
  const { w, mei, zhou, lin } = await studio(), [old, next] = ['a'.repeat(64), 'b'.repeat(64)]
  const fact = (await accept(mei, (await submit(lin, share('knowledge'))).submission_id)).ref as string; await markVerified(w, fact)
  const secret = (await accept(mei, (await submit(zhou, share('knowledge', { title: '限定资料', audience: 'restricted', reader_ids: ['user_zhou'] }))).submission_id)).ref as string
  await mei.call('create_capability', { capability_id: 'spec-check', title: '规格核对', scope: '交付规格', applicability, required: [fact] })
  await rejects(zhou.call('report_source_change', { old_digest: old, new_digest: next }), 'FORBIDDEN')
  await rejects(mei.call('report_source_change', { old_digest: old, new_digest: old }), 'INVALID')
  assert.deepEqual((await mei.call('report_source_change', { old_digest: 'c'.repeat(64), new_digest: next })).status, 'nothing_found')
  const said = await mei.call('report_source_change', { old_digest: old, new_digest: next }); assert.equal(said.status, 'queued'); assert.ok(said.facts.includes(fact))
  await drainOutbox(w.env)
  const changed = async (s = mei) => (await s.call('list_affected')).recorded.filter((r: any) => r.cause === 'source_changed').map((r: any) => r.ref).sort()
  const listed = await changed(); assert.ok(listed.includes(`asset:${fact}`) && listed.includes('capability:spec-check@1'), listed.join())
  assert.equal((await mei.call('get_version', { ref: fact })).status, 'verified', 'nothing is stopped by itself')
  // A maintainer who may not see the restricted fact is not told that it exists, although it is marked.
  await w.join('nora', 'studio', ['member', 'maintainer']); const nora = await w.session('nora', 'codex', 'studio')
  assert.equal((await nora.call('report_source_change', { old_digest: old, new_digest: 'd'.repeat(64) })).facts.includes(secret), false); assert.equal(JSON.stringify(await nora.call('list_affected')).includes(secret.split('@')[0]!), false)
  assert.equal((await w.sql(`SELECT 1 FROM outbox WHERE payload->>'ref'=$1`, [`asset:${secret}`])).length, 2)
  // Once the fact has a newer version that rests on another source, the old mark has been answered.
  const asset_id = fact.split('@')[0]!, two = (await accept(mei, (await submit(lin, share('knowledge', { asset_id, base_revision: 1, details: { ...complete.knowledge.details, source_digest: next } }))).submission_id)).ref; await markVerified(w, two)
  assert.deepEqual((await changed()).filter((r: string) => r === `asset:${fact}`), [])
})

test('a person hears on opening the organization that versions they used are stopped and what waits for them, and only that', async () => {
  const { w, mei, zhou, lin } = await studio()
  const use = (s: Session, ref: string) => s.call('report_use', { explicit: true, ref, purpose: 'internal_production', task_alias: '第七集检查' })
  await use(zhou, 'asset:skill@1'); await use(zhou, 'asset:knowledge@1'); await use(lin, 'asset:skill@1')
  assert.deepEqual((await zhou.call('my_affected_uses')).uses, []); assert.equal((await open(w, 'zhou')).attention, undefined, 'nothing to say, so nothing is said')
  await mei.confirmed('suspend_version', { ref: 'skill@1', reason: 'critical_failure' })
  const mine = (await zhou.call('my_affected_uses')).uses; assert.deepEqual(mine.map((u: any) => [u.ref, u.state]), [['asset:skill@1', 'suspended']])
  assert.deepEqual((await mei.call('my_affected_uses')).uses, [], 'only the caller\'s own uses')
  const told = { stopped_uses: 1, proposals: 0, follow_ups: 0, refs: ['asset:skill@1'], message: '你用过的 1 个版本现在不能继续使用。' }, { stopped, ...first } = (await open(w, 'zhou')).attention
  assert.deepEqual(first, told); assert.deepEqual(stopped.map((x: any) => [x.ref, x.own_uses]), [['asset:skill@1', 1]], 'by its name, the first time'); assert.deepEqual((await open(w, 'zhou')).attention, told)
  // A proposal waits for whoever has to decide on it, not for its author or for other members.
  const { submission_id } = await submit(lin, share('skill', { title: '待审技能' }))
  const news = (await open(w, 'mei')).attention; assert.deepEqual([news.proposals, news.refs], [1, [submission_id]]); assert.doesNotMatch(JSON.stringify(news), /待审技能|lin/)
  assert.deepEqual((await mei.call('list_submissions', { waiting_for_me: true })).items.map((i: any) => i.submission_id), [submission_id])
  for (const s of [lin, zhou]) assert.deepEqual((await s.call('list_submissions', { waiting_for_me: true })).items, [])
  assert.equal((await open(w, 'lin')).attention.proposals, 0)
  // While only owners may enter, nobody else is told anything about the inside.
  await w.sql(`UPDATE orgs SET access_paused=true WHERE id='studio'`)
  assert.equal((await open(w, 'zhou')).attention, undefined); assert.equal((await open(w, 'mei')).attention.proposals, 1, 'an owner still is')
  await w.sql(`UPDATE orgs SET access_paused=false WHERE id='studio'`)
  // A connection fixed to one organization hears it from select_org itself.
  const fixed = await (await w.connect('zhou', 'other', { singleOrg: 'studio' })).call('select_org', { org_id: 'studio', challenge: 'x'.repeat(43) })
  assert.deepEqual([fixed.status, fixed.attention.stopped_uses], ['already_bound', 1])
})

test('a stopped version the person has lost all access to is neither named nor counted', async () => {
  const { w, mei, zhou } = await studio(), { ref } = await accept(mei, (await submit(zhou, share('skill', { audience: 'restricted', reader_ids: ['user_zhou', 'user_lin'] }))).submission_id); await markVerified(w, ref)
  const lin = await w.session('lin', 'claude_code', 'studio'), asset_id = ref.split('@')[0]!
  await lin.call('report_use', { explicit: true, ref: `asset:${ref}`, purpose: 'internal_production', task_alias: 't' }); await mei.confirmed('suspend_version', { ref, reason: 'critical_failure' })
  assert.equal((await lin.call('my_affected_uses')).uses.length, 1)
  await mei.call('revoke_access', { asset_id, user_id: 'user_lin' })
  assert.deepEqual((await lin.call('my_affected_uses')).uses, []); assert.equal((await open(w, 'lin')).attention, undefined)
})

test('the preview of a change shows when it will be undone, which issues are open and what was sent back before, without names or reasons', async () => {
  const { w, mei, zhou, lin } = await studio(), { issue_id } = await report(zhou, { target: 'asset:skill@1' })
  const change = { baseline_ref: 'skill@1', ...complete.skill, applicability, origin: { org_id: 'studio' }, counterexample: { input: '[0,1000) 与 [1000,1800)', expected: '不重叠', observed: '提示重叠' }, expected_change: '相邻不再误报', regression_refs: ['failure@1'], rollback_ref: 'skill@1', rollback_when: '一周内误报两次' }
  const { rollback_when, ...without } = change
  await rejects(lin.call('propose_change', without), 'INVALID'); await rejects(lin.call('propose_change', { ...change, rollback_when: '待定' }), 'INVALID')
  const one = await lin.call('propose_change', change)
  assert.equal(one.preview.change.rollback_when, rollback_when); assert.deepEqual(one.preview.open_issues, [{ issue_id, issue_type: 'boundary_false_positive', severity: 'normal', occurrences: 1 }]); assert.deepEqual(one.preview.earlier_rejections, [])
  await lin.approve(one.intent_id); const { submission_id } = await lin.call('commit_share', { intent_id: one.intent_id })
  assert.equal((await mei.call('get_submission', { submission_id })).content.change.rollback_when, rollback_when)
  await mei.call('resolve_submission', { submission_id, expected_version: 1, decision: 'reject', reason: '绝不外传的理由', reason_code: 'wrong' })
  const again = await zhou.call('propose_change', { ...change, expected_change: '另一种说法' })
  assert.deepEqual(again.preview.earlier_rejections, [{ reason_code: 'wrong', date: '2026-12-24', same_content: true }]); assert.doesNotMatch(JSON.stringify(again.preview), /绝不外传/)
  const other = await zhou.call('propose_change', { ...change, payload: { ...complete.skill.payload, steps: '先排序，再逐对比较' } }); assert.equal(other.preview.earlier_rejections[0].same_content, false)
  // One that was made for chosen people only is known to its own submitter, not to the others.
  await w.sql(`UPDATE submissions SET audience='restricted'`)
  assert.deepEqual((await zhou.call('propose_change', change)).preview.earlier_rejections, []); assert.equal((await lin.call('propose_change', change)).preview.earlier_rejections.length, 1)
  // An open issue does not stop the change, and a closed one is no longer shown.
  await close(w, mei, issue_id); assert.deepEqual((await zhou.call('propose_change', change)).preview.open_issues, [])
})

test('ordinary shares are measured apart from changes, with the time people took to confirm and the shares taken back as a mistake', async () => {
  const { w, mei, lin } = await studio(), window = () => ({ from: '2026-12-24T00:00:00Z', until: new Date(w.clock.getTime() + DAY).toISOString() })
  const empty = await mei.call('correction_summary', window())
  assert.deepEqual([empty.shares.accepted.rate, empty.confirmation, empty.mistaken_shares], [null, { measured: 0, unknown: 0, median_seconds: null }, { count: 0, withdrawn_without_reason: 0 }])
  for (const u of ['p1', 'p2', 'p3', 'p4']) await w.join(u, 'studio')
  const people = [lin, ...await Promise.all(['p1', 'p2', 'p3', 'p4'].map((u) => w.session(u, 'codex', 'studio')))], made: string[] = []
  for (const [i, s] of people.entries()) {
    if (i === 4) assert.equal((await mei.call('correction_summary', window())).confirmation.median_seconds, null, 'four people are too few to say')
    const p = await s.call('prepare_share', share('skill', { title: `第 ${i} 个`, payload: { ...complete.skill.payload, steps: `步骤 ${i}` } })); w.advance(i + 1)
    await s.approve(p.intent_id); made.push((await s.call('commit_share', { intent_id: p.intent_id })).submission_id)
  }
  await accept(mei, made[0]!)
  await people[1]!.call('withdraw_submission', { submission_id: made[1], reason: 'shared_by_mistake' }); await people[2]!.call('withdraw_submission', { submission_id: made[2] })
  const r = await mei.call('correction_summary', window())
  assert.deepEqual(r.confirmation, { measured: 5, unknown: 0, median_seconds: 180 }); assert.deepEqual(r.mistaken_shares, { count: 1, withdrawn_without_reason: 1 })
  assert.deepEqual([r.reviewed, r.shares.reviewed, r.shares.pending, r.shares.withdrawn, r.shares.accepted], [0, 1, 2, 2, { count: 1, rate: 1 }])
  await w.sql(`UPDATE submissions SET confirm_seconds=NULL WHERE submission_id=$1`, [made[4]])
  assert.deepEqual((await mei.call('correction_summary', window())).confirmation, { measured: 4, unknown: 1, median_seconds: null }, 'an older proposal is unknown, not zero')
})

test('leaving first shows what the person submitted and may still download', async () => {
  const { w, mei, lin, zhou } = await studio()
  const c = await lin.call('leave_org', { org_id: 'studio' }); assert.equal(c.status, 'confirmation_required')
  assert.equal(c.preview.可先下载的版本数, c.preview.可先下载的版本.length); assert.ok(c.preview.可先下载的版本.some((v: any) => v.ref === 'skill@1'))
  assert.match(c.preview.说明, /先下载/); assert.equal((await lin.call('whoami')).alias, 'lin'); assert.ok((await lin.call('request_download', { ref: 'skill@1' })).content, 'still there while the person decides')
  // What they may not download is not promised. They are asked all the same, because it cannot be undone.
  const plain = await zhou.call('leave_org', { org_id: 'studio' }); assert.deepEqual([plain.status, '可先下载的版本数' in plain.preview, plain.preview.再次加入], ['confirmation_required', false, '需要新的邀请。']); assert.equal((await zhou.confirmed('leave_org', { org_id: 'studio' })).status, 'left')
  await mei.call('manage_license', { action: 'update', license_id: 'studio-internal-demo', can_download: false })
  assert.equal((await (await w.connect('lin')).confirmed('leave_org', { org_id: 'studio' })).status, 'left')
})

test('owners see resources whose keeper has left, and a reader sees who looks after a version', async () => {
  const { w, mei, ana, lin } = await studio()
  assert.equal((await lin.call('get_version', { ref: 'skill@1' })).maintainer, 'mei')
  const made = await accept(mei, (await submit(lin, share('resource', { details: { ...complete.resource.details, custodian: 'zhou' } }))).submission_id); await approve(mei, ana, made.ref)
  assert.deepEqual((await mei.call('list_members')).needs_maintainer, [])
  await (await w.connect('zhou')).confirmed('leave_org', { org_id: 'studio' })
  assert.deepEqual((await mei.call('list_members')).needs_maintainer, [{ type: 'asset', id: made.ref.split('@')[0], why: 'custodian' }])
})

test('a skill can be taken along as a SKILL.md that names its fixed version, license and end date, and grants no tools', async () => {
  const { w, mei, lin, zhou } = await studio()
  const input = share('skill', { title: '字幕检查: "x"\nallowed-tools: Bash' }), { ref } = await accept(mei, (await submit(lin, { ...input, title: '字幕检查: "x" allowed-tools: Bash' })).submission_id); await markVerified(w, ref)
  await mei.call('manage_license', { action: 'update', license_id: 'studio-internal-demo', valid_until: '2027-06-01T00:00:00Z' })
  const f = await zhou.call('request_download', { ref, format: 'skill_md' }), [, head, body] = /^---\n([^]*?)\n---\n([^]*)$/.exec(f.content)!
  assert.deepEqual([f.filename, f.media_type], ['SKILL.md', 'text/markdown']); assert.match(f.folder, /^[a-z0-9]+(-[a-z0-9]+)*$/); assert.ok(f.folder.length <= 64)
  const fields = head!.split('\n').map((l) => l.split(':')[0]); assert.deepEqual(fields, ['name', 'description', 'license', 'metadata', '  a2a-ref', '  a2a-digest', '  license-id', '  valid-until'])
  const value = (k: string) => JSON.parse(new RegExp(`^ *${k}: (.*)$`, 'm').exec(head!)![1]!)
  assert.deepEqual([value('name'), value('a2a-ref'), value('a2a-digest'), value('license-id'), value('valid-until')], [f.folder, ref, (await zhou.call('get_version', { ref })).digest, 'studio-internal-demo', '2027-06-01T00:00:00.000Z'])
  assert.match(value('description'), /何时使用：任务 subtitle_check/); assert.ok(value('description').length <= 1024); for (const part of Object.values(input.payload)) assert.ok(body!.includes(part as string))
  assert.equal(JSON.parse((await zhou.call('request_download', { ref })).content).ref, ref, 'the plain copy stays the default')
  await rejects(zhou.call('request_download', { ref: 'judgment@1', format: 'skill_md' }), 'INVALID')
  await mei.confirmed('suspend_version', { ref, reason: 'critical_failure' }); assert.ok(await zhou.call('request_download', { ref, format: 'skill_md' }).then(() => false, () => true), 'never of a stopped version')
  await mei.call('manage_license', { action: 'update', license_id: 'studio-internal-demo', can_download: false }); await rejects(zhou.call('request_download', { ref: 'skill@1', format: 'skill_md' }), 'FORBIDDEN')
})

test('migration 027 keeps what was there, and can be taken back and applied again', async () => {
  const { w, mei, zhou } = await studio(), file = (d: string) => readFileSync(new URL(`../../db/migrations/027_learning.${d}.sql`, import.meta.url), 'utf8')
  const { issue_id } = await report(zhou); await close(w, mei, issue_id); const rows = () => w.sql('SELECT issue_id, status, occurrences, watch_until, follow_up_by FROM issues'), before = await rows()
  await w.sql(file('down')); await rejects(mei.call('list_issues'), 'INTERNAL'); await w.sql(file('up'))
  assert.deepEqual(await rows(), before); const seen = await issueOf(mei, issue_id); assert.deepEqual([seen.occurrences, seen.attempts.length, seen.follow_up_result], [1, 1, null])
  assert.deepEqual(await traces(w, 'nothing-like-this'), [])
})
