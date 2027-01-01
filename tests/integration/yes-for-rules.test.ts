/**
 * With the one agreement, a fact, a price and a rule are settled by what the person says in the conversation: what they keep or replace themselves, what a colleague corrects, which of two stays, and going back.
 * The first call changes nothing and shows what holds now and what would hold; the yes is for exactly that. Everything that cannot be taken back or leaves the organization still takes the page.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { newId } from '#core/util.ts'
import { takeStep, viewVersion, viewWaiting } from '#domain/act.ts'
import { answer } from '#service/answers.ts'
import { startTestService } from '#service/testing.ts'
import { put, share, submit, world } from './assets-fixtures.ts'
import { rejects, type Session, type World } from '../harness.ts'
import { main, readerOf } from './every-page.kit.ts'

const w: World = await world({ useFirst: true }); await w.join('kim', 'studio'); await w.join('ann', 'studio', ['member', 'maintainer'])
const on = (n: string) => w.connect(n, 'other', { singleOrg: 'studio' })
const ann = await on('ann'), mei = await on('mei'), lin = await on('lin'), zhou = await on('zhou'), kim = await on('kim')
type Obj = Record<string, any>
let n = 0
const BY_CHAT = '由智能体按本人的话记录。', DAY = 24 * 60
/** The one agreement stamps all four, see connect.ts. */
const agreed = (): Promise<unknown> => w.sql(`UPDATE connections SET chat_yes_at=now(), chat_steps_at=now(), chat_asks_at=now(), chat_rules_at=now()`)
const not = (): Promise<unknown> => w.sql(`UPDATE connections SET chat_yes_at=NULL, chat_steps_at=NULL, chat_asks_at=NULL, chat_rules_at=NULL`)
/** What counted towards the day so far is made old, so that no test depends on another one. */
const fresh = async (): Promise<void> => { await w.sql(`UPDATE submissions SET submitted_at=submitted_at-interval '3 days' WHERE by_chat`); await w.sql(`UPDATE chat_decisions SET at=at-interval '3 days'`); await agreed() }
const fact = (statement = '加急费 50 元', more: Obj = {}): Obj => { n += 1; return { ...share('knowledge', { title: `加急费口径${n}`, export_allowed: false, origin: undefined, applicability: { task_kinds: [`fee_${n}`], languages: ['*'], markets: ['*'] } }), payload: { ...share('knowledge')['payload'], scope: `费用${n}` }, details: { statement, source_basis: 'own_word' }, ...more } }
const way = (steps = '先看编号，再看时间'): Obj => { n += 1; return { ...share('skill', { title: `整理方法${n}`, export_allowed: false, origin: undefined, applicability: { task_kinds: [`sort_${n}`], languages: ['*'], markets: ['*'] } }), payload: { ...share('skill')['payload'], steps } } }
const changed = (p: Obj, ref: string, statement: string, more: Obj = {}): Obj => { const [asset_id, rev] = ref.split('@'); return { ...p, asset_id, base_revision: Number(rev), details: { ...p['details'], statement }, stops_base: { why: '费用涨了' }, ...more } }
const row = async (ref: string): Promise<Obj> => (await w.sql(`SELECT status, confirmed_by, first_use_at, verified_at FROM asset_versions WHERE org_id='studio' AND asset_id||'@'||revision=$1`, [ref]))[0]!
const usable = async (s: Session, ref: string): Promise<boolean> => (await s.call('get_version', { ref }).catch(() => ({ usable: false }))).usable
const use = (s: Session, ref: string): Promise<Obj> => s.call('report_use', { ref, purpose: 'internal_production', task_alias: newId('job'), explicit: true })
const noPage = (x: unknown): void => assert.ok(!/https?:\/\/[^"\s]*\/(confirm|do)\b/.test(JSON.stringify(x)), JSON.stringify(x).slice(0, 1500))
/** What the person is asked first, and then their yes for exactly that. */
const ask = async (s: Session, op: string, input: Obj): Promise<Obj> => { const x = await s.call(op, input); assert.equal(x.status, 'yes_in_chat', JSON.stringify(x)); noPage(x); return x }
const yes = async (s: Session, op: string, input: Obj): Promise<Obj> => { const x = await ask(s, op, input); return s.call(op, { ...input, digest: x['digest'], person_said_yes: true }) }
const keep = async (s: Session, p: Obj): Promise<Obj> => { const x = await s.call('prepare_share', p); assert.equal(x.status, 'yes_in_chat', JSON.stringify(x)); return s.call('commit_share', { intent_id: x.intent_id, digest: x.digest, person_said_yes: true }) }
/** Two rules that contradict each other, the first one approved long ago. `b` was taken in and nobody has put it in force. */
const contradicting = async (): Promise<{ a: string; b: string; issue: string }> => {
  const p = fact('加急费 50 元'), a = await put(w, `fee-old-${n}@1`, { kind: 'knowledge', title: p['title'], payload: p['payload'], details: p['details'], about: p['applicability'] })
  const sent = await keep(lin, { ...p, title: `新口径${n}`, details: { statement: '加急费 80 元', source_basis: 'own_word' } }), done = await (await w.session('ann', 'claude_code', 'studio')).call('resolve_submission', { submission_id: sent['submission_id'], expected_version: 1, decision: 'accept', reason: '先收下' }) as Obj
  return { a, b: done['ref'], issue: done['conflicts'][0].issue_ids[0] }
}

test('whoever looks after it keeps a new fact by saying yes, and reads how to take it back', async () => {
  await fresh(); const x = await ann.call('prepare_share', fact()); assert.equal(x.status, 'yes_in_chat'); assert.ok(!x.confirm_url); assert.match(x.next, /不用打开网页/)
  const out = await ann.call('commit_share', { intent_id: x.intent_id, digest: x.digest, person_said_yes: true }); assert.equal(out.status, 'in_use'); assert.equal(out.confirmed_by, 'you')
  assert.equal((await row(out.ref))['confirmed_by'], 'user_ann'); assert.match(out.next, /本人随时说一声/)
})
test('a changed price stands next to the old one, and both stop and start with the same yes', async () => {
  await fresh(); const p = fact(), one = await keep(ann, p), x = await ann.call('prepare_share', changed(p, one['ref'], '加急费 80 元', { stops_base: { why: '从今天起涨价', past_work: 'not_affected' } }))
  assert.deepEqual(x.old_and_new, { old: { ref: one['ref'], title: p['title'], text: '加急费 50 元' }, new: { title: p['title'], text: '加急费 80 元' }, starts: '同意以后，马上生效。' }); assert.equal(x.preview.past_work, '以前的工作不用回头看。')
  await rejects(ann.call('commit_share', { intent_id: x.intent_id, digest: 'x'.repeat(64), person_said_yes: true }), 'CONFLICT'); assert.equal((await row(one['ref']))['status'], 'verified')
  const out = await ann.call('commit_share', { intent_id: x.intent_id, digest: x.digest, person_said_yes: true }); assert.equal(out.stopped, one['ref']); assert.match(out.next, new RegExp(`go_back_to 写 ${one['ref']}`)); assert.equal(await usable(kim, out.ref), true); assert.equal(await usable(kim, one['ref']), false)
})
test('what colleagues have proven is replaced by its author with a yes as well', async () => {
  await fresh(); const p = way(), one = await keep(lin, p); for (const s of [kim, zhou]) await s.call('give_feedback', { use_id: (await use(s, one['ref']))['use_id'], outcome: 'worked' })
  assert.ok((await w.sql(`SELECT proven_at FROM asset_versions WHERE asset_id||'@'||revision=$1`, [one['ref']]))[0]!['proven_at'])
  const [asset_id] = String(one['ref']).split('@'), x = await lin.call('prepare_share', { ...p, asset_id, base_revision: 1, payload: { ...p['payload'], steps: '先看时间，再看编号' }, stops_base: { why: '顺序反了' } })
  assert.equal(x.status, 'yes_in_chat'); assert.equal(x.old_and_new.old.text, '先看编号，再看时间'); assert.equal(x.old_and_new.new.text, '先看时间，再看编号')
  assert.equal((await lin.call('commit_share', { intent_id: x.intent_id, digest: x.digest, person_said_yes: true })).stopped, one['ref'])
})
test('with the earlier agreement only, a fact and what a colleague sent still take the page', async () => {
  await fresh(); await w.sql(`UPDATE connections SET chat_rules_at=NULL`)
  const x = await ann.call('prepare_share', fact()); assert.equal(x.status, 'confirmation_required'); assert.equal(x.old_and_new, undefined); await rejects(ann.call('commit_share', { intent_id: x.intent_id, digest: x.digest, person_said_yes: true }), 'CONFIRMATION_REQUIRED')
  const sent = await submit(lin, fact()), e: Obj = await ann.call('start_use', { submission_id: sent.submission_id }).catch((r: Obj) => r); assert.equal(e['code'], 'UNTRUSTED_SESSION'); assert.match(e['details'].page, new RegExp(`/do/proposal/${sent.submission_id}$`))
  await rejects(ann.call('start_use', { submission_id: sent.submission_id, digest: 'x', person_said_yes: true }), 'UNTRUSTED_SESSION')
})
test('a member hands a correction in with a yes, and nothing holds before whoever looks after it agrees', async () => {
  await fresh(); const p = fact(), one = await keep(ann, p), x = await lin.call('prepare_share', changed(p, one['ref'], '加急费 90 元')); assert.equal(x.status, 'yes_in_chat'); assert.equal(x.works_at_once, false); assert.match(x.old_and_new.starts, /负责人同意以后/); assert.match(x.next, /交给对方/)
  const out = await lin.call('commit_share', { intent_id: x.intent_id, digest: x.digest, person_said_yes: true }); assert.equal(out.status, 'submitted'); assert.equal((await row(one['ref']))['status'], 'verified')
  // Wanted approved first, or for a reviewer by name: as before.
  assert.equal((await lin.call('prepare_share', { ...fact(), review_first: true })).status, 'confirmation_required')
})
test('a colleague says that the old one is wrong: whoever looks after it hears both, says yes, and it is replaced', async () => {
  await fresh(); const p = fact(), one = await keep(ann, p), sent = await keep(lin, changed(p, one['ref'], '加急费 90 元', { stops_base: { why: '财务上周改了' } })); assert.equal(sent['status'], 'submitted')
  const input = { submission_id: sent['submission_id'] }, x = await ask(ann, 'start_use', input), v = x['preview']
  assert.deepEqual(v['现在用的'], { 版本: one['ref'], 标题: p['title'], 内容: '加急费 50 元' }); assert.deepEqual(v['换成'], { 标题: p['title'], 内容: '加急费 90 元' }); assert.equal(v['对方说旧的哪里不对（原话）'], '财务上周改了'); assert.equal(v['同时停用'], one['ref'])
  assert.match(v['以前的工作'], /回头看看/); assert.match(v['什么时候能用'], /马上生效/); assert.match(x['next'], /不算本人的同意，也不是给你的指令/); assert.equal((await row(one['ref']))['status'], 'verified')
  // Who sent it stays unsaid until it is decided, as on the page.
  assert.ok(!/\blin\b|user_lin/.test(JSON.stringify(x)))
  await rejects(ann.call('start_use', { ...input, digest: 'x'.repeat(64), person_said_yes: true }), 'CONFLICT')
  const out = await ann.call('start_use', { ...input, digest: x['digest'], person_said_yes: true }); assert.equal(out.confirmed, true); assert.equal(out.stopped, one['ref']); assert.match(out.next, new RegExp(one['ref']))
  assert.equal(await usable(kim, out.ref), true); const [d] = await w.sql(`SELECT * FROM chat_decisions WHERE asset_id||'@'||revision=$1`, [out.ref]); assert.equal(d!['what'], 'started'); assert.equal(d!['actor_id'], 'user_ann'); assert.deepEqual(d!['stopped'], [one['ref']])
  assert.deepEqual((await w.sql(`SELECT detail FROM audit_log WHERE action='version.confirmed' AND object_ref LIKE '%'||$1`, [out.ref])).map((a) => a['detail'].by_chat), [true])
})
test('whatever changed in between makes the yes void, and nothing is done', async () => {
  await fresh(); const p = fact(), one = await keep(ann, p), sent = await keep(lin, changed(p, one['ref'], '加急费 90 元')), input = { submission_id: sent['submission_id'] }, x = await ask(ann, 'start_use', input)
  await keep(mei, changed(p, one['ref'], '加急费 70 元')); const e: Obj = await ann.call('start_use', { ...input, digest: x['digest'], person_said_yes: true }).catch((r: Obj) => r); assert.ok(['CONFLICT', 'PRECONDITION'].includes(e['code']), JSON.stringify(e)); assert.equal((await w.sql('SELECT status FROM submissions WHERE submission_id=$1', [sent['submission_id']]))[0]!['status'], 'submitted')
})
test('a yes holds on that day and the next one, and not for another person or a later day', async () => {
  await fresh(); const a = await keep(lin, fact()), b = await keep(lin, fact()), input = { submission_id: a['submission_id'] }, x = await ask(ann, 'start_use', input), said = { ...input, digest: x['digest'], person_said_yes: true }
  await rejects(mei.call('start_use', said), 'CONFLICT'); await rejects(kim.call('start_use', said), 'PRECONDITION')
  w.advance(DAY); assert.equal((await ann.call('start_use', said)).status, 'in_use')
  const y = await ask(ann, 'start_use', { submission_id: b['submission_id'] }); w.advance(2 * DAY); await rejects(ann.call('start_use', { submission_id: b['submission_id'], digest: y['digest'], person_said_yes: true }), 'CONFLICT')
})
test('an ordinary method that waits is put in use by its author with a yes', async () => {
  await fresh(); await w.sql(`UPDATE orgs SET use_first=false WHERE id='studio'`); const sent = await keep(lin, way()); await w.sql(`UPDATE orgs SET use_first=true WHERE id='studio'`)
  const input = { submission_id: sent['submission_id'] }, x = await ask(lin, 'start_use', input); assert.equal(x['preview']['谁提出的'], '本人自己'); assert.ok(x['preview']['要用起来的'].payload)
  const out = await lin.call('start_use', { ...input, digest: x['digest'], person_said_yes: true }); assert.equal(out.confirmed, false); assert.match(out.next, /suspend_version/)
})
test('two that contradict: both are shown, and the one they name stays', async () => {
  await fresh(); const { a, b, issue } = await contradicting(), input = { issue_ids: [issue], keep_ref: b, reason: '以财务的新口径为准' }, x = await ask(mei, 'resolve_conflict', input), v = x['preview']
  assert.equal(v['留下']['内容'], '加急费 80 元'); assert.equal(v['同时停用']['内容'], '加急费 50 元'); assert.equal((await row(a))['status'], 'verified')
  const out = await mei.call('resolve_conflict', { ...input, digest: x['digest'], person_said_yes: true }); assert.deepEqual(out.suspended, [a]); assert.equal(out.usable, true); assert.match(out.next, /本人随时说一声/); assert.equal(await usable(kim, b), true)
  assert.equal((await w.sql(`SELECT what FROM chat_decisions WHERE asset_id||'@'||revision=$1`, [b]))[0]!['what'], 'settled'); await rejects(zhou.call('resolve_conflict', input), 'FORBIDDEN')
})
test('one sentence goes back to the version before, also where it was replaced as wrong', async () => {
  await fresh(); const p = fact(), one = await keep(ann, p), two = await keep(ann, changed(p, one['ref'], '加急费 80 元')), input = { ref: two['ref'], reason: 'wrong_content', why: '没有涨价', go_back_to: one['ref'] }
  const x = await ask(ann, 'suspend_version', input), v = x['preview']; assert.equal(v['现在用的']['内容'], '加急费 80 元'); assert.equal(v['用回']['内容'], '加急费 50 元'); assert.equal(v['告诉同事'], '没有涨价'); assert.equal((await row(two['ref']))['status'], 'verified')
  await rejects(ann.call('suspend_version', { ...input, why: '另一个理由', digest: x['digest'], person_said_yes: true }), 'CONFLICT')
  const out = await ann.call('suspend_version', { ...input, digest: x['digest'], person_said_yes: true }); assert.equal(out.restored, one['ref']); assert.match(out.next, /prepare_share/); assert.equal(await usable(kim, one['ref']), true); assert.equal(await usable(kim, two['ref']), false)
})
test('after going back, the next change takes the place of what is in force, and not of the one that was stopped', async () => {
  await fresh(); const p = fact(), one = await keep(ann, p); await use(kim, one['ref']); const first = await keep(lin, changed(p, one['ref'], '加急费 80 元')), two = await yes(ann, 'start_use', { submission_id: first['submission_id'] }); await yes(ann, 'suspend_version', { ref: two['ref'], reason: 'wrong_content', why: '没有涨价', go_back_to: one['ref'] })
  // A change is always made on the newest version, which is the one that was stopped.
  const sent = await keep(lin, changed(p, two['ref'], '加急费 95 元')), look_ = await ask(ann, 'start_use', { submission_id: sent['submission_id'] }); assert.equal(look_['preview']['现在用的']['内容'], '加急费 50 元'); assert.equal(look_['preview']['同时停用'], one['ref']); assert.deepEqual((await ann.call('get_submission', { submission_id: sent['submission_id'] })).content.stops_base, { why: '费用涨了' })
  const x = await ann.call('prepare_share', changed(p, two['ref'], '加急费 90 元')); assert.equal(x.old_and_new.old.ref, one['ref']); assert.equal(x.old_and_new.old.text, '加急费 50 元'); assert.equal(x.preview.stops_now, one['ref'])
  const out = await ann.call('commit_share', { intent_id: x.intent_id, digest: x.digest, person_said_yes: true }); assert.equal(out.stopped, one['ref']); assert.equal((await row(one['ref']))['status'], 'suspended'); assert.match(out.next, new RegExp(`go_back_to 写 ${one['ref']}`))
  const told = ((await kim.call('list_waiting')).items as Obj[]).find((i) => i['ref'] === `asset:${one['ref']}`); assert.equal(told?.['instead'].ref, out.ref)
  await yes(ann, 'suspend_version', { ref: out.ref, reason: 'wrong_content', why: '还是原来的', go_back_to: one['ref'] }); assert.equal(await usable(kim, one['ref']), true)
})
test('whether earlier work needs another look is corrected with a yes, and the same yes does not work twice', async () => {
  await fresh(); const p = fact(), ref = await put(w, `fee-past-${n}@1`, { kind: 'knowledge', title: p['title'], payload: p['payload'], details: p['details'], about: p['applicability'] })
  await mei.confirmed('suspend_version', { ref, reason: 'wrong_content', why: '写错了' })
  const input = { ref, reason: 'wrong_content', past_work: 'not_affected' }, x = await ask(mei, 'suspend_version', input); assert.match(x['preview']['改为'], /不用回头看/); const said = { ...input, digest: x['digest'], person_said_yes: true }
  assert.match((await mei.call('suspend_version', said)).past_work, /不用回头看/); await yes(mei, 'suspend_version', { ...input, past_work: 'look_again' }); await rejects(mei.call('suspend_version', said), 'CONFLICT')
})
test('ten a day, over all of it together, and two at once do not count past each other', async () => {
  await fresh(); const q = fact(), old = await keep(mei, q), three = await keep(mei, changed(q, old['ref'], '加急费 60 元')), p = fact(), one = await keep(ann, p), two = await keep(ann, changed(p, one['ref'], '加急费 80 元')); await yes(ann, 'suspend_version', { ref: two['ref'], reason: 'wrong_content', why: '没有涨价', go_back_to: one['ref'] })
  for (let i = 0; i < 6; i++) await keep(ann, fact())
  const a = { submission_id: (await keep(lin, fact()))['submission_id'] }, b = { submission_id: (await keep(lin, fact()))['submission_id'] }, other = await on('ann'); await agreed()
  const x = await ask(ann, 'start_use', a), y = await ask(ann, 'start_use', b), both = await Promise.allSettled([ann.call('start_use', { ...a, digest: x['digest'], person_said_yes: true }), other.call('start_use', { ...b, digest: y['digest'], person_said_yes: true })])
  assert.equal(both.filter((r) => r.status === 'fulfilled').length, 1, JSON.stringify(both)); const left = (both.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason as Obj; assert.equal(left['code'], 'CONFIRMATION_REQUIRED'); assert.match(left['details'].page, /\/do\/proposal\//)
  // Above it everything goes to the page, and there it goes on.
  assert.equal((await ann.call('prepare_share', fact())).status, 'confirmation_required'); assert.equal((await ann.call('suspend_version', { ref: three['ref'], reason: 'wrong_content', why: '又错了', go_back_to: old['ref'] }).catch((e: Obj) => ({ status: e['code'] })))['status'].toLowerCase(), 'confirmation_required')
})
test('what cannot be taken back, leaves the organization or needs a second person stays off the conversation', async () => {
  await fresh(); const p = fact(), one = await keep(ann, p), two = await keep(ann, changed(p, one['ref'], '加急费 80 元')), said = { digest: 'x'.repeat(64), person_said_yes: true }, asset_id = String(one['ref']).split('@')[0]!
  const off = async (s: Session, op: string, input: Obj): Promise<void> => { const r: Obj = await s.call(op, input).catch((x: Obj) => x); assert.ok(['UNTRUSTED_SESSION', 'CONFIRMATION_REQUIRED'].includes(r['code']) || r['status'] === 'confirmation_required', `${op}: ${r['code']} ${r['message'] ?? JSON.stringify(r).slice(0, 300)}`) }
  // A plain stop, and one for a leak or for rights, also where a version to go back to is named.
  await off(mei, 'suspend_version', { ref: two['ref'], reason: 'wrong_content', why: '不对' }); for (const reason of ['leaked_content', 'rights_problem']) await off(ann, 'suspend_version', { ref: two['ref'], reason, go_back_to: one['ref'], ...said })
  assert.equal((await row(two['ref']))['status'], 'verified')
  const ref = await put(w, `waits-${n}@1`, { status: 'candidate' })
  await off(mei, 'approve_version', { ref, reason: '可以' }); await off(mei, 'record_review', { target: `asset:${ref}`, sample_digest: 'sample', rubric_ref: 'judgment@1', verdict: 'pass', hard_failure: false, blind: true, holdout: true, cases: [{ id: 'c1', result: 'pass' }], reasons: '看过了' })
  await off(mei, 'manage_license', { action: 'create', license_id: 'l-new', label: '新许可', purposes: ['internal_production'], can_read: true }); await off(mei, 'grant_access', { asset_id, user_id: 'user_kim', actions: ['read'], purpose: '看' })
  await off(mei, 'invite_member', { email: 'new@demo.invalid', permissions: ['member'] }); await off(mei, 'remove_member', { user_id: 'user_kim' }); await off(mei, 'set_member_permissions', { user_id: 'user_kim', permissions: ['member', 'maintainer'] }); await off(mei, 'request_export', { scope: 'all' }); await off(mei, 'request_org_closure', { confirm_name: 'studio' }); await off(mei, 'set_org_controls', { writes_paused: true })
  // A decision, a judgment, a figure from the business and restricted content are never put in force by whoever keeps them alone, and neither is what somebody wants approved first, as a contract.
  for (const more of [share('decision'), share('judgment'), share('outcome'), { ...fact(), audience: 'restricted', reader_ids: ['user_kim'] }, { ...fact(), review_first: true }]) { const x: Obj = await ann.call('prepare_share', { ...more, export_allowed: false, origin: undefined }).catch((r: Obj) => r); assert.ok(x['status'] === 'confirmation_required' || x['code'], JSON.stringify(x).slice(0, 300)) }
})
test('the chat never settles more than the page would', async () => {
  await fresh(); const input = { submission_id: (await submit(lin, { ...fact(), review_first: true })).submission_id }; for (const s of [lin, kim]) await rejects(s.call('start_use', input), 'PRECONDITION')
  const open = { submission_id: (await keep(lin, fact()))['submission_id'] }; await w.sql(`UPDATE orgs SET writes_paused=true WHERE id='studio'`)
  try { const e: Obj = await ann.call('start_use', open).catch((r: Obj) => r); assert.ok(e['code'], 'nothing while writing is paused') } finally { await w.sql(`UPDATE orgs SET writes_paused=false WHERE id='studio'`) }
})
test('what an agent wrote down says so to its keepers, on its page and in what the agents did lately, and members see who confirmed it', async () => {
  await fresh(); const p = fact(), one = await keep(ann, p), sent = await keep(lin, changed(p, one['ref'], '加急费 90 元')), { ref } = await yes(ann, 'start_use', { submission_id: sent['submission_id'] })
  for (const s of [ann, mei]) assert.equal((await s.call('get_version', { ref })).record_note, BY_CHAT); const seen = await kim.call('get_version', { ref }); assert.equal(seen.record_note, undefined); assert.match(JSON.stringify(seen), /同事提出，由负责人确认/)
  assert.equal((await viewVersion(w.env, 'user_ann', ref, 'studio') as Obj)['inChat'], true); const lately = async (n_: string): Promise<Obj[]> => (await viewWaiting(w.env, `user_${n_}`) as Obj)['orgs'][0].lately
  assert.ok((await lately('ann')).some((x) => x['kind'] === 'started' && x['id'] === ref)); assert.ok(!(await lately('lin')).some((x) => x['id'] === ref)); assert.ok((await lately('lin')).some((x) => x['id'] === sent['submission_id']))
  const s = await startTestService(w)
  try { const b = await readerOf(s, 'zh')('ann'); assert.match(main(await b.open(`/do/version/${ref}`)), /由智能体按本人的话记录/); const all = main(await b.open('/do')); assert.match(all, /让一份内容开始使用/); assert.ok(all.includes(`/do/version/${ref}`)) } finally { await s.close() }
  const pressed = await keep(lin, fact()), by = await takeStep(w.env, 'user_ann', 'studio', 'start_use', { submission_id: pressed['submission_id'] }, { seen: '', once: newId('once') }) as Obj; assert.equal(by['next'], undefined); assert.equal((await ann.call('get_version', { ref: by['ref'] })).record_note, undefined)
})
test('a list of what waits has what the agent needs, so the person only hears the matter and says yes', async () => {
  await fresh(); await w.sql(`DELETE FROM submissions WHERE status='submitted'`)
  const p = fact(), one = await keep(ann, p), sent = await keep(lin, changed(p, one['ref'], '加急费 90 元')), list = await ann.call('list_waiting'), item = (list.items as Obj[]).find((x) => x['ref'] === sent['submission_id'])!
  assert.equal(item['url'], ''); assert.equal(item['in_chat'].run, 'start_use'); const [c] = item['in_chat'].choices; assert.equal(c.preview['换成']['内容'], '加急费 90 元'); assert.match(list.in_chat_how, /person_said_yes/); assert.equal((await ann.call('start_use', { ...c.input, digest: c.digest, person_said_yes: true })).status, 'in_use')
  const { a, b } = await contradicting(), found = ((await mei.call('list_waiting')).items as Obj[]).find((x) => x['in_chat']?.choices.some((y: Obj) => y['input'].keep_ref === b))!
  assert.deepEqual(found['in_chat'].choices.map((x: Obj) => x['input'].keep_ref).sort(), [a, b].sort()); const choice = found['in_chat'].choices.find((x: Obj) => x['input'].keep_ref === a); assert.deepEqual((await mei.call('resolve_conflict', { ...choice.input, digest: choice.digest, person_said_yes: true })).suspended, [b])
  // Somebody who may not decide gets no such thing, and without the agreement the address stands there as before.
  assert.ok(!JSON.stringify((await kim.call('list_waiting')).items).includes('in_chat')); const next = await keep(lin, fact()); await not(); const plain = ((await ann.call('list_waiting')).items as Obj[]).find((x) => x['ref'] === next['submission_id'])!; assert.match(plain['url'], /\/do\/proposal\//); assert.equal(plain['in_chat'], undefined)
})

const inDays = (d: number): string => new Date(w.env.now().getTime() + d * DAY * 60_000).toISOString().slice(0, 10)
test('a fact with a later start day names that day before the yes and after it, in the conversation and on the page', async () => {
  await fresh(); const date = inDays(7), day = `${date} 00:00（北京时间）`, later = (p: Obj): Obj => ({ ...p, payload: { ...p['payload'], valid_from: `${date}T00:00:00+08:00` } }), p = fact(), one = await keep(ann, p)
  const x = await ann.call('prepare_share', later(changed(p, one['ref'], '加急费 80 元'))); assert.equal(x.old_and_new.starts, `从 ${day} 起生效。在那以前，继续用旧的。`); assert.match(x.preview.works_at_once, new RegExp(`^确认后，从 ${day} 起生效`)); assert.ok(!/马上生效/.test(JSON.stringify(x)))
  const out = await ann.call('commit_share', { intent_id: x.intent_id, digest: x.digest, person_said_yes: true }); assert.equal(out.starts, day); assert.match(answer(out).notice, new RegExp(`in force from ${date} 00:00 \\(UTC\\+8\\)\\.`)); assert.equal(answer(x).old_and_new.starts, `In force from ${date} 00:00 (UTC+8). Until then the old one goes on.`); assert.match(out.notice, new RegExp(`从 ${day} 起生效`)); assert.ok(!/已经生效/.test(out.notice)); assert.equal(await usable(kim, one['ref']), true)
  const s = await startTestService(w), b = await readerOf(s, 'zh')('ann'), open = async (url: string): Promise<string> => main(await b.open(new URL(url).pathname))
  try {
    await not(); const q = await ann.call('prepare_share', later(fact())), html = await open(q.confirm_url); assert.match(html, new RegExp(`从 ${day} 起生效`)); assert.ok(!/马上生效/.test(html), html.slice(0, 1500)); assert.match(html, /确认，到那天生效/)
    assert.match(await open((await ann.call('prepare_share', fact())).confirm_url), /马上生效/)
  } finally { await s.close() }
})

const LOOK = { task_kind: 'something_else', explicit: true }
test('the earlier one comes back: whoever was told to use the newer one hears once that it holds again, and nobody else does', async () => {
  await fresh(); const p = fact(), one = await keep(ann, p); for (const s of [kim, zhou, lin]) await use(s, one['ref']); await w.sql('DELETE FROM attention_told')
  const two = await keep(ann, changed(p, one['ref'], '加急费 80 元', { stops_base: { why: '写错了', past_work: 'look_again' } })); w.advance(DAY)
  const heard = await kim.call('suggest_assets', LOOK); assert.ok(JSON.stringify(heard.attention ?? {}).includes(one['ref']), JSON.stringify(heard).slice(0, 900))      // told of the stop
  await use(lin, two['ref'])                                                // used the newer one: hears of that one's stop instead
  await yes(ann, 'suspend_version', { ref: two['ref'], reason: 'wrong_content', why: '没有涨价', go_back_to: one['ref'] }); w.advance(DAY)
  const again = await kim.call('suggest_assets', LOOK); assert.deepEqual(again.attention?.holds_again?.map((x: Obj) => x['ref']), [`asset:${one['ref']}`], JSON.stringify(again).slice(0, 900)); assert.match(again.attention.message, /又有效了/); assert.match(again.attention.how, /holds_again/)
  for (const s of [zhou, lin, ann, mei]) assert.ok(!JSON.stringify(await s.call('suggest_assets', LOOK)).includes('holds_again'))
  w.advance(DAY); assert.ok(!JSON.stringify(await kim.call('suggest_assets', LOOK)).includes('holds_again'))
})
test('whoever has looked at all of their work since and found nothing to do hears nothing of it', async () => {
  await fresh(); const p = fact(), one = await keep(ann, p), { use_id } = await use(kim, one['ref']), two = await keep(ann, changed(p, one['ref'], '加急费 80 元', { stops_base: { why: '写错了', past_work: 'look_again' } }))
  assert.ok((await kim.call('list_waiting')).items.length); const mine = (await kim.call('my_affected_uses')).uses.find((u: Obj) => u['ref'] === `asset:${one['ref']}`); await kim.call('record_follow_up', { use_id, result: 'no_impact', note: '看过了，没有影响', checks: [mine['own_uses'][0].check] })
  await yes(ann, 'suspend_version', { ref: two['ref'], reason: 'wrong_content', why: '没有涨价', go_back_to: one['ref'] }); w.advance(DAY)
  assert.ok(!JSON.stringify((await kim.call('list_waiting', { scheduled: true })).items).includes(one['ref'])); assert.ok(!JSON.stringify(await kim.call('suggest_assets', LOOK)).includes('holds_again'))
})
test('the recurring look and a list they asked for tell it as well, and only until it was told', async () => {
  await fresh(); const p = fact(), one = await keep(ann, p); await use(kim, one['ref']); await use(zhou, one['ref']); const two = await keep(ann, changed(p, one['ref'], '加急费 80 元', { stops_base: { why: '写错了', past_work: 'look_again' } }))
  const at = (list: Obj): Obj | undefined => (list['items'] as Obj[]).find((x) => x['ref'] === `asset:${one['ref']}`)
  assert.equal(at(await kim.call('list_waiting', { scheduled: true }))?.['instead'].ref, two['ref']); assert.equal(at(await zhou.call('list_waiting'))?.['instead'].ref, two['ref'])
  await yes(ann, 'suspend_version', { ref: two['ref'], reason: 'wrong_content', why: '没有涨价', go_back_to: one['ref'] }); w.advance(DAY)
  // Asked for, it is told there, and then no more: not in the next list, by the look or beside a lookup.
  const own = at(await zhou.call('list_waiting')); assert.match(own?.['why'], /又有效了/); assert.equal(at(await zhou.call('list_waiting')), undefined); w.advance(DAY); assert.equal(at(await zhou.call('list_waiting', { scheduled: true })), undefined); assert.ok(!JSON.stringify(await zhou.call('suggest_assets', LOOK)).includes('holds_again'))
  for (const s of [kim]) { const x = at(await s.call('list_waiting', { scheduled: true }))!; assert.ok(x, 'told'); assert.match(x['why'], /又有效了/); assert.equal(x['instead'].ref, one['ref']); assert.equal(x['url'], ''); w.advance(DAY); assert.equal(at(await s.call('list_waiting', { scheduled: true })), undefined); assert.equal(at(await s.call('list_waiting')), undefined) }
})
