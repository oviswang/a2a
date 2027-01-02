/**
 * One content, one question: the words that the person agreed to are sent once with their yes, everything else is filled in, and a second question comes only for what those words do not say.
 * And a correction that waits for somebody stands beside the text in force, for whoever works by that in the meantime.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { newId } from '#core/util.ts'
import { CHAT_YES_A_DAY } from '#domain/assets/in-chat.ts'
import { LICENSE, traces } from './assets-fixtures.ts'
import { rejects, type Session } from '../harness.ts'
import { ann, changed, fact, fresh, keep, kim, lin, mei, not, w, way, zhou, type Obj } from './yes.kit.ts'

let n = 0
/** What an agent sends after the yes, and nothing more. */
const said = (kind: 'skill' | 'knowledge', text: string, more: Obj = {}): Obj => { n += 1; return { kind, title: `一句话${n}`, text, applicability: { task_kinds: [`one_${n}`] }, person_said_yes: true, ...more } }
const body = async (ref: string): Promise<Obj> => (await w.sql(`SELECT v.title, v.payload, v.applicability, v.scope, v.license_id, v.export_allowed, d.details FROM asset_versions v JOIN asset_details d USING (org_id,asset_id,revision) WHERE v.org_id='studio' AND v.asset_id||'@'||v.revision=$1`, [ref]))[0]!
const on = (ref: string): { asset_id: string; base_revision: number } => { const [asset_id, r] = ref.split('@') as [string, string]; return { asset_id, base_revision: Number(r) } }
const finish = (s: Session, x: Obj): Promise<Obj> => s.call('commit_share', { intent_id: x['intent_id'], digest: x['digest'], person_said_yes: true })
/** Asked once more, and only about this. */
const asked = async (s: Session, input: Obj): Promise<Obj> => { const x = await s.call('prepare_share', input); assert.equal(x.status, 'yes_in_chat', JSON.stringify(x)); assert.equal(x.preview, null); assert.match(x.next, /^还没有留下。/); return x }
/** A price for one market until a day, kept the long way. */
const limited = async (s: Session = ann): Promise<{ p: Obj; ref: string }> => { const p = fact('加急费 50 元'); p['applicability'] = { ...p['applicability'], markets: ['SG'], languages: ['en'] }; p['details'].valid_until = '2027-03-31T23:59:59+08:00'; return { p, ref: (await keep(s, p))['ref'] } }

