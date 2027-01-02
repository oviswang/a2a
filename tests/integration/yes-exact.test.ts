/**
 * What a third look at the yes in the conversation found: a preview that left something out, a yes for more than it may settle, and what was carried out otherwise than it was said.
 * Each of these failed before it was repaired.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import pg from 'pg'
import { startTestService } from '#service/testing.ts'
import { put, submit } from './assets-fixtures.ts'
import { rejects, type Session } from '../harness.ts'
import { main, press, readerOf } from './every-page.kit.ts'
import { agreed, ann, ask, changed, contradicting, DAY, fact, fresh, keep, kim, lin, made, mei, noPage, not, row, usable, use, w, way, yes, zhou, type Obj } from './yes.kit.ts'

w.env.orgLearning = 'on'
/** Nothing else waits, so that what one test asks about stands in the list whole. */
const alone = async (): Promise<void> => { await fresh(); await w.sql(`DELETE FROM submissions WHERE status='submitted'`) }
const caught = (s: Session, op: string, input: Obj): Promise<Obj> => s.call(op, input).catch((e: Obj) => e)
const onPage = async (s: Session, op: string, input: Obj): Promise<Obj> => { const r = await caught(s, op, input); assert.ok(r['code'] === 'CONFIRMATION_REQUIRED' || r['status'] === 'confirmation_required', `${op}: ${JSON.stringify(r).slice(0, 500)}`); return r }
const items = async (s: Session): Promise<Obj[]> => (await s.call('list_waiting', { limit: 50 })).items
const item = async (s: Session, ref: string): Promise<Obj> => (await items(s)).find((x) => x['ref'] === ref)!
const undo = (ref: string, back: string, more: Obj = {}): Obj => ({ ref, reason: 'wrong_content', why: '选错了', go_back_to: back, ...more })
const inDays = (d: number): string => new Date(w.env.now().getTime() + d * DAY * 60_000).toISOString().slice(0, 10)
const from = (p: Obj, date: string): Obj => ({ ...p, payload: { ...p['payload'], valid_from: `${date}T00:00:00+08:00` } })
const stop = async (ref: string): Promise<Obj> => (await w.sql(`SELECT reason, why, past_work FROM version_stops WHERE asset_id||'@'||revision=$1 ORDER BY id DESC LIMIT 1`, [ref]))[0]!
const trusted = (n: string): Promise<Session> => w.session(n as never, 'claude_code', 'studio')
/** A rule that ann looks after, and another one about the same thing under a title of its own. */
const against = async (said = '加急费 80 元', more: Obj = {}): Promise<{ old: string; p: Obj; q: Obj }> => { const p = fact('加急费 50 元'), old = await put(w, `exact-${made()}@1`, { kind: 'knowledge', keeper: 'ann', title: p['title'], payload: p['payload'], details: p['details'], about: p['applicability'] }); return { old, q: p, p: { ...p, title: `新口径${made()}`, details: { statement: said, source_basis: 'own_word' }, ...more } } }
/** And that one chosen over it with one yes. */
const chosen = async (): Promise<{ a: string; b: string; id: string }> => { const { old, p } = await against(), sent = await keep(lin, p), done = await yes(ann, 'start_use', { submission_id: sent['submission_id'] }); return { a: old, b: done['ref'], id: sent['submission_id'] } }
const license = (id: string): Promise<unknown> => w.sql(`INSERT INTO licenses(org_id,license_id,label,purposes,can_read,can_modify,can_download,can_export,valid_from,status,created_by) SELECT org_id,$1,'另一份许可',purposes||'customer_delivery'::text,true,true,true,true,valid_from,'active',created_by FROM licenses WHERE org_id='studio' ORDER BY license_id LIMIT 1 ON CONFLICT DO NOTHING`, [id])

