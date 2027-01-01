/**
 * What two reviewers found in the yes in the conversation: what has to stay on the page although its kind could be settled here, what a preview has to say, and what two people do at the same time.
 * Each of these failed before it was repaired.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { put, share, submit } from './assets-fixtures.ts'
import { rejects, type Session } from '../harness.ts'
import { ann, ask, changed, contradicting, DAY, fact, fresh, keep, kim, lin, made, mei, noPage, row, usable, use, w, way, yes, zhou, type Obj } from './yes.kit.ts'

const caught = (s: Session, op: string, input: Obj): Promise<Obj> => s.call(op, input).catch((e: Obj) => e)
/** It is not settled here: the person is sent to the page, and nothing changed. */
const onPage = async (s: Session, op: string, input: Obj): Promise<Obj> => { const r = await caught(s, op, input); assert.ok(r['code'] === 'CONFIRMATION_REQUIRED' || r['status'] === 'confirmation_required', `${op}: ${JSON.stringify(r).slice(0, 500)}`); return r }
const item = async (s: Session, ref: string): Promise<Obj> => ((await s.call('list_waiting', { limit: 50 })).items as Obj[]).find((x) => x['ref'] === ref)!
const inDays = (d: number): string => new Date(w.env.now().getTime() + d * DAY * 60_000).toISOString().slice(0, 10)
const from = (p: Obj, date: string): Obj => ({ ...p, payload: { ...p['payload'], valid_from: `${date}T00:00:00+08:00` } })
const undo = (ref: string, back: string, more: Obj = {}): Obj => ({ ref, reason: 'wrong_content', why: '没有涨价', go_back_to: back, ...more })
const license = (id: string, status: string): Promise<unknown> => w.sql(`INSERT INTO licenses(org_id,license_id,label,purposes,can_read,can_modify,can_download,can_export,valid_from,status,created_by) SELECT org_id,$1,'另一份许可',purposes||'customer_delivery'::text,true,true,true,true,valid_from,$2,created_by FROM licenses WHERE org_id='studio' ORDER BY license_id LIMIT 1 ON CONFLICT DO NOTHING`, [id, status])
/** Past the rule that a version never changes: as if it had been made so. */
const forged = (set: string, ref: string): Promise<unknown> => w.sql(`DO $$ BEGIN SET LOCAL session_replication_role=replica; UPDATE asset_versions SET ${set} WHERE asset_id||'@'||revision='${ref}'; END $$`)
/** Two approved versions of one thing, put there directly. */
const two = async (kind: string, more: Obj = {}, first: Obj = {}): Promise<[string, string]> => { const id = `two-${kind}-${made()}-${createHash('sha256').update(JSON.stringify([more, first])).digest('hex').slice(0, 6)}`; fact(); return [await put(w, `${id}@1`, { kind, ...more, ...first }), await put(w, `${id}@2`, { kind, ...more, title: '第二版' })] }