test('a method is kept by one call, and the receipt says title and text as they are kept', async () => {
  await fresh(); const input = said('skill', '先看编号，再看时间。最后请对方确认一次'), r = await lin.call('prepare_share', input)
  assert.equal(r.status, 'in_use'); assert.deepEqual([r.title, r.text], [input['title'], input['text']]); assert.match(r.notice, /已经留下/); assert.match(r.next, /^不用再问。/); assert.ok(!r.confirm_url)
  const v = await body(r.ref); assert.equal(v['payload'].steps, input['text']); assert.deepEqual(v['applicability'], { task_kinds: input['applicability'].task_kinds, languages: ['*'], markets: ['*'] }); assert.deepEqual([v['scope'], v['license_id'], v['export_allowed'], v['details'].template_rev], ['org', LICENSE, false, '1'])
  const read = await kim.call('get_version', { ref: r.ref }); assert.equal(read.payload.steps, input['text']); assert.equal(read.usable, true)
  assert.ok(!JSON.stringify(await w.sql(`SELECT response FROM idempotency WHERE response->>'submission_id'=$1`, [r.submission_id])).includes('最后请对方确认一次'), 'the receipt keeps no second copy of it')
})
test('a fact is kept by whoever looks after it, as their own word and from now', async () => {
  await fresh(); const r = await ann.call('prepare_share', said('knowledge', '加急费 80 元一件', { review_first: 'rule' })); assert.equal(r.status, 'in_use'); assert.equal(r.confirmed_by, 'you'); assert.match(r.notice, /^已经生效。/); assert.doesNotMatch(r.notice, /第二个人/)
  const v = await body(r.ref); assert.equal(v['details'].statement, '加急费 80 元一件'); assert.equal(v['details'].source_basis, 'own_word'); assert.equal(+new Date(v['payload'].valid_from), +w.clock)
})
test('without the agreement, and for what somebody else has to approve, it is the page as before, and nothing is kept', async () => {
  await fresh(); await not(); const before = (await w.sql('SELECT count(*)::int AS n FROM submissions'))[0]!['n']
  const x = await lin.call('prepare_share', said('skill', '先看编号，再看时间')); assert.equal(x.status, 'confirmation_required'); assert.match(x.confirm_url, /\/confirm\//)
  await fresh(); assert.equal((await lin.call('prepare_share', said('skill', '先看编号，再看时间', { review_first: true }))).status, 'confirmation_required')
  assert.equal((await w.sql('SELECT count(*)::int AS n FROM submissions'))[0]!['n'], before)
})
test('a change by text alone keeps the market, the language, the end and the license of the one it changes', async () => {
  await fresh(); const { p, ref } = await limited(), r = await ann.call('prepare_share', { ...on(ref), kind: 'knowledge', text: '加急费 60 元', person_said_yes: true, stops_base: { why: '涨价' } })
  assert.equal(r.status, 'in_use', JSON.stringify(r)); assert.equal(r.stopped, ref); assert.match(r.valid_until, /^2027-03-31 23:59/); assert.deepEqual(r.applicability, p['applicability'])
  const [a, b] = [await body(ref), await body(r.ref)]; assert.equal(b['details'].statement, '加急费 60 元'); assert.deepEqual({ ...b, details: { ...b['details'], statement: 0 } }, { ...a, details: { ...a['details'], statement: 0 } })
  // null takes one out, also the long way, and what is left out there stays as well.
  const x = await ann.call('prepare_share', { ...on(r.ref), kind: 'knowledge', details: { statement: '加急费 70 元', valid_until: null } }); assert.equal(x.status, 'yes_in_chat'); assert.equal(x.preview.details.valid_until, undefined); assert.deepEqual(x.preview.applicability, p['applicability'])
})
test('asked once more: a change that holds for more, for longer, or from or until a day that nobody was told', async () => {
  await fresh(); const { ref } = await limited(), change = (text: string, more: Obj): Obj => ({ ...on(ref), kind: 'knowledge', text, person_said_yes: true, ...more }), fields = (x: Obj): string[] => x['goes_further'].map((d: Obj) => d['field'])
  const wider = await asked(ann, change('加急费 60 元', { applicability: { markets: ['*'] } })); assert.deepEqual(wider['goes_further'], [{ field: 'applicability.markets', before: ['SG'], after: ['*'] }]); assert.ok(!JSON.stringify(wider).includes('加急费 60 元'), 'what they have read is not put before them again')
  assert.deepEqual(fields(await asked(ann, change('加急费 61 元', { details: { valid_until: null } }))), ['details.valid_until'])
  assert.deepEqual(fields(await asked(ann, change('加急费 62 元', { details: { valid_until: '2027-06-30' } }))), ['details.valid_until'])
  assert.deepEqual(fields(await asked(ann, change('加急费 63 元', { payload: { valid_from: '2027-02-01' } }))), ['payload.valid_from'])
  // The day stands in the text, and narrower needs no question.
  const r = await ann.call('prepare_share', change('加急费 64 元，到 6 月 30 日为止', { details: { valid_until: '2027-06-30' } })); assert.equal(r.status, 'in_use', JSON.stringify(r))
  assert.equal(+new Date((await body(r.ref))['details'].valid_until), +new Date('2027-06-30T23:59:59+08:00'), 'a plain day holds until its end')
  const y = await asked(ann, { ...on(r.ref), kind: 'knowledge', text: '加急费 65 元', person_said_yes: true, applicability: { markets: ['*'] } }); assert.equal((await finish(ann, y))['status'], 'in_use')
})
test('a new one with an end that the text does not name is asked about once more', async () => {
  await fresh(); const x = await asked(ann, said('knowledge', '运费 9 元', { details: { valid_until: '2027-05-31' } })); assert.deepEqual(x['goes_further'].map((d: Obj) => d['field']), ['details.valid_until'])
  assert.equal((await ann.call('prepare_share', said('knowledge', 'Postage is 9 dollars until 31 May', { details: { valid_until: '2027-05-31' } }))).status, 'in_use')
})
test('asked once more: another fact in force says otherwise, or nearly the same is there', async () => {
  await fresh(); const p = fact('加急费 50 元'); const one = await keep(ann, p), other = { ...said('knowledge', '加急费 95 元', { applicability: p['applicability'], payload: { scope: p['payload'].scope } }), title: p['title'] }
  const x = await asked(ann, other); assert.deepEqual(x['differs_from'].map((d: Obj) => [d['ref'], d['text']]), [[one['ref'], '加急费 50 元']])
  const m = way('先看编号，再看时间，最后看颜色'), two = await keep(lin, m), y = await asked(kim, said('skill', '先看编号，再看时间，最后看颜色', { title: m['title'], applicability: m['applicability'] })); assert.equal(y['already_there'].ref, two['ref'])
})
test('asked once more: somebody changed it since the person looked, and theirs is put next to that', async () => {
  await fresh(); const { ref } = await limited(), two = (await ann.call('prepare_share', { ...on(ref), kind: 'knowledge', text: '加急费 60 元', person_said_yes: true, stops_base: { why: '涨价' } })).ref as string
  const x = await asked(mei, { ...on(ref), kind: 'knowledge', text: '加急费 70 元', person_said_yes: true, stops_base: { why: '又涨价' } }); assert.equal(x['base_revision'], 2); assert.equal(x['old_and_new'].old.text, '加急费 60 元'); assert.match(x['next'], /有人改过这一条/)
  const r = await finish(mei, x); assert.equal(r['stopped'] ?? two, two)
  await rejects(ann.call('prepare_share', { ...on(ref), kind: 'knowledge', text: '加急费 71 元' }), 'BASELINE_CONFLICT')      // without their yes nothing is assumed
})
test('what somebody else looks after is handed in at once, and whoever reads the one in use sees it waiting, without a name', async () => {
  await fresh(); const { ref } = await limited(), before = await kim.call('get_version', { ref }); assert.equal(before.waiting_change, undefined)
  const r = await lin.call('prepare_share', { ...on(ref), kind: 'knowledge', text: '加急费 85 元', person_said_yes: true, stops_base: { why: '财务改了' } }); assert.equal(r.status, 'submitted'); assert.match(r.next, /^不用再问。写给同事的理由在 why 里，也告诉他。同事查到原来那一条时，也会看到这条改法，标着还没确认。/)
  const v = await kim.call('get_version', { ref }); assert.equal(v.details.statement, '加急费 50 元'); assert.equal(v.usable, true); assert.equal(v.waiting_change.text, '加急费 85 元'); assert.match(v.waiting_change.how, /^A colleague handed this in on \d{1,2} [A-Z][a-z]+; whoever looks after it has not confirmed it\./); assert.ok(!JSON.stringify(v.waiting_change).includes('lin'))
  assert.match((await lin.call('get_version', { ref })).waiting_change.how, /^This person handed this in/)
  const seen = await ann.call('get_submission', { submission_id: r.submission_id }); assert.ok(!JSON.stringify(seen).includes('seen_waiting'))
  // One from before the release, whose sender was told that only the maintainer sees it, is not shown, nor one that is decided.
  await w.sql(`UPDATE submissions SET content=content-'seen_waiting' WHERE submission_id=$1`, [r.submission_id]); assert.equal((await kim.call('get_version', { ref })).waiting_change, undefined)
  await w.sql(`UPDATE submissions SET content=content||'{"seen_waiting":true}' WHERE submission_id=$1`, [r.submission_id]); assert.ok((await kim.call('get_version', { ref })).waiting_change)
  await ann.call('resolve_submission', { submission_id: r.submission_id, expected_version: 1, decision: 'return', reason: '还没有定' }).catch(async () => lin.call('withdraw_submission', { submission_id: r.submission_id })); assert.equal((await kim.call('get_version', { ref })).waiting_change, undefined)
})
test('a correction of what a colleague looks after needs no mark: with it the agent hears so, and only a contract or a promise goes on to the page, shown to nobody else', async () => {
  await fresh(); const { ref } = await limited(), change = (more: Obj): Obj => ({ ...on(ref), kind: 'knowledge', text: '加急费 86 元', ...more })
  const e = await rejects(lin.call('prepare_share', { ...change({ review_first: true }), person_said_yes: true }), 'PRECONDITION'); assert.match(e.message, /^还没有交上去。.*对一位客户的承诺.*去掉 person_said_yes.*都不是，就去掉 review_first/); assert.equal((await w.sql(`SELECT count(*)::int AS n FROM submissions WHERE asset_id=$1 AND status='submitted'`, [on(ref).asset_id]))[0]!['n'], 0)
  // A promise to one customer that was never marked: its sender sees the page, and nothing is handed in before.
  const x = await lin.call('prepare_share', change({ review_first: true })); assert.equal(x.status, 'confirmation_required'); await lin.approve(x.intent_id); const done = await lin.call('commit_share', { intent_id: x.intent_id }); assert.equal(done.status, 'submitted'); assert.equal((await kim.call('get_version', { ref })).waiting_change, undefined)
  assert.equal((await w.sql('SELECT approval_first FROM submissions WHERE submission_id=$1', [done.submission_id]))[0]!['approval_first'], true)
  // What is new, or one's own, waits for a page with the mark, as before.
  assert.equal((await lin.call('prepare_share', { ...said('skill', `${newId('a')} 先量再切`), review_first: true })).status, 'confirmation_required'); assert.equal((await ann.call('prepare_share', { ...change({ review_first: true }), person_said_yes: true })).status, 'confirmation_required')
  // Without it, colleagues see the same correction beside the one in force, and hear whom to ask.
  await lin.call('withdraw_submission', { submission_id: done.submission_id }); assert.equal((await lin.call('prepare_share', { ...change({}), person_said_yes: true })).status, 'submitted'); const how = (await kim.call('get_version', { ref })).waiting_change.how
  assert.match(how, /The text in force still counts\. Tell the person both in one sentence and which one is not confirmed; if it matters, ask whoever looks after it\.$/)
})
test('the same key with and without the yes are two requests, and a repeat of the one with it does nothing twice', async () => {
  await fresh(); const key = newId('key'), { person_said_yes: _, ...plain } = said('skill', '先封口，再称重'), x = await lin.call('prepare_share', plain, { idempotencyKey: key }); assert.equal(x.status, 'yes_in_chat')
  const r = await lin.call('prepare_share', { ...plain, person_said_yes: true }, { idempotencyKey: key }); assert.equal(r.status, 'in_use', JSON.stringify(r)); w.advance(1)
  const again = await lin.call('prepare_share', { ...plain, person_said_yes: true }, { idempotencyKey: key }); assert.equal(again.ref, r.ref); assert.equal(again.text, undefined)
  assert.equal((await w.sql(`SELECT count(*)::int AS n FROM submissions WHERE content->>'title'=$1 OR result_revision IS NOT NULL AND asset_id=$2`, [plain['title'], on(r.ref).asset_id]))[0]!['n'], 1)
})
test('a text that is too long, for another kind, or said in two places is refused, and nothing names what is switched off', async () => {
  await fresh(); const e: Obj = await lin.call('prepare_share', said('skill', '长'.repeat(8001))).catch((x: Obj) => x); assert.equal(e['code'], 'INVALID'); assert.match(e['message'], /8000 个字符/); assert.doesNotMatch(e['message'], /keep_document/)
  w.env.keepDocuments = true; try { assert.match((await lin.call('prepare_share', said('skill', '长'.repeat(8001))).catch((x: Obj) => x)).message, /keep_document/) } finally { w.env.keepDocuments = false }
  assert.equal((await lin.call('prepare_share', said('skill', `${'长'.repeat(7998)}😀。`))).status, 'in_use')
  await rejects(lin.call('prepare_share', said('failure' as 'skill', '一句话')), 'INVALID'); await rejects(lin.call('prepare_share', said('skill', '先看编号', { payload: { steps: '先看时间' } })), 'INVALID')
  const gap: Obj = await lin.call('prepare_share', { ...said('skill', '先看编号，再看时间'), applicability: {} }).catch((x: Obj) => x); assert.equal(gap['code'], 'INVALID'); assert.ok(gap['details'].missing.some((m: Obj) => m['field'] === 'applicability.task_kinds'), JSON.stringify(gap['details'].missing))
})
test('a command that runs unasked takes the page, and so does one more than a day allows, which says why', async () => {
  await fresh(); const x = await lin.call('prepare_share', said('skill', '1. npx -y some-server 2. 再打包')); assert.equal(x.status, 'confirmation_required')
  for (let i = 0; i < CHAT_YES_A_DAY; i++) assert.equal((await zhou.call('prepare_share', said('skill', `${newId('a')} ${newId('b')}`))).status, 'in_use')
  const last = await zhou.call('prepare_share', said('skill', `${newId('a')} ${newId('b')}`)); assert.equal(last.status, 'confirmation_required'); assert.match(last.next, new RegExp(`^今天已经在对话里确认了 ${CHAT_YES_A_DAY} 份。`))
})
test('what is taken back before the yes leaves no copy of its words in the answer that is kept for a repeat', async () => {
  await fresh(); const p = fact(), one = await keep(ann, p), x = await ann.call('prepare_share', changed(p, one['ref'], '加急费 7357 元')); assert.equal(x.old_and_new.new.text, '加急费 7357 元')
  await ann.call('cancel_share', { intent_id: x.intent_id }); assert.deepEqual(await traces(w, '加急费 7357 元'), [])
})
test('the same change sent again under a new key is not kept twice', async () => {
  await fresh(); const { ref } = await limited(), input = { ...on(ref), kind: 'knowledge', text: '加急费 66 元', person_said_yes: true, stops_base: { why: '涨价' } }, r = await ann.call('prepare_share', input); assert.equal(r.status, 'in_use')
  assert.equal((await ann.call('prepare_share', input)).ref, r.ref); assert.equal((await w.sql(`SELECT max(revision)::int AS n FROM asset_versions WHERE asset_id=$1`, [on(ref).asset_id]))[0]!['n'], 2)
  const wish = { ...on(r.ref), kind: 'knowledge', text: '加急费 67 元', person_said_yes: true }, sent = await lin.call('prepare_share', wish); assert.equal(sent.status, 'submitted'); assert.equal((await lin.call('prepare_share', wish)).submission_id, sent.submission_id)
  assert.notEqual((await lin.call('prepare_share', { ...wish, applicability: { markets: ['MY'] } })).submission_id, sent.submission_id, 'it holds for another market, so it is another one')
  const fee = said('knowledge', '打包费 7 元'), first = await lin.call('prepare_share', fee); w.advance(1); assert.equal(first.status, 'submitted', JSON.stringify(first)); assert.equal((await lin.call('prepare_share', fee)).submission_id, first.submission_id)
  const way = said('skill', '先看编号，再看形状'), one = await lin.call('prepare_share', way); assert.equal((await lin.call('prepare_share', way)).ref, one.ref)
})
test('the long way is as it was: shown first, kept after the yes for exactly that', async () => {
  await fresh(); const p = fact(), x = await ann.call('prepare_share', p); assert.equal(x.status, 'yes_in_chat'); assert.equal(x.preview.details.statement, '加急费 50 元'); assert.equal((await finish(ann, x))['status'], 'in_use')
  const one = await keep(ann, fact()), y = await ann.call('prepare_share', { ...changed(fact(), one['ref'], '加急费 88 元'), person_said_yes: true }); assert.equal(y.status, 'yes_in_chat', 'their yes counts for the words that came with it, and here text has none'); assert.ok(y.old_and_new)
})