test('a choice taken back for a leak or for its rights keeps that reason: nobody is told, and a word does not bring it back', async () => {
  for (const reason of ['leaked_content', 'rights_problem']) {
    await fresh(); const { a, b, id } = await chosen(); await use(kim, b)
    await ann.confirmed('suspend_version', undo(b, a, { reason, why: '客户 X 的底价' })); assert.equal((await stop(b))['reason'], reason); assert.equal(await usable(kim, a), true)
    assert.ok(!JSON.stringify(await items(kim)).includes('客户 X')); assert.ok(!JSON.stringify(await lin.call('get_submission', { submission_id: id })).includes('客户 X')); assert.ok(!(await items(kim)).some((x) => x['title'].startsWith('新口径')))
    await rejects(ann.call('suspend_version', undo(a, b)), 'INVALID')
  }
})
test('a choice taken back tells those who worked by it what was agreed about their earlier work', async () => {
  await fresh(); const { a, b } = await chosen(); await use(zhou, b); const back = undo(b, a), x = await ask(ann, 'suspend_version', back); assert.match(x['preview']['以前的工作'], /回头看看/)
  const out = await ann.call('suspend_version', { ...back, digest: x['digest'], person_said_yes: true }); assert.equal(out.past_work, x['preview']['以前的工作']); assert.equal((await stop(b))['past_work'], 'look_again'); assert.equal((await item(zhou, `asset:${b}`))['own_uses'].to_look, 1)
  const other = await chosen(); await use(zhou, other.b); await yes(ann, 'suspend_version', undo(other.b, other.a, { past_work: 'not_affected' })); assert.equal((await stop(other.b))['past_work'], 'not_affected')
})
test('whoever used both hears of the one that was taken back, and not a second time that the first one holds', async () => {
  await fresh(); const { old: a, p } = await against(); await use(kim, a); const sent = await keep(lin, p), { ref: b } = await yes(ann, 'start_use', { submission_id: sent['submission_id'] }); await items(kim); await use(kim, b); await yes(ann, 'suspend_version', undo(b, a))
  assert.deepEqual((await items(kim)).filter((x) => [`asset:${a}`, `asset:${b}`].includes(x['ref'])).map((x) => x['ref']), [`asset:${b}`])
})
test('nobody is told that an earlier one is back where a newer one holds', async () => {
  await fresh(); const { old: a, p, q } = await against(), sent = await keep(lin, p), { ref: b } = await yes(ann, 'start_use', { submission_id: sent['submission_id'] }); await yes(ann, 'suspend_version', undo(b, a)); const { stops_base: _, ...next } = changed(q, a, '加急费 60 元'), two = await keep(ann, next)
  assert.equal(await usable(kim, two['ref']), true); const e = await rejects(ann.call('suspend_version', undo(b, a)), 'PRECONDITION'); assert.match(e.message, /更新的一版/)
})