test('what its sender marked as a contract or a promise takes the page, whoever looks at it', async () => {
  await fresh(); const marked = { submission_id: (await submit(lin, { ...fact('对客户承诺：合同价 50 元'), review_first: true })).submission_id }, own = { submission_id: (await submit(lin, { ...way('合同一律写明三十天付款'), review_first: true })).submission_id }, hers = { submission_id: (await submit(ann, { ...way('合同一律写明三十天付款'), review_first: true })).submission_id }
  for (const [s, i] of [[ann, marked], [mei, marked], [lin, own], [ann, own], [ann, hers]] as const) { const e = await onPage(s, 'start_use', i); assert.match(e['details'].page, /\/do\/proposal\//) }
  const waits = await item(ann, marked.submission_id); assert.match(waits['url'], /\/do\/proposal\//); assert.equal(waits['in_chat'], undefined)
  assert.equal((await w.sql(`SELECT count(*)::int AS n FROM submissions WHERE submission_id=ANY($1) AND status='submitted'`, [[marked, own, hers].map((x) => x.submission_id)]))[0]!['n'], 3)
})
test('a contract is not settled by a yes either where it contradicts another, goes back, or is changed', async () => {
  await fresh(); const { a, b, issue } = await contradicting(); await w.sql(`UPDATE submissions SET approval_first=true WHERE asset_id=$1`, [b.split('@')[0]])
  await onPage(mei, 'resolve_conflict', { issue_ids: [issue], keep_ref: b }); await onPage(mei, 'resolve_conflict', { issue_ids: [issue], keep_ref: a }); assert.equal((await row(a))['status'], 'verified'); assert.match((await item(mei, issue))['url'] ?? '', /\/do\/report\//)
  const p = fact(), one = await keep(ann, p), next = await keep(ann, changed(p, one['ref'], '加急费 80 元')); await w.sql(`UPDATE submissions SET approval_first=true WHERE asset_id=$1 AND result_revision=1`, [one['ref'].split('@')[0]])
  await onPage(ann, 'suspend_version', undo(next['ref'], one['ref'])); const x = await onPage(ann, 'prepare_share', changed(p, next['ref'], '加急费 90 元')); await rejects(ann.call('commit_share', { intent_id: x['intent_id'], digest: x['digest'], person_said_yes: true }), 'CONFIRMATION_REQUIRED')
})
test('another license, or leave to take it out of the organization, is decided on the page', async () => {
  await fresh(); await license('wide', 'active')
  const p = fact(), one = await keep(ann, p), wide = await keep(lin, changed(p, one['ref'], '加急费 90 元', { license_id: 'wide', export_allowed: true })), same = await keep(lin, changed(p, one['ref'], '加急费 95 元'))
  await onPage(ann, 'start_use', { submission_id: wide['submission_id'] }); assert.equal((await item(ann, wide['submission_id']))['in_chat'], undefined); await ask(ann, 'start_use', { submission_id: same['submission_id'] })
  const fresh_ = await keep(lin, fact('加急费 20 元', { export_allowed: true })); await onPage(ann, 'start_use', { submission_id: fresh_['submission_id'] })
  await onPage(ann, 'prepare_share', changed(p, one['ref'], '加急费 91 元', { license_id: 'wide' })); await onPage(ann, 'prepare_share', fact('加急费 21 元', { export_allowed: true }))
  const plain = await keep(lin, fact()), v = (await ask(ann, 'start_use', { submission_id: plain['submission_id'] }))['preview']; assert.ok(v['许可'], JSON.stringify(v)); assert.equal(v['请特别留意'], undefined, 'as on the page, where it is folded away')
  const going = await keep(ann, changed(p, one['ref'], '加急费 92 元')); await forged(`license_id='wide'`, one['ref']); await onPage(ann, 'suspend_version', undo(going['ref'], one['ref']))
})
test('going back is settled here only for facts and ways of working, and the preview says what differs', async () => {
  for (const kind of ['decision', 'judgment', 'outcome', 'resource', 'success']) { await fresh(); const [one, next] = await two(kind); await onPage(mei, 'suspend_version', undo(next, one)); assert.equal((await row(next))['status'], 'verified', kind) }
  await fresh(); const base = share('workflow'), [one, next] = await two('workflow', {}, { payload: { ...base['payload'], sequence: '先核对，再配音' } }), v = (await ask(mei, 'suspend_version', undo(next, one)))['preview']
  assert.ok((v['差异'] as Obj[]).some((d) => d['field'] === 'payload.sequence' && d['after'] === '先核对，再配音'), JSON.stringify(v))
})
test('what was for a few is not opened to everybody by a yes in the conversation, and the page says that it opens', async () => {
  await fresh(); const s = await w.session('mei', 'claude_code', 'studio'); await w.sql(`UPDATE connections SET chat_rules_at=now()`)
  const [one, next] = await two('skill'); await forged(`scope='restricted'`, next); await w.sql(`INSERT INTO grants(org_id,grant_id,asset_id,revision,user_id,actions,purpose,created_by,created_at) VALUES ('studio',$1,$2,2,'user_mei','{read,review}','submission','user_mei',now())`, [`g-${next}`, next.split('@')[0]])
  const x = await onPage(s, 'suspend_version', undo(next, one)); assert.match(JSON.stringify(x['preview']), /给更多人看|对更多人/); await rejects(mei.call('suspend_version', undo(next, one)), 'NOT_FOUND')
})
test('a preview shows no text that this session may not read', async () => {
  await fresh(); const STEPS = complete_('先校验起止，再比较最大起点和最小终点'), [one, next] = await two('skill', { scope: 'callable', ...STEPS })
  const x = await caught(mei, 'suspend_version', undo(next, one)); assert.ok(!JSON.stringify(x).includes('最大起点'), JSON.stringify(x).slice(0, 600))
  const [a, b] = await two('skill', STEPS); await license('gone', 'revoked')
  for (const ref of [a, b]) await forged(`license_id='gone'`, ref)
  const y = await caught(mei, 'suspend_version', undo(b, a)); assert.equal(y['code'], 'PRECONDITION', JSON.stringify(y)); assert.ok(!JSON.stringify(y).includes('最大起点')); assert.equal((await row(b))['status'], 'verified')
  const [, c] = await two('skill', { scope: 'callable', ...STEPS, x: 1 } as Obj); await mei.confirmed('suspend_version', { ref: c, reason: 'wrong_content', why: '写错了' }); assert.ok(!JSON.stringify(await caught(ann, 'suspend_version', { ref: c, reason: 'wrong_content', past_work: 'not_affected' })).includes('最大起点'))
})
function complete_(steps: string): Obj { const s = share('skill'); return { payload: { ...s['payload'], steps }, details: s['details'] } }
test('two people at once: the later one is refused, and nothing is done by it', async () => {
  for (const how of ['commit_share', 'start_use', 'commit_share', 'start_use', 'commit_share']) {
    await fresh(); const p = fact(), one = await keep(ann, p), next = await keep(ann, changed(p, one['ref'], '加急费 80 元')), back = undo(next['ref'], one['ref']), x = await ask(ann, 'suspend_version', back)
    const third = changed(p, next['ref'], '加急费 90 元'), sent = how === 'start_use' ? { submission_id: (await keep(lin, third))['submission_id'] } : undefined, y = sent ? await ask(mei, 'start_use', sent) : await mei.call('prepare_share', third)
    const both = await Promise.allSettled([ann.call('suspend_version', { ...back, digest: x['digest'], person_said_yes: true }), mei.call(how, { ...(sent ?? { intent_id: y['intent_id'] }), digest: y['digest'], person_said_yes: true })]), id = String(one['ref']).split('@')[0]
    assert.deepEqual((await w.sql(`SELECT revision FROM asset_versions WHERE asset_id=$1 AND status='verified'`, [id])).length, 1, `${how}: ${JSON.stringify(both).slice(0, 900)}`); assert.equal(both.filter((r) => r.status === 'fulfilled').length, 1, how)
  }
})
test('the same person in two conversations: what was agreed to against the one in force is not carried out after going back', async () => {
  await fresh(); const p = fact(), one = await keep(ann, p), next = await keep(ann, changed(p, one['ref'], '加急费 80 元')), x = await ann.call('prepare_share', changed(p, next['ref'], '加急费 90 元')); await yes(ann, 'suspend_version', undo(next['ref'], one['ref']))
  await rejects(ann.call('commit_share', { intent_id: x.intent_id, digest: x.digest, person_said_yes: true }), 'CONFIRMATION_REQUIRED'); assert.equal((await row(one['ref']))['status'], 'verified')
})
test('an earlier one comes back in force only with a yes, also where the newer one is stopped already', async () => {
  await fresh(); const p = fact(), one = await keep(ann, p), next = await keep(ann, changed(p, one['ref'], '加急费 80 元')), id = String(one['ref']).split('@')[0]; await ann.call('suspend_version', { ref: next['ref'], reason: 'wrong_content' })
  const back = undo(next['ref'], one['ref']), x = await ask(ann, 'suspend_version', back); assert.equal(x['preview']['用回']['内容'], '加急费 50 元'); assert.equal(x['preview']['现在用的'], undefined); assert.equal((await row(one['ref']))['status'], 'suspended')
  const out = await ann.call('suspend_version', { ...back, digest: x['digest'], person_said_yes: true }); assert.equal(out.restored, one['ref']); assert.ok(out.next); assert.equal(await usable(kim, one['ref']), true); assert.equal((await w.sql(`SELECT what FROM chat_decisions WHERE asset_id=$1 AND what='went_back'`, [id])).length, 1)
  // Without the agreement it takes the page.
  const q = fact(), a = await keep(ann, q), b = await keep(ann, changed(q, a['ref'], '加急费 80 元')); await ann.call('suspend_version', { ref: b['ref'], reason: 'wrong_content' }); await w.sql('UPDATE connections SET chat_rules_at=NULL')
  const y = await onPage(ann, 'suspend_version', undo(b['ref'], a['ref'])); assert.match(JSON.stringify(y['preview']), /已经停用/); await ann.approve(y['intent_id']); assert.equal((await ann.call('suspend_version', {}, { intentId: y['intent_id'] })).restored, a['ref'])
})
test('nobody goes back past a newer one that is in force', async () => {
  await fresh(); const p = fact(), one = await keep(ann, p), next = await keep(ann, changed(p, one['ref'], '加急费 80 元')), last = await keep(ann, changed(p, next['ref'], '加急费 90 元')), e = await caught(ann, 'suspend_version', undo(next['ref'], one['ref']))
  assert.equal(e['code'], 'PRECONDITION', JSON.stringify(e)); assert.equal((await row(one['ref']))['status'], 'suspended'); assert.equal(await usable(kim, last['ref']), true)
})
test('that earlier work is fine is said as the view of the colleague, with what follows from it', async () => {
  await fresh(); const p = fact(), one = await keep(ann, p), sent = await keep(lin, changed(p, one['ref'], '加急费 90 元', { stops_base: { why: '财务改了', past_work: 'not_affected' } }))
  assert.match((await ask(ann, 'start_use', { submission_id: sent['submission_id'] }))['preview']['以前的工作'], /^对方认为.*不会请用过它的同事再看/)
})
test('nobody is asked for a yes that cannot be carried out', async () => {
  await fresh(); const p = fact(), one = await keep(ann, p), next = await keep(ann, changed(p, one['ref'], '加急费 80 元')); await license('gone', 'revoked')
  await forged(`license_id='gone'`, one['ref'])
  await rejects(ann.call('suspend_version', undo(next['ref'], one['ref'])), 'PRECONDITION'); assert.equal((await row(next['ref']))['status'], 'verified'); assert.equal((await row(one['ref']))['status'], 'suspended')
})
test('the yes to a choice between two holds for the whole reason', async () => {
  await fresh(); const { b, issue } = await contradicting(), long = '财务上周开会定了新的口径。'.repeat(20), input = { issue_ids: [issue], keep_ref: b, reason: `${long}原来的结尾` }, x = await ask(mei, 'resolve_conflict', input); assert.ok(JSON.stringify(x['preview']).includes('原来的结尾'))
  await rejects(mei.call('resolve_conflict', { ...input, reason: `${long}另一种结尾`, digest: x['digest'], person_said_yes: true }), 'CONFLICT')
})
test('a price that has not started yet is taken back: what holds goes on, and nothing else is claimed', async () => {
  await fresh(); const p = fact('运费 8 元'), one = await keep(ann, p); await use(kim, one['ref']); const date = inDays(14), next = await keep(ann, from(changed(p, one['ref'], '运费 12 元'), date))
  const back = undo(next['ref'], one['ref'], { why: '先不涨了' }), x = await ask(ann, 'suspend_version', back), v = x['preview']; assert.equal(v['现在用的']['内容'], '运费 8 元'); assert.equal(v['原来打算换成']['内容'], '运费 12 元'); assert.equal(v['原来打算从哪天起'], `${date} 00:00（北京时间）`); assert.equal(v['以前的工作'], undefined); assert.ok(!/马上生效/.test(JSON.stringify(v))); assert.match(v['同意以后'], /继续用/)
  const out = await ann.call('suspend_version', { ...back, digest: x['digest'], person_said_yes: true }); assert.equal(out.restored, one['ref']); assert.equal(out.past_work, undefined); assert.equal(await usable(kim, one['ref']), true); w.advance(DAY)
  assert.ok(!JSON.stringify((await kim.call('list_waiting')).items).includes(one['ref'])); assert.ok(!JSON.stringify(await kim.call('suggest_assets', { task_kind: 'something_else', explicit: true })).includes('holds_again')); noPage(x)
  w.advance(20 * DAY); assert.equal(await usable(kim, one['ref']), true); assert.equal(await usable(kim, next['ref']), false); void zhou
})