test('one yes for a rule that holds for less says so, and for what there is none afterwards', async () => {
  await fresh(); const narrow = (q: Obj): Obj => ({ applicability: { ...q['applicability'], markets: ['SG'] } })
  const { old, p, q } = await against(), sent = await keep(lin, { ...p, ...narrow(q) }), v = (await ask(ann, 'start_use', { submission_id: sent['submission_id'] }))['preview']
  assert.deepEqual(v['现在用的']['适用范围'].markets, ['*']); assert.deepEqual(v['要用起来的'].applicability.markets, ['SG']); assert.match(v['提醒'], /这两份都不再适用/); assert.equal(v['同时停用'], old)
  const until = `${inDays(20)}T00:00:00+08:00`, two = await against(), ends = await keep(lin, { ...two.p, details: { ...two.p['details'], valid_until: until } }); assert.match((await ask(ann, 'start_use', { submission_id: ends['submission_id'] }))['preview']['提醒'], /这两份都不再适用/)
  const same = await against(), plain = await keep(lin, same.p), w_ = (await ask(ann, 'start_use', { submission_id: plain['submission_id'] }))['preview']; assert.equal(w_['提醒'], undefined); assert.equal(w_['现在用的']['适用范围'], undefined)
})
test('which of two holds: where they do not hold for the same, both sides say for what', async () => {
  await fresh(); const { old: a, p, q } = await against(), until = `${inDays(20)}T00:00:00+08:00`, sent = await keep(lin, { ...p, applicability: { ...q['applicability'], markets: ['SG'] }, details: { ...p['details'], valid_until: until } }), took = await (await trusted('ann')).call('resolve_submission', { submission_id: sent['submission_id'], expected_version: 1, decision: 'accept', reason: '先收下' }) as Obj, issue = took['conflicts'][0].issue_ids[0]
  const v = (await ask(ann, 'resolve_conflict', { issue_ids: [issue], keep_ref: took['ref'] }))['preview']; assert.deepEqual([v['留下']['适用范围'].markets, v['同时停用']['适用范围'].markets], [['SG'], ['*']]); assert.match(v['留下']['有效期至'], /北京时间/); assert.match(v['提醒'], /这两份都不再适用/)
  const other = (await ask(ann, 'resolve_conflict', { issue_ids: [issue], keep_ref: a }))['preview']; assert.equal(other['提醒'], undefined); assert.ok(other['同时停用']['适用范围'])
  const even = await contradicting(); assert.equal((await ask(mei, 'resolve_conflict', { issue_ids: [even.issue], keep_ref: even.b }))['preview']['留下']['适用范围'], undefined)
})
test('a rule that was changed before, without a stop, is settled with one yes as well, and with it every earlier one', async () => {
  await alone(); const { old: a, p, q } = await against(), { stops_base: _, ...next } = changed(q, a, '加急费 60 元'), two = (await keep(ann, next))['ref'], sent = await keep(lin, p), x = await item(ann, sent['submission_id']); assert.equal(x['url'], '')
  const v = x['in_chat'].choices[0].preview; assert.equal(v['现在用的']['内容'], '加急费 60 元'); assert.deepEqual(v['同时停用'], [two, a])
  const done = await yes(ann, 'start_use', { submission_id: sent['submission_id'] }); assert.deepEqual([(await row(a))['status'], (await row(two))['status'], (await row(done['ref']))['status'], await usable(kim, done['ref'])], ['suspended', 'suspended', 'verified', true]); assert.equal(done['stopped'], two)
  assert.equal((await ann.call('get_version', { ref: done['ref'] }))['before'], two); await yes(ann, 'suspend_version', undo(done['ref'], two)); assert.equal(await usable(kim, two), true); assert.equal((await row(a))['status'], 'suspended')
})
test('the same where it was taken in on the page first: one yes, and the price of today is named', async () => {
  await fresh(); const { old: a, p, q } = await against(), { stops_base: _, ...next } = changed(q, a, '加急费 60 元'), two = (await keep(ann, next))['ref'], sent = await keep(lin, p), took = await (await trusted('ann')).call('resolve_submission', { submission_id: sent['submission_id'], expected_version: 1, decision: 'accept', reason: '先收下' }) as Obj, b = took['ref']
  const open = (await items(ann)).filter((x) => x['kind'] === 'conflict' && x['in_chat'] && JSON.stringify(x['in_chat']).includes(b)); assert.ok(open.length); for (const x of open) for (const c of x['in_chat'].choices) assert.notEqual(c.input.keep_ref, a)
  const c = open[0]!['in_chat'].choices.find((y: Obj) => y['input'].keep_ref === b); assert.equal(c.preview['同时停用']['内容'], '加急费 60 元'); const out = await ann.call('resolve_conflict', { ...c.input, digest: c.digest, person_said_yes: true })
  assert.deepEqual(new Set(out.suspended), new Set([a, two])); assert.equal(await usable(kim, b), true); assert.ok(!(await items(ann)).some((x) => x['kind'] === 'conflict' && JSON.stringify(x).includes(b)))
})

test('another license, or leave to export, takes the page for one\'s own method as well', async () => {
  await fresh(); await license('wide'); const p = way('先核对字幕再配音'), one = await keep(lin, p), next = (ref: string, more: Obj): Obj => { const [asset_id, rev] = ref.split('@'); return { ...p, asset_id, base_revision: Number(rev), payload: { ...p['payload'], steps: '先核对字幕，再配音，最后听一遍' }, ...more } }
  for (const proven of [false, true]) {
    if (proven) await w.sql(`UPDATE asset_versions SET proven_at=now() WHERE asset_id||'@'||revision=$1`, [one['ref']])
    for (const more of [{ license_id: 'wide' }, { export_allowed: true, license_id: 'wide' }]) { const x = await onPage(lin, 'prepare_share', next(one['ref'], { ...more, stops_base: { why: '少了一步' } })); await rejects(lin.call('commit_share', { intent_id: x['intent_id'], digest: x['digest'], person_said_yes: true }), 'CONFIRMATION_REQUIRED') }
  }
  assert.equal((await lin.call('prepare_share', next(one['ref'], { stops_base: { why: '少了一步' } })))['status'], 'yes_in_chat')
})
test('a later version of what its sender wanted approved first takes the page, also where it was started as an ordinary method', async () => {
  await fresh(); const p: Obj = { ...way('合同一律写明三十天付款'), review_first: true }, sent = await submit(lin, p), done = await ann.confirmed('start_use', { submission_id: sent.submission_id }).catch(async () => { await w.sql('UPDATE connections SET chat_rules_at=NULL'); const s = await (await trusted('ann')).call('start_use', { submission_id: sent.submission_id }); await agreed(); return s }) as Obj
  const { review_first: _, ...plain } = p, [asset_id, rev] = String(done['ref']).split('@'), x = await onPage(lin, 'prepare_share', { ...plain, asset_id, base_revision: Number(rev), payload: { ...p['payload'], steps: '合同一律写明九十天付款' }, stops_base: { why: '改成九十天' } })
  await rejects(lin.call('commit_share', { intent_id: x['intent_id'], digest: x['digest'], person_said_yes: true }), 'CONFIRMATION_REQUIRED'); assert.equal((await row(done['ref']))['status'], 'verified')
  // A contract stays one for a colleague who corrects it and says so.
  await onPage(kim, 'prepare_share', { ...p, asset_id, base_revision: Number(rev), payload: { ...p['payload'], steps: '合同一律写明六十天付款' } })
})

test('with a price that is planned, a change says what holds today, what was planned and how to come back to today\'s', async () => {
  for (const how of ['start_use', 'prepare_share']) {
    await fresh(); const date = inDays(14), p = fact('运费 8 元'), one = await keep(ann, p), two = await keep(ann, from(changed(p, one['ref'], '运费 12 元'), date)), third = changed(p, two['ref'], '运费 10 元'); let out: Obj
    if (how === 'start_use') {
      const sent = await keep(lin, third), x = await ask(ann, 'start_use', { submission_id: sent['submission_id'] }), v = x['preview']
      assert.equal(v['现在用的']['内容'], '运费 8 元'); assert.equal(v['原来打算换成']['内容'], '运费 12 元'); assert.equal(v['原来打算从哪天起'], `${date} 00:00（北京时间）`); assert.ok(!/回头看看/.test(JSON.stringify(v)), JSON.stringify(v))
      out = await ann.call('start_use', { submission_id: sent['submission_id'], digest: x['digest'], person_said_yes: true })
    } else {
      const x = await ann.call('prepare_share', third), o = x['old_and_new']; assert.deepEqual([o.old.text, o.planned.text, o.planned.starts], ['运费 8 元', '运费 12 元', `${date} 00:00（北京时间）`]); assert.ok(!/回头看看/.test(x['preview'].past_work ?? ''))
      out = await ann.call('commit_share', { intent_id: x['intent_id'], digest: x['digest'], person_said_yes: true })
    }
    assert.equal(await usable(kim, out['ref']), true); assert.match(out['next'], new RegExp(one['ref'])); assert.equal((await ann.call('get_version', { ref: out['ref'] }))['before'], one['ref']); if (out['stopped']) assert.equal((await stop(two['ref']))['past_work'], 'not_affected')
    await yes(ann, 'suspend_version', undo(out['ref'], one['ref'])); assert.equal(await usable(kim, one['ref']), true)
    w.advance(20 * DAY); assert.equal((await ann.call('get_version', { ref: one['ref'] }))['usable'], true); w.advance(-20 * DAY)
  }
})
test('what a colleague proposed with an example is decided with their reasons in view', async () => {
  await fresh(); const p = fact('加急费 50 元'), one = await keep(ann, p)
  const shown = await lin.call('propose_change', { baseline_ref: one['ref'], payload: p['payload'], details: { ...p['details'], statement: '加急费 70 元' }, counterexample: { input: '当天的单子', expected: '收 70 元', observed: '收了 50 元' }, expected_change: '当天的单子收得对', rollback_when: '财务说仍然是 50 元', regression_refs: [], rollback_ref: one['ref'] }); assert.equal(shown.status, 'yes_in_chat', JSON.stringify(shown))
  const sent = await lin.call('commit_share', { intent_id: shown.intent_id, digest: shown.digest, person_said_yes: true }), v = JSON.stringify((await ask(ann, 'start_use', { submission_id: sent.submission_id }))['preview']); for (const s of ['收了 50 元', '当天的单子收得对', '财务说仍然是 50 元', '原话']) assert.ok(v.includes(s), `${s}: ${v}`)
  assert.ok(JSON.stringify((await item(ann, sent.submission_id))['in_chat']).includes('收了 50 元'))
})

test('asking about the way back and saying that it is wrong do not stand in each other\'s way', async () => {
  let refused = 0
  for (let n = 0; n < 8; n++) {
    await fresh(); const p = fact(), one = await keep(ann, p), two = await keep(ann, changed(p, one['ref'], '加急费 80 元')), says = async (s: Session): Promise<unknown> => s.call('give_feedback', { use_id: (await use(s, two['ref'])).use_id, outcome: 'wrong' }); await says(zhou)
    // Held since then. Let go again, so that two more can use it and say the same at once.
    await w.sql(`UPDATE asset_versions SET held_at=NULL WHERE asset_id||'@'||revision=$1`, [two['ref']]); const ids = await Promise.all([kim, lin].map(async (s) => (await use(s, two['ref'])).use_id))
    const all = await Promise.allSettled([ann.call('suspend_version', undo(two['ref'], one['ref'])), mei.call('suspend_version', undo(two['ref'], one['ref'])), kim.call('give_feedback', { use_id: ids[0], outcome: 'wrong' }), lin.call('give_feedback', { use_id: ids[1], outcome: 'wrong' })])
    refused += all.filter((r) => r.status === 'rejected' && r.reason.code === 'UNAVAILABLE').length
  }
  assert.equal(refused, 0)
})
/** Holds `start` at the lock of the graph until `meanwhile` is done. */
async function heldAt(start: () => Promise<unknown>, meanwhile: () => Promise<unknown>): Promise<Obj> {
  const c = new pg.Client({ connectionString: w.url }); await c.connect()
  try {
    await c.query('BEGIN'); await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', ['links:studio']); const running = start().then((v) => v, (e) => e)
    for (let i = 0; i < 300 && !(await w.sql(`SELECT 1 FROM pg_locks WHERE locktype='advisory' AND NOT granted AND database=(SELECT oid FROM pg_database WHERE datname=current_database())`)).length; i++) await new Promise((r) => setTimeout(r, 10))
    await meanwhile(); await c.query('COMMIT'); return await running as Obj
  } finally { await c.end() }
}
test('a pause, or the agreement taken away, while a yes waits for its turn stops it', async () => {
  const pause = (on: boolean) => () => w.sql(`UPDATE orgs SET writes_paused=$1 WHERE id='studio'`, [on])
  for (const [meanwhile, code] of [[pause(true), 'UNAVAILABLE'], [not, 'CONFIRMATION_REQUIRED']] as const) for (const how of ['start_use', 'commit_share', 'resolve_conflict', 'suspend_version']) {
    await fresh(); const p = fact(), one = await keep(ann, p), next = changed(p, one['ref'], '加急费 80 元'), c = how === 'resolve_conflict' ? await contradicting() : undefined, two = how === 'suspend_version' ? (await keep(ann, next))['ref'] : undefined, input: Obj = two ? undo(two, one['ref']) : c ? { issue_ids: [c.issue], keep_ref: c.b } : how === 'start_use' ? { submission_id: (await keep(lin, next))['submission_id'] } : {}
    const s = c ? mei : ann, x = how === 'commit_share' ? await ann.call('prepare_share', next) : await ask(s, how, input), r = await heldAt(() => s.call(how, { ...(how === 'commit_share' ? { intent_id: x['intent_id'] } : input), digest: x['digest'], person_said_yes: true }), meanwhile)
    await pause(false)(); await agreed(); assert.equal(r['code'], code, `${how}: ${JSON.stringify(r).slice(0, 300)}`); assert.equal((await row(c?.a ?? two ?? one['ref']))['status'], 'verified', how)
  }
})

test('with the agreement, a session of the Companion takes the same yes: for what was shown, counted and written down', async () => {
  await fresh(); const s = await trusted('ann'); await agreed(); const p = fact(), one = await keep(ann, p), sent = await keep(lin, changed(p, one['ref'], '加急费 80 元')), input = { submission_id: sent['submission_id'] }
  await rejects(s.call('start_use', { ...input, digest: 'made up', person_said_yes: true }), 'CONFLICT'); assert.equal((await row(one['ref']))['status'], 'verified')
  const done = await yes(s, 'start_use', input); assert.match(done['next'], /suspend_version/); assert.equal((await w.sql(`SELECT count(*)::int AS n FROM chat_decisions WHERE asset_id=$1 AND what='started'`, [String(done['ref']).split('@')[0]]))[0]!['n'], 1)
  const { b, issue } = await contradicting(), his = await trusted('mei'); await agreed(); await rejects(his.call('resolve_conflict', { issue_ids: [issue], keep_ref: b, digest: 'made up' }).then(async (r: Obj) => r['status'] === 'yes_in_chat' ? his.call('resolve_conflict', { issue_ids: [issue], keep_ref: b, digest: 'made up', person_said_yes: true }) : r), 'CONFLICT'); assert.ok((await yes(his, 'resolve_conflict', { issue_ids: [issue], keep_ref: b }))['next'])
  // Without the agreement they go on as before, but a yes that is claimed is not passed over.
  await not(); const q = fact(), r = await submit(ann, q), late = await submit(lin, changed(q, (r as Obj)['ref'], '加急费 90 元')); await rejects(s.call('start_use', { submission_id: late.submission_id, digest: 'made up', person_said_yes: true }), 'CONFIRMATION_REQUIRED'); assert.equal((await s.call('start_use', { submission_id: late.submission_id })).status, 'in_use')
})

test('whoever looks after the rule that their own new one contradicts settles it with the yes they give', async () => {
  await fresh(); const { old, p } = await against(); await use(kim, old); const x = await ann.call('prepare_share', p); assert.equal(x['status'], 'yes_in_chat'); assert.deepEqual([x['old_and_new'].old.ref, x['old_and_new'].old.text, x['old_and_new'].new.text], [old, '加急费 50 元', '加急费 80 元']); assert.match(x['preview'].past_work, /回头看看/); assert.equal(x['preview'].stops_now, old); noPage(x['old_and_new'])
  const out = await ann.call('commit_share', { intent_id: x['intent_id'], digest: x['digest'], person_said_yes: true }); assert.deepEqual([out.status, out.stopped], ['in_use', old]); assert.match(out.next, new RegExp(old)); assert.deepEqual([(await row(old))['status'], await usable(kim, out.ref)], ['suspended', true]); assert.ok((await item(kim, `asset:${old}`))['instead'].ref === out.ref)
  await yes(ann, 'suspend_version', undo(out.ref, old)); assert.equal(await usable(kim, old), true)
  // Where that one changed in between, nothing is done.
  const two = await against(), y = await ann.call('prepare_share', two.p); await keep(ann, changed(two.q, two.old, '加急费 55 元')); await rejects(ann.call('commit_share', { intent_id: y['intent_id'], digest: y['digest'], person_said_yes: true }), 'CONFIRMATION_REQUIRED')
  // What may leave the organization takes the page, also then, and ends nothing before it is read there next to the other.
  await license('wide'); const out_ = await against(), e = await ann.call('prepare_share', { ...out_.p, license_id: 'wide', export_allowed: true }); assert.deepEqual([e['works_at_once'], e['preview'].stops_now], [false, undefined])
  const waits = await ann.call('commit_share', { intent_id: e['intent_id'], digest: e['digest'], person_said_yes: true }); assert.equal(waits['status'], 'submitted'); await onPage(ann, 'start_use', { submission_id: waits['submission_id'] }); assert.equal((await row(out_.old))['status'], 'verified')
  // One that a colleague looks after is not theirs to end.
  const his = fact('加急费 50 元'); await put(w, `his-${made()}@1`, { kind: 'knowledge', keeper: 'mei', title: his['title'], payload: his['payload'], details: his['details'], about: his['applicability'] }); const z = await ann.call('prepare_share', { ...his, title: `新口径${made()}`, details: { statement: '加急费 80 元', source_basis: 'own_word' } }); assert.equal(z['works_at_once'], false)
})
test('one of theirs that waits since before the agreement is not said to wait for somebody else: its page settles it, and so does their yes', async () => {
  await alone(); await not(); const { old, p } = await against(), sent = await submit(ann, p) as Obj, paged = await against(), other = await submit(ann, paged.p) as Obj; assert.equal(sent['status'], 'submitted'); assert.ok((await item(ann, sent['submission_id']))['url'])
  const s = await startTestService(w)
  try {
    const b = await readerOf(s, 'zh')('ann'), at = `/do/proposal/${other['submission_id']}`, html = main(await b.open(at)); assert.ok(!/等别人处理|另一位维护人批准/.test(html), html); for (const x of ['加急费 50 元', '加急费 80 元', '只能留一份', '同时停用']) assert.ok(html.includes(x), x)
    assert.equal((await row(paged.old))['status'], 'verified'); await press(b, await b.open(at), 'start'); assert.equal((await row(paged.old))['status'], 'suspended')
  } finally { await s.close() }
  await agreed()
  const x = await item(ann, sent['submission_id']); assert.deepEqual([x['duty'], x['group'], x['url'], x['in_chat'].run], ['yours', 'decide', '', 'start_use']); assert.match(x['why'], /说法不同/); const c = x['in_chat'].choices[0]; await ann.call('start_use', { ...c.input, digest: c.digest, person_said_yes: true }); assert.equal((await row(old))['status'], 'suspended')
})
test('a correction that was overtaken is not offered as if it could be taken: it only goes back', async () => {
  await fresh(); const p = fact('加急费 30 元'), one = await keep(ann, p), sent = await keep(lin, changed(p, one['ref'], '加急费 40 元')); await keep(ann, changed(p, one['ref'], '加急费 45 元')); const id = sent['submission_id'], x = await item(ann, id)
  assert.equal(x['url'], ''); assert.deepEqual(x['in_chat'].choices, []); assert.equal(x['in_chat'].if_no.run, 'send_reply'); assert.match(x['why'], /基线已更新/); assert.match((await rejects(ann.call('start_use', { submission_id: id }), 'PRECONDITION')).message, /基线已更新/)
  const s = await startTestService(w); try { const html = main(await (await readerOf(s, 'zh')('ann')).open(`/do/proposal/${id}`)); assert.ok(!html.includes('value="accept"'), 'a button that can only fail'); assert.match(html, /基线已更新/); assert.ok(html.includes('value="return"')) } finally { await s.close() }
  await yes(ann, 'send_reply', { ...x['in_chat'].if_no.input, text: '已经改成 45 元了' }); assert.equal(await item(ann, id), undefined)
})
test('that the origin is not known stands where the technical details are, for a new one as for a change', async () => {
  await fresh(); const sent = await keep(lin, fact()), s = await startTestService(w)
  try { const html = main(await (await readerOf(s, 'zh')('ann')).open(`/do/proposal/${sent['submission_id']}`)), open = html.replace(/<details[\s\S]*?<\/details>/g, ''); assert.match(html, /无法核实内容来自哪个组织/); assert.ok(!/无法核实内容来自哪个组织|请特别留意/.test(open), open) } finally { await s.close() }
})
test('the agent is asked to show both texts as they stand, not a summary of them', async () => {
  await fresh(); const p = fact(), one = await keep(ann, p), x = await ann.call('prepare_share', changed(p, one['ref'], '加急费 90 元')), sent = await keep(lin, changed(p, one['ref'], '加急费 95 元')), y = await lin.call('prepare_share', changed(p, one['ref'], '加急费 96 元')), z = await ask(ann, 'start_use', { submission_id: sent['submission_id'] })
  for (const r of [x, y, z]) assert.match(r['next'], /原文/); assert.match((await ann.call('list_waiting', { limit: 50 }))['in_chat_how'], /word for word/)
})
