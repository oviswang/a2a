/**
 * What one more look at the yes in the conversation found: a plan that came all the same, something that ended unseen or was offered again after it had ended, and a word that was not true.
 * Each of these failed before it was repaired.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import pg from 'pg'
import { answer } from '#service/answers.ts'
import { startTestService } from '#service/testing.ts'
import { openConflictIssues } from '#domain/assets/conflicts.ts'
import { drainOutbox } from '#domain/worker.ts'
import { sweepExpired } from '#service/jobs.ts'
import { readFileSync } from 'node:fs'
import { join, put, submit } from './assets-fixtures.ts'
import { type Session } from '../harness.ts'
import { main, press, readerOf } from './every-page.kit.ts'
import { agreed, ann, ask, changed, DAY, fact, fresh, keep, kim, lin, made, mei, not, row, usable, use, w, way, yes, zhou, type Obj } from './yes.kit.ts'

w.env.orgLearning = 'on'
/** Nothing else waits, so that what one test asks about stands in the list whole. */
const alone = async (): Promise<void> => { await fresh(); await w.sql(`DELETE FROM submissions WHERE status='submitted'`) }
const items = async (s: Session): Promise<Obj[]> => (await s.call('list_waiting', { limit: 50 })).items
const item = async (s: Session, ref: string): Promise<Obj | undefined> => (await items(s)).find((x) => x['ref'] === ref)
const undo = (ref: string, back: string, more: Obj = {}): Obj => ({ ref, reason: 'wrong_content', why: '先不涨了', go_back_to: back, ...more })
const inDays = (d: number): string => new Date(w.env.now().getTime() + d * DAY * 60_000).toISOString().slice(0, 10)
const from = (p: Obj, date: string): Obj => ({ ...p, payload: { ...p['payload'], valid_from: `${date}T00:00:00+08:00` } })
const plain = ({ stops_base: _, ...p }: Obj): Obj => p
const trusted = (n: string): Promise<Session> => w.session(n as never, 'claude_code', 'studio')
const stops = (ref: string): Promise<Obj[]> => w.sql(`SELECT reason, past_work, swapped FROM version_stops WHERE asset_id||'@'||revision=$1 ORDER BY id`, [ref])
/** What a colleague's agent is given for this work, in that language. */
const given = async (p: Obj, language?: string): Promise<string[]> => (((await kim.call('suggest_assets', { task_kind: p['applicability'].task_kinds[0], explicit: true, ...(language ? { language } : {}) })).cards ?? []) as Obj[]).filter((c) => c['kind'] === 'knowledge').map((c) => c['ref'])
/** The same so many days from now. */
const later = async (days: number, p: Obj): Promise<string[]> => { w.advance(days * DAY); await agreed(); try { return await given(p) } finally { w.advance(-days * DAY) } }
/** A rule that ann looks after, and another one about the same thing under a title of its own. */
const against = async (said = '加急费 80 元', more: Obj = {}, about: Obj = {}): Promise<{ old: string; p: Obj; q: Obj }> => { const p = fact('加急费 50 元'), applicability = { ...p['applicability'], ...about }, q = { ...p, applicability }, old = await put(w, `more-${made()}@1`, { kind: 'knowledge', keeper: 'ann', title: p['title'], payload: p['payload'], details: p['details'], about: applicability }); return { old, q, p: { ...q, title: `新口径${made()}`, details: { statement: said, source_basis: 'own_word' }, ...more } } }
/** Taken in on the page, so that the two stand against each other until somebody chooses. */
const takenIn = async (p: Obj): Promise<{ ref: string; conflicts: { with: string; issue_ids: string[] }[] }> => await (await trusted('ann')).call('resolve_submission', { submission_id: (await keep(lin, p))['submission_id'], expected_version: 1, decision: 'accept', reason: '先收下' }) as never
const contradictions = async (s: Session, ref: string): Promise<Obj[]> => { const open = new Set((await w.sql(`SELECT o.issue_id FROM issues i JOIN issues o ON o.org_id=i.org_id AND o.trait=i.trait WHERE i.issue_type='conflict' AND i.target_id||'@'||i.target_rev=$1`, [ref])).map((x) => x['issue_id'])); return (await items(s)).filter((x) => x['kind'] === 'conflict' && open.has(x['ref'])) }
const withPage = async (who: string, run: (b: Awaited<ReturnType<Awaited<ReturnType<typeof readerOf>>>>) => Promise<void>): Promise<void> => { const s = await startTestService(w); try { await run(await readerOf(s, 'zh')(who as never)) } finally { await s.close() } }
/** What stands on a page without opening anything. */
const inView = (html: string): string => html.replace(/<details[\s\S]*?<\/details>/g, '')

test('a planned price that is put off does not come on its first day, however that was agreed to, and nobody is told', async () => {
  for (const how of ['commit_share', 'with a reason', 'start_use', 'page']) {
    await alone(); const p = fact('运费 8 元'), one = await keep(ann, p), two = await keep(ann, from(changed(p, one['ref'], '运费 12 元'), inDays(5))), put_off = from(changed(p, two['ref'], '运费 15 元'), inDays(30)); let three: string
    if (how === 'page') {
      const id = (await keep(lin, plain(put_off)))['submission_id']
      await withPage('ann', async (b) => { const html = main(await b.open(`/do/proposal/${id}`)); for (const x of ['现在用的', '运费 8 元', '原来打算换成', '运费 12 元', '原来打算从哪天起']) assert.ok(inView(html).includes(x), `${x}: ${inView(html)}`); await press(b, await b.open(`/do/proposal/${id}`), 'start') })
      three = (await lin.call('get_submission', { submission_id: id })).result_ref
    } else if (how === 'start_use') {
      const input = { submission_id: (await keep(lin, plain(put_off)))['submission_id'] }, x = await ask(ann, 'start_use', input); assert.equal(x['preview']['原来打算换成']['内容'], '运费 12 元'); assert.ok(!/回头看看/.test(JSON.stringify(x['preview'])))
      three = (await yes(ann, 'start_use', input))['ref']
    } else {
      const x = await ann.call('prepare_share', how === 'with a reason' ? put_off : plain(put_off)); assert.equal(x['old_and_new'].planned.text, '运费 12 元'); assert.ok(!/没有用上/.test(x['notice'] ?? ''), x['notice'])
      three = (await ann.call('commit_share', { intent_id: x['intent_id'], digest: x['digest'], person_said_yes: true })).ref
    }
    assert.deepEqual([await given(p), await later(10, p), await later(40, p)], [[one['ref']], [one['ref']], [three]], how)
    assert.deepEqual((await stops(two['ref'])).map((x) => [x['past_work'], x['swapped']]), [['not_affected', true]], how); for (const s of [kim, lin, zhou]) assert.ok(!JSON.stringify(await items(s)).includes(two['ref']), how)
  }
})
test('a planned price ends as well where the next one holds at once and nobody said that it was wrong', async () => {
  await alone(); const p = fact('运费 8 元'), one = await keep(ann, p), two = await keep(ann, from(changed(p, one['ref'], '运费 12 元'), inDays(5))), three = await keep(ann, plain(changed(p, two['ref'], '运费 10 元')))
  assert.equal((await row(two['ref']))['status'], 'suspended'); await yes(ann, 'suspend_version', undo(three['ref'], one['ref'])); assert.deepEqual([await given(p), await later(10, p)], [[one['ref']], [one['ref']]])
})
test('calling a plan off takes every earlier plan with it, and what holds today goes on past their days', async () => {
  for (const how of ['yes', 'page']) {
    await fresh(); const p = fact('运费 8 元'), one = await keep(ann, p), two = await keep(ann, from(changed(p, one['ref'], '运费 12 元'), inDays(5))), three = await keep(ann, from(plain(changed(p, two['ref'], '运费 15 元')), inDays(30)))
    // As it stands where both were agreed to before one took the place of the other.
    await w.sql(`UPDATE asset_versions SET status='verified' WHERE asset_id||'@'||revision=$1`, [two['ref']]); await w.sql(`DELETE FROM version_stops WHERE asset_id||'@'||revision=$1`, [two['ref']])
    if (how === 'yes') await yes(ann, 'suspend_version', undo(three['ref'], one['ref'])); else { await not(); await ann.confirmed('suspend_version', undo(three['ref'], one['ref'])); await agreed() }
    assert.deepEqual([await given(p), await later(10, p), await later(40, p)], [[one['ref']], [one['ref']], [one['ref']]], how)
  }
})
test('whoever approves a change that somebody else wrote ends the plan with it, and reads that before', async () => {
  await fresh(); const p = fact('运费 8 元'), one = await keep(ann, p), two = await keep(ann, from(changed(p, one['ref'], '运费 12 元'), inDays(5))), took = await (await trusted('ann')).call('resolve_submission', { submission_id: (await keep(lin, from(plain(changed(p, two['ref'], '运费 15 元')), inDays(30))))['submission_id'], expected_version: 1, decision: 'accept', reason: '先收下' }) as Obj, ref = took['ref'] as string
  await (await trusted('mei')).confirmed('record_review', { target: `asset:${ref}`, rubric_ref: await put(w, `plan-standard-${made()}@1`, { kind: 'judgment', about: p['applicability'] }), sample_digest: `sample-${made()}`, verdict: 'pass', hard_failure: false, blind: true, holdout: true, cases: [{ id: 'c1', result: 'pass' }], reasons: '逐条核对，内容可用。' })
  const boss = await trusted('ann'), x = await boss.call('approve_version', { ref, reason: '核对过' }); assert.deepEqual([x['preview']['原来打算换成']['内容'], x['preview']['旧版本还在用']], ['运费 12 元', undefined]); assert.match(x['preview']['原来打算从哪天起'], /北京时间/)
  await boss.confirmed('approve_version', { ref, reason: '核对过' }); assert.deepEqual([await given(p), await later(10, p), await later(40, p)], [[one['ref']], [one['ref']], [ref]])
})

test('one yes for a rule in a narrower language says for what there is none afterwards', async () => {
  for (const [wide, narrow, left] of [['zh', 'zh-TW', 'zh-CN'], ['en', 'en-US', 'en-GB']] as const) {
    await fresh(); const { old, p, q } = await against('加急费 80 元', {}, { languages: [wide] }), sent = await keep(lin, { ...p, applicability: { ...q['applicability'], languages: [narrow] } }), input = { submission_id: sent['submission_id'] }
    assert.deepEqual(await given(q, left), [old]); const v = (await ask(ann, 'start_use', input))['preview']; assert.match(v['提醒'] ?? '', /这两份都不再适用/, narrow); assert.deepEqual(v['现在用的']['适用范围'].languages, [wide])
    await yes(ann, 'start_use', input); assert.deepEqual(await given(q, left), [])
    // The other way round nothing is left without a rule, and both sides still say for what they hold.
    const back = await against('加急费 80 元', {}, { languages: [narrow] }), wider = await keep(lin, { ...back.p, applicability: { ...back.q['applicability'], languages: [wide] } }), v2 = (await ask(ann, 'start_use', { submission_id: wider['submission_id'] }))['preview']; assert.equal(v2['提醒'], undefined); assert.ok(v2['现在用的']['适用范围'])
  }
})

test('the page that confirms one\'s own rule over another of theirs shows that one, and what is left without a rule', async () => {
  await fresh(); const { old, p, q } = await against(), x = await ann.call('prepare_share', { ...p, applicability: { ...q['applicability'], markets: ['SG'] } }); assert.equal(x['status'], 'yes_in_chat')
  await withPage('ann', async (b) => {
    const html = main(await b.open(`/confirm/${x['intent_id']}`)), open = inView(html); for (const s of ['现在用的', '加急费 50 元', '加急费 80 元', '只能留一份', '都不再适用', '同时停用', old, '回头看看']) assert.ok(open.includes(s), `${s}: ${open}`)
    assert.equal((html.match(/<button(?![^>]*class="plain)/g) ?? []).length, 1); assert.equal((open.match(/回头看看/g) ?? []).length, 1)
  })
  assert.equal((await row(old))['status'], 'verified')
})

test('a contradiction is over once one of the two was corrected so that they agree: nobody is asked to choose, and nothing is stopped twice', async () => {
  for (const stopped of [true, false]) {
    await alone(); const { old: a, p, q } = await against(); await use(kim, a); const { ref: b } = await takenIn(p); assert.equal((await contradictions(ann, b)).length, 1)
    const next = changed(q, a, '加急费 80 元', { stops_base: { why: '费用涨了', past_work: 'not_affected' } }), x = await ann.call('prepare_share', stopped ? next : plain(next)); assert.equal(x['status'], 'yes_in_chat', JSON.stringify(x)); const two = await ann.call('commit_share', { intent_id: x['intent_id'], digest: x['digest'], person_said_yes: true })
    assert.deepEqual(await contradictions(ann, b), [], `stopped ${stopped}`); assert.deepEqual(await given(q), [two.ref]); assert.deepEqual((await stops(a)).map((z) => [z['reason'], z['past_work']]), stopped ? [['wrong_content', 'not_affected']] : []); assert.ok(!(await items(kim)).some((i) => i['own_uses']?.to_look))
    // What contradicts the one from before only is no reason any more to keep a new one waiting.
    const third = await ann.call('prepare_share', { ...p, title: `再一份${made()}` }); assert.deepEqual(third['preview'].contradicts, [])
  }
})
test('a rule that its own later version has replaced does not come back beside one that says otherwise, when the later one is held', async () => {
  for (const before of [true, false]) {
    await alone(); const { old: a, p, q } = await against(), next = plain(changed(q, a, '加急费 80 元')); let b: string
    if (before) { b = (await takenIn(p)).ref; await keep(ann, next) } else { await keep(ann, next); b = (await keep(ann, p))['ref'] }
    const two = `${a.split('@')[0]}@2`, u = await use(kim, two); await kim.call('give_feedback', { use_id: u['use_id'], outcome: 'wrong', note: '不对' })
    assert.deepEqual(await given(q), before ? [] : [b]); for (const s of [kim, lin, zhou]) assert.ok(!JSON.stringify(await items(s)).includes(a))
  }
})
test('a version that was stopped in between does not come back against one that has held since', async () => {
  await fresh(); const { old: a, p, q } = await against(), two = await keep(ann, changed(q, a, '加急费 80 元')), other = await keep(ann, { ...p, title: `再一份${made()}` }); assert.equal(await usable(kim, other['ref']), true)
  const r = await ann.call('suspend_version', undo(two['ref'], a)).catch((e: Obj) => e) as Obj; assert.equal(r['code'], 'PRECONDITION', JSON.stringify(r)); assert.deepEqual([(await row(a))['status'], (await row(two['ref']))['status'], await usable(kim, other['ref'])], ['suspended', 'verified', true])
})
test('where one side of an open contradiction had ended before, only the other one can be kept, and nothing is stopped again', async () => {
  await alone(); const { old: a, p, q } = await against(), { ref: b } = await takenIn(p), two = await keep(ann, changed(q, a, '加急费 80 元', { stops_base: { why: '费用涨了', past_work: 'not_affected' } }))
  // As it stands where that happened before such a contradiction was closed with it.
  await w.sql(`UPDATE issues SET status='open', resolution=NULL WHERE issue_type='conflict' AND trait IN (SELECT trait FROM issues WHERE target_id||'@'||target_rev=$1)`, [b])
  const [x] = await contradictions(ann, b), choices = x!['in_chat'].choices as Obj[]; assert.deepEqual(choices.map((c) => c['input'].keep_ref), [b]); assert.ok(!('同时停用' in choices[0]!['preview']), JSON.stringify(choices[0]))
  const e = await ann.call('resolve_conflict', { issue_ids: [x!['ref']], keep_ref: a }).catch((r: Obj) => r) as Obj; assert.equal(e['code'], 'CONFLICT', JSON.stringify(e)); assert.match(e['message'], /不在使用中/)
  await ann.call('resolve_conflict', { ...choices[0]!['input'], digest: choices[0]!['digest'], person_said_yes: true }); assert.deepEqual([(await stops(a)).map((z) => [z['reason'], z['past_work']]), await usable(kim, two['ref']), (await contradictions(ann, b)).length], [[['wrong_content', 'not_affected']], true, 0])
})
test('one that contradicts two is not said to hold after the first choice', async () => {
  await alone(); const q = fact(), about = (m: string): Obj => ({ ...q['applicability'], markets: [m] }), two: string[] = []; for (const m of ['SG', 'MY']) two.push(await put(w, `more-${m.toLowerCase()}-${made()}@1`, { kind: 'knowledge', keeper: 'ann', title: `规定 ${m} ${made()}`, payload: q['payload'], details: { statement: `${m} 一口价`, source_basis: 'own_word' }, about: about(m) }))
  const took = await takenIn({ ...q, title: `统一价${made()}`, details: { statement: '都是 70 元', source_basis: 'own_word' } }), input = (other: string): Obj => ({ issue_ids: [took.conflicts.find((c) => c.with === other)!.issue_ids[0]], keep_ref: took.ref })
  const first = await ask(ann, 'resolve_conflict', input(two[0]!)); assert.match(first['preview']['什么时候能用'], /也处理好以后/); assert.ok(!/马上生效|检查和批准/.test(first['preview']['什么时候能用'])); assert.equal((await yes(ann, 'resolve_conflict', input(two[0]!)))['usable'], false)
  assert.match((await ask(ann, 'resolve_conflict', input(two[1]!)))['preview']['什么时候能用'], /马上生效/); assert.equal((await yes(ann, 'resolve_conflict', input(two[1]!)))['usable'], true); assert.equal(await usable(kim, took.ref), true)
})

test('a correction that was overtaken uses up no yes', async () => {
  await alone(); const p = fact('加急费 30 元'), one = await keep(ann, p), gone = (await keep(lin, changed(p, one['ref'], '加急费 40 元')))['submission_id']; await keep(ann, changed(p, one['ref'], '加急费 45 元'))
  const q = fact('运费 3 元'), two = await keep(ann, q), open = (await keep(lin, changed(q, two['ref'], '运费 4 元')))['submission_id'], spend = (n: number) => w.sql(`INSERT INTO chat_decisions(org_id,actor_id,what,asset_id,revision,stopped,at) SELECT 'studio','user_ann','started',$1,1,'{}',$2 FROM generate_series(1,$3)`, [String(two['ref']).split('@')[0], w.env.now(), n]); await fresh(); await spend(9)
  assert.equal((await item(ann, gone))!['in_chat'].if_no.run, 'send_reply'); const x = (await item(ann, open))!; assert.deepEqual([x['url'], x['in_chat']?.run], ['', 'start_use'])
  await spend(1); const all = await ann.call('list_waiting', { limit: 50 }), back = all.items.find((i: Obj) => i['ref'] === gone); assert.equal(back.in_chat.if_no.run, 'send_reply'); assert.ok(all.in_chat_how); assert.ok((await item(ann, open))!['url'])
})
test('one\'s own rule against another of theirs counts as a decision, in every view', async () => {
  await alone(); await not(); const { p } = await against(), id = (await submit(ann, p) as Obj)['submission_id']; await agreed()
  const his = (await keep(lin, (await against()).p))['submission_id']
  const all = await ann.call('list_waiting', { limit: 50 }), only = await ann.call('list_waiting', { view: 'decisions', limit: 50 }); assert.deepEqual(all.items.filter((x: Obj) => x['ref'] === his).map((x: Obj) => [x['group'], x['duty'], x['in_chat'].run]), [['decide', 'yours', 'start_use']]); assert.equal(all.counts.decide, all.items.filter((x: Obj) => x['group'] === 'decide').length); assert.ok(only.items.some((x: Obj) => x['ref'] === id)); assert.equal(only.total, all.counts.decide)
  const look = await ann.call('list_waiting', { scheduled: true, limit: 50 }); assert.ok(look.items.some((x: Obj) => x['ref'] === id)); assert.equal(look.counts.decide, look.items.filter((x: Obj) => x['group'] === 'decide').length)
})
test('one\'s own rule that its page lets them settle is not said to wait for a maintainer', async () => {
  await alone(); await not(); const { p } = await against(), x = await ann.call('prepare_share', p); assert.ok(!/由负责人选一条/.test(x['next']), x['next']); assert.match(x['next'], /网页/); assert.equal(x['preview'].second_maintainer, undefined)
  await ann.approve(x['intent_id']); const out = await ann.call('commit_share', { intent_id: x['intent_id'] }); assert.equal(out.status, 'submitted'); assert.ok(!/维护人决定|等你处理的事/.test(JSON.stringify(out)), JSON.stringify(out)); assert.match(out.next, /只能留一份/); assert.match(out.next, new RegExp(`/do/proposal/${out.submission_id}`))
  const i = (await item(ann, out.submission_id))!; assert.deepEqual([i['group'], i['duty']], ['decide', 'yours']); assert.match(i['why'], /只能留一份/); assert.match(i['url'], new RegExp(out.submission_id)); await agreed()
  // Against one that a colleague looks after it does wait.
  const his = fact(); await put(w, `more-his-${made()}@1`, { kind: 'knowledge', keeper: 'mei', title: his['title'], payload: his['payload'], details: his['details'], about: his['applicability'] }); await not(); const y = await submit(ann, { ...his, title: `新口径${made()}`, details: { statement: '加急费 80 元', source_basis: 'own_word' } }) as Obj; await agreed(); assert.equal((await item(ann, y['submission_id']))!['group'], 'waiting')
})
test('a doubt about a rule is over once that rule has ended in favour of another', async () => {
  await alone(); const p = fact(), one = await keep(ann, p), u = await use(kim, one['ref']); await kim.call('give_feedback', { use_id: u['use_id'], outcome: 'wrong', note: '不对' }); const asset = String(one['ref']).split('@')[0]
  await yes(ann, 'start_use', { submission_id: (await keep(lin, { ...p, title: `新口径${made()}`, details: { statement: '加急费 80 元', source_basis: 'own_word' } }))['submission_id'] }); assert.equal((await row(one['ref']))['status'], 'suspended')
  const open = (await w.sql(`SELECT issue_id FROM issues WHERE target_id=$1 AND status<>'closed'`, [asset])).map((x) => x['issue_id']); assert.deepEqual(open, []); for (const s of [ann, mei]) assert.ok(!(await items(s)).some((x) => x['kind'] === 'report' && x['title'] === p['title']))
})
test('what is agreed to says for what each of the two holds, also where it is one\'s own', async () => {
  await fresh(); const narrow = await against(), x = (await ann.call('prepare_share', { ...narrow.p, applicability: { ...narrow.q['applicability'], markets: ['SG'] } }))['old_and_new']; assert.match(x.note, /都不再适用/); assert.deepEqual([x.old.applicability.markets, x.new.applicability.markets], [['*'], ['SG']])
  const wide = await against('加急费 80 元', {}, { markets: ['SG'] }), until = `${inDays(20)}T00:00:00+08:00`, y = (await ann.call('prepare_share', { ...wide.p, applicability: { ...wide.q['applicability'], markets: ['*'] }, details: { ...wide.p['details'], valid_until: until } }))['old_and_new']; assert.deepEqual([y.old.applicability.markets, y.new.applicability.markets], [['SG'], ['*']]); assert.match(y.new.valid_until, /北京时间/)
  const same = (await ann.call('prepare_share', (await against()).p))['old_and_new']; assert.equal(same.old.applicability, undefined); assert.equal(same.new.applicability, undefined)
})
test('a keeper who starts a colleague\'s ordinary method is told how it is stopped', async () => {
  await fresh(); const waits = async (s: Session): Promise<string> => { await w.sql(`UPDATE orgs SET use_first=false WHERE id='studio'`); try { return (await keep(s, way()))['submission_id'] } finally { await w.sql(`UPDATE orgs SET use_first=true WHERE id='studio'`) } }
  const theirs = await yes(ann, 'start_use', { submission_id: await waits(lin) }); assert.ok(!/说一声就行/.test(theirs['next']), theirs['next']); assert.match(theirs['next'], /suspend_version/); assert.match(theirs['next'], /网页/)
  const own = await yes(ann, 'start_use', { submission_id: await waits(ann) }); assert.match(own['next'], /说一声就行/)
})
test('a yes and the same proposal taken in on the page at that moment do not stand in each other\'s way', async () => {
  let refused = 0; const his = await trusted('mei'), c = new pg.Client({ connectionString: w.url }); await c.connect()
  // Whoever takes one in waits for its turn before it holds the proposal, and so does whoever takes it back.
  for (const take of [(id: string) => his.call('resolve_submission', { submission_id: id, expected_version: 1, decision: 'accept', reason: '先收下' }), (id: string) => lin.call('withdraw_submission', { submission_id: id })]) try {
    await fresh(); const id = (await keep(lin, { ...fact(), title: `等一等${made()}` }))['submission_id']
    await c.query('BEGIN'); await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', ['links:studio']); const running = take(id)
    for (let i = 0; i < 300 && !(await w.sql(`SELECT 1 FROM pg_locks WHERE locktype='advisory' AND NOT granted AND database=(SELECT oid FROM pg_database WHERE datname=current_database())`)).length; i++) await new Promise((r) => setTimeout(r, 10))
    try { await w.sql('SELECT 1 FROM submissions WHERE submission_id=$1 FOR UPDATE NOWAIT', [id]) } finally { await c.query('COMMIT'); await running }
  } catch (e) { await c.end(); throw e }
  await c.end()
  for (let n = 0; n < 10; n++) {
    await fresh(); const p = fact(), one = await keep(ann, p), input = { submission_id: (await keep(lin, changed(p, one['ref'], '加急费 90 元')))['submission_id'] }, x = await ask(ann, 'start_use', input)
    const all = await Promise.allSettled([ann.call('start_use', { ...input, digest: x['digest'], person_said_yes: true }), his.call('resolve_submission', { ...input, expected_version: 1, decision: 'accept', reason: '先收下' })]); refused += all.filter((r) => r.status === 'rejected' && r.reason.code === 'UNAVAILABLE').length
  }
  assert.equal(refused, 0)
})

test('a plan that was called off keeps nobody from what holds today, also when it turns out after its day that nobody should have read it', async () => {
  for (const how of ['put off', 'stopped alone']) {
    await alone(); const p = fact('运费 8 元'), one = await keep(ann, p), two = await keep(ann, from(changed(p, one['ref'], '运费 12 元'), inDays(5))), stop = async (input: Obj): Promise<Obj> => (await trusted('ann')).call('suspend_version', input)
    if (how === 'put off') await keep(ann, from(changed(p, two['ref'], '运费 15 元'), inDays(30))); else await stop({ ref: two['ref'], reason: 'wrong_content', why: '不涨了' })
    w.advance(10 * DAY); try { await fresh(); assert.deepEqual(await given(p), [one['ref']], how); await stop({ ref: two['ref'], reason: 'leaked_content' }); assert.deepEqual([await given(p), await usable(kim, one['ref'])], [[one['ref']], true], how) } finally { w.advance(-10 * DAY) }
  }
})
test('a plan that something contradicts takes nothing away from today, and the one who keeps it reads that the old one goes on', async () => {
  await alone(); const p = fact('加急费 50 元'), one = (await keep(ann, p))['ref'], plan = (await keep(ann, from(changed(p, one, '加急费 80 元'), inDays(5))))['ref'], b = await takenIn({ ...p, title: `另一份${made()}` }); assert.deepEqual(b.conflicts.map((c) => c.with), [plan])
  const found = async (): Promise<string[]> => ((await kim.call('search_assets', { query: p['title'] })).items as Obj[]).filter((x) => x['title'] === p['title']).map((x) => x['ref']); assert.deepEqual([await given(p), await found()], [[one], [one]])
  const input = { issue_ids: [b.conflicts[0]!.issue_ids[0]], keep_ref: plan }; assert.match((await ask(ann, 'resolve_conflict', input))['preview']['什么时候能用'], /在那以前，继续用旧的/); await yes(ann, 'resolve_conflict', input); assert.deepEqual([await given(p), await later(10, p)], [[one], [plan]])
})
test('one that a colleague doubted is not said to hold at once where it is kept against another', async () => {
  await alone(); const { old: a, p, q } = await against(), b = await takenIn(p); await w.sql(`UPDATE asset_versions SET first_use_at=verified_at, confirmed_by='user_ann' WHERE asset_id||'@'||revision=$1`, [a]); await w.sql(`UPDATE asset_versions SET held_at=$2 WHERE asset_id||'@'||revision=$1`, [a, w.env.now()])
  const input = { issue_ids: [b.conflicts[0]!.issue_ids[0]], keep_ref: a }, x = await ask(ann, 'resolve_conflict', input); assert.match(x['preview']['什么时候能用'], /现在先不要使用/); assert.ok(!/马上生效/.test(x['preview']['什么时候能用'])); assert.equal((await yes(ann, 'resolve_conflict', input))['usable'], false); assert.deepEqual(await given(q), [])
})
test('a rule of somebody else does not end a replaced one that something in use still needs', async () => {
  await alone(); const { old: one, p, q } = await against(), id = one.split('@')[0]!, skill = await put(w, `more-needs-${made()}@1`, { keeper: 'mei' }); await put(w, `${id}@2`, { kind: 'knowledge', title: q['title'], payload: q['payload'], details: p['details'], about: q['applicability'] }); await w.sql(`UPDATE assets SET maintainer_id='user_mei' WHERE asset_id=$1`, [id]); await join(w, skill, one, 'derived_from', 'required')
  assert.deepEqual([await usable(kim, skill), await usable(kim, one)], [true, true]); const x = await ann.call('prepare_share', p); assert.deepEqual(x['preview'].contradicts, [one])
  assert.equal((await ann.call('commit_share', { intent_id: x['intent_id'], digest: x['digest'], person_said_yes: true })).status, 'submitted'); assert.deepEqual([await usable(kim, skill), (await row(one))['status']], [true, 'verified'])
})
test('work made before a new price is not called into question when that new price turns out to be wrong', async () => {
  await alone(); const { old: a, p, q } = await against(); await use(kim, a); await takenIn(p); const two = (await keep(ann, plain(changed(q, a, '加急费 80 元'))))['ref']; assert.deepEqual(await stops(a), [])
  await keep(ann, { ...changed(q, two, '加急费 70 元'), stops_base: { why: '80 是写错的', past_work: 'look_again' } }); const told = (await items(kim)).filter((x) => x['ref'] === `asset:${a}`); assert.ok(!told.some((x) => x['own_uses']?.to_look), JSON.stringify(told))
})
test('once a plan that agrees has begun, the one before it is no choice any more', async () => {
  await alone(); const { old: a, p, q } = await against(), { ref: b } = await takenIn(p), two = (await keep(ann, from(plain(changed(q, a, '加急费 80 元')), inDays(5))))['ref'], kept = async (): Promise<string[]> => ((await contradictions(ann, b))[0]!['in_chat'].choices as Obj[]).map((c) => c['input'].keep_ref).sort()
  assert.deepEqual(await kept(), [a, b].sort()); w.advance(10 * DAY); try {
    await fresh(); assert.deepEqual([await kept(), await given(q)], [[b], [two]]); const issue = (await contradictions(ann, b))[0]!['ref'], e = await ann.call('resolve_conflict', { issue_ids: [issue], keep_ref: a }).catch((r: Obj) => r) as Obj; assert.equal(e['code'], 'CONFLICT', JSON.stringify(e)); assert.match(e['message'], /不在使用中/)
    await yes(ann, 'resolve_conflict', { issue_ids: [issue], keep_ref: b }); assert.deepEqual([(await given(q)).sort(), await contradictions(ann, b)], [[b, two].sort(), []])
  } finally { w.advance(-10 * DAY) }
})

/** What the service holds of them, whoever looks: which contradictions are open, by version. */
const open = async (...refs: string[]): Promise<string[]> => (await w.sql(`SELECT DISTINCT target_id||'@'||target_rev AS r FROM issues WHERE issue_type='conflict' AND status<>'closed' AND target_id||'@'||target_rev=ANY($1) ORDER BY 1`, [refs])).map((x) => x['r'])
const rule = (p: Obj, statement: string, keeper: string, more: Obj = {}): Promise<string> => put(w, `more-${made()}-${keeper}-${Math.random().toString(36).slice(2, 7)}@1`, { kind: 'knowledge', keeper, author: keeper, title: p['title'], payload: p['payload'], details: { ...p['details'], statement }, about: p['applicability'], ...more } as never)
const linked = async (who: string, src: string, dst: string): Promise<unknown> => (await trusted(who)).call('link_assets', { src: `asset:${src}`, dst: `asset:${dst}`, relation: 'contradicted_by', requirement: 'evidence', basis: '同一笔费用两个说法' })
/** As the service opens one when it finds it. */
const found = (ref: string, other: string): Promise<unknown> => w.env.db.tx({ user: 'user_mei', org: 'studio' }, (tx) => openConflictIssues({ tx, org: { id: 'studio' }, now: w.env.now(), enqueue: async () => {} } as never, ref, [other]))
/** What the agent was told to call for taking it back. */
const named = (r: Obj): string | undefined => /go_back_to 写 (\S+@\d+)/.exec(r['next'] ?? '')?.[1]
const tried = async (run: Promise<unknown>): Promise<Obj> => await run.catch((e: Obj) => e) as Obj

test('a contradiction that somebody recorded by hand, or about something worded differently, stays open when one side is changed', async () => {
  await alone(); const p = fact('当天加急收 50 元'), a = await rule(p, '当天加急收 50 元', 'ann'), b = await rule({ ...p, payload: fact()['payload'] }, '急件一律 80 元', 'mei'); await linked('ann', a, b); assert.deepEqual(await open(a, b), [a, b].sort())
  await keep(ann, plain(changed(p, a, '当天加急收 50 元，当天交付'))); assert.deepEqual([await open(a, b), await usable(kim, b), (await contradictions(mei, a)).length], [[a, b].sort(), false, 1])
  const q = fact(), c = await rule(q, '加急 50 元', 'ann'), s = await put(w, `more-standard-${made()}@1`, { kind: 'judgment', keeper: 'mei', about: q['applicability'] }); await linked('ann', c, s)
  await keep(ann, plain(changed(q, c, '加急 50 元，当天交付'))); assert.deepEqual([await open(c, s), await usable(kim, s)], [[c, s].sort(), false])
  // Whoever recorded one had a reason that the two texts may not show, so that alone does not end it either.
  const t = fact(), g = await rule(t, '加急 50 元', 'ann'), h = await rule(t, '加急 80 元', 'mei'); await linked('ann', g, h); await keep(ann, plain(changed(t, g, '加急 80 元'))); assert.deepEqual(await open(g, h), [g, h].sort())
  // The service found this one itself, and only the name of what it is about was worded anew.
  const { old: d, p: other, q: r } = await against(), e = await takenIn(other), next = plain(changed(r, d, '加急费 50 元')); await keep(ann, { ...next, payload: { ...next['payload'], scope: `${next['payload'].scope}，国内单` } }); assert.deepEqual(await open(d, e.ref), [d, e.ref].sort())
  assert.deepEqual((await ann.call('prepare_share', { ...other, title: `再一份${made()}` }))['preview'].contradicts, [d])
})
test('a contradiction with a rule for a few stays open while the new version says otherwise, and its keeper hears nothing of that rule', async () => {
  await alone(); const p = fact('运费 8 元'), a = await rule(p, '运费 8 元', 'ann'), r = await rule(p, '运费 12 元', 'mei', { scope: 'restricted' }); await w.sql(`INSERT INTO grants(org_id,grant_id,asset_id,revision,user_id,actions,purpose,created_by) VALUES ('studio',$1,$2,1,'user_zhou','{read}','x','user_mei')`, [`gr-${made()}`, r.split('@')[0]])
  await found(r, a); const his = await trusted('zhou'); assert.equal(await usable(his, r), false)
  const x = await ann.call('prepare_share', plain(changed(p, a, '运费 9 元'))), out = await ann.call('commit_share', { intent_id: x['intent_id'], digest: x['digest'], person_said_yes: true }); assert.deepEqual([await open(a, r), await usable(his, r)], [[a, r].sort(), false]); assert.ok(!JSON.stringify([x, out, await items(ann)]).includes(r.split('@')[0]!))
  // One that agrees with it is another matter.
  await keep(ann, plain(changed(p, out.ref, '运费 12 元'))); assert.deepEqual([await open(a, r), await usable(his, r)], [[], true])
})

test('one\'s own rule stops no version that somebody else looks after: work under way with it goes on, and it is not given out again beside that rule', async () => {
  await alone(); const p = fact('加急费 50 元'), one = (await keep(mei, p))['ref'], u = await use(zhou, one); await keep(mei, plain(changed(p, one, '加急费 80 元'))); const two = `${one.split('@')[0]}@2`
  const mine = (await keep(ann, { ...p, title: `另一条${made()}`, details: { statement: '加急费 80 元', source_basis: 'own_word' } }))['ref'], going = async (): Promise<Obj> => (await zhou.call('suggest_assets', { task_kind: p['applicability'].task_kinds[0], explicit: true, in_progress_ref: one }))['in_progress']
  assert.ok(u['use_id']); assert.deepEqual([(await row(one))['status'], await stops(one), (await going())['blocked'], await open(one, two, mine), (await zhou.call('get_version', { ref: one }))['usable']], ['verified', [], false, [], true]); assert.deepEqual((await given(p)).sort(), [mine, two].sort())
  // The later one is doubted: the one before it says otherwise than the rule that holds, so it is nothing for new work.
  const his = await use(kim, two); await kim.call('give_feedback', { use_id: his['use_id'], outcome: 'wrong', note: '不对' }); assert.deepEqual([await given(p), (await going())['blocked'], await open(one, two, mine)], [[mine], false, []])
  const read = await kim.call('get_version', { ref: one }); assert.equal(read['usable'], false); assert.match(read['notice'], /有争议/); assert.ok(!JSON.stringify(await kim.call('suggest_assets', { task_kind: 'elsewhere_entirely', explicit: true })).includes(one))
  // Without that rule nothing speaks against it.
  await ann.call('suspend_version', { ref: mine, reason: 'wrong_content', why: '不对' }); assert.deepEqual(await given(p), [one])
})
test('the way back that an answer names after a choice works as it says, and otherwise none is named', async () => {
  const back = async (out: Obj, kept: string, to: string): Promise<void> => { assert.equal(named(out), to, out['next']); const input = undo(kept, to), x = await ask(ann, 'suspend_version', input); assert.ok(!('现在用的' in x['preview']), JSON.stringify(x['preview'])); const r = await ann.call('suspend_version', { ...input, digest: x['digest'], person_said_yes: true }); assert.deepEqual([r.restored, r.past_work, (await row(to))['status'], (await row(kept))['status']], [to, undefined, 'verified', 'suspended']) }
  // Kept, and not in force yet: it contradicts something else as well, or still needs its approval.
  await alone(); const q = fact(), about = (m: string): Obj => ({ ...q['applicability'], markets: [m] }), two: string[] = []; for (const m of ['SG', 'MY']) two.push(await rule({ ...q, applicability: about(m) }, `${m} 一口价`, 'ann'))
  const took = await takenIn({ ...q, title: `统一价${made()}`, details: { statement: '都是 70 元', source_basis: 'own_word' } }), issue = (r: { conflicts: { with: string; issue_ids: string[] }[] }, other: string): string => r.conflicts.find((c) => c.with === other)!.issue_ids[0]!
  await back(await yes(ann, 'resolve_conflict', { issue_ids: [issue(took, two[0]!)], keep_ref: took.ref }), took.ref, two[0]!); assert.deepEqual([await usable(kim, two[0]!), await usable(kim, two[1]!)], [true, true])
  await alone(); const { old: a, p } = await against(), b = await takenIn(p); await back(await yes(ann, 'resolve_conflict', { issue_ids: [issue(b, a)], keep_ref: b.ref, approval_first: true }), b.ref, a); assert.equal(await usable(kim, a), true)
  // The one that ended had a plan that never began: people went by the one before it.
  await alone(); const r = fact('加急费 50 元'), one = (await keep(ann, r))['ref'], plan = (await keep(ann, from(plain(changed(r, one, '加急费 60 元')), inDays(5))))['ref'], c = await takenIn({ ...r, title: `另一份${made()}`, details: { statement: '加急费 80 元', source_basis: 'own_word' } }); let out: Obj = {}
  for (const other of c.conflicts) if (await open(other.with).then((x) => x.length)) out = await yes(ann, 'resolve_conflict', { issue_ids: [other.issue_ids[0]], keep_ref: c.ref })
  assert.deepEqual(c.conflicts.map((x) => x.with), [one, plan]); assert.equal(named(out), one, out['next']); await sayBack(c.ref, one); assert.deepEqual(await given(r), [one])
  // A later version of the one that ended is in force, for fewer languages: nothing to go back to.
  await alone(); const { old: d, p: s, q: t } = await against(), e = await takenIn(s); await keep(ann, { ...plain(changed(t, d, '加急费 80 元')), applicability: { ...t['applicability'], languages: ['zh'] } }); assert.deepEqual(await open(d, e.ref), [d, e.ref].sort())
  const last = await yes(ann, 'resolve_conflict', { issue_ids: [issue(e, d)], keep_ref: e.ref }); assert.equal(named(last), undefined, last['next']); assert.match(last['next'], /prepare_share/); assert.equal((await tried(ann.call('suspend_version', undo(e.ref, d))))['code'], 'PRECONDITION')
})
const sayBack = (ref: string, to: string): Promise<Obj> => yes(ann, 'suspend_version', undo(ref, to))

test('a contradiction left open from before is over once a later version agrees: the next run of the jobs closes it, and nobody looks at old work', async () => {
  for (const planned of [false, true]) {
    await alone(); const { old: a, p, q } = await against(); await use(kim, a); const b = await takenIn(p), id = a.split('@')[0]!
    if (planned) await keep(ann, from(plain(changed(q, a, '加急费 80 元')), inDays(5)))
    else await put(w, `${id}@2`, { kind: 'knowledge', title: q['title'], payload: q['payload'], details: p['details'], about: q['applicability'] })      // as an older service left it
    assert.equal((await contradictions(ann, b.ref)).length, 1); await sweepExpired(w.env); await drainOutbox(w.env); assert.equal((await open(a, b.ref)).length, planned ? 2 : 0)
    if (planned) w.advance(10 * DAY)
    try {
      await agreed(); if (planned) { await sweepExpired(w.env); await drainOutbox(w.env) }
      assert.deepEqual([await open(a, b.ref), await contradictions(ann, b.ref), await stops(a), (await row(a))['status']], [[], [], [], 'verified']); assert.ok(!(await items(kim)).some((x) => x['ref'] === `asset:${a}`)); assert.deepEqual(await given(q), [`${id}@2`])
    } finally { if (planned) w.advance(-10 * DAY) }
  }
  // Where nothing else happened since, the line in docs/deploy.md sets that going.
  await alone(); const { old: a, p, q } = await against(), b = await takenIn(p); await put(w, `${a.split('@')[0]}@2`, { kind: 'knowledge', title: q['title'], payload: q['payload'], details: p['details'], about: q['applicability'] }); await w.sql(`UPDATE outbox SET status='done'`)
  await deployed('close contradictions'); await drainOutbox(w.env); assert.deepEqual(await open(a, b.ref), [])
})
/** Runs what docs/deploy.md has under this name. */
const deployed = async (what: string): Promise<Obj[]> => { const sql = new RegExp(`\`\`\`sql\\n-- ${what}[^\\n]*\\n([^\`]+)\`\`\``).exec(readFileSync(new URL('../../docs/deploy.md', import.meta.url), 'utf8'))![1]!; return (await w.admin.query(sql.replace('now()', `'${w.env.now().toISOString()}'::timestamptz`)) as unknown as { rows: Obj[] }[]).flatMap((r) => r.rows ?? []) }

test('plans that were put off before the upgrade and would still start are listed, and their keeper calls them off', async () => {
  await alone(); const p = fact('加急费 50 元'), one = (await keep(ann, p))['ref'], plan = (await keep(ann, from(plain(changed(p, one, '加急费 80 元')), inDays(5))))['ref'], three = (await keep(ann, plain(changed(p, plan, '加急费 60 元'))))['ref'], listed = async (): Promise<Obj[]> => (await deployed('plans put off')).filter((r) => String(r['plan']).startsWith(one.split('@')[0]!))
  assert.deepEqual(await listed(), []); await w.sql(`UPDATE asset_versions SET status='verified' WHERE asset_id||'@'||revision=$1`, [plan])      // as an older service left it
  const [x, ...rest] = await listed(); assert.deepEqual([x!['plan'], x!['newer'], rest.length], [plan, three, 0]); await ann.call('suspend_version', { ref: plan, reason: 'other' }); await agreed(); assert.deepEqual([await listed(), await given(p), await later(10, p)], [[], [three], [three]])
})
test('when it can be used is said in English as well where two things stand in the way', async () => {
  await alone(); const q = fact(), about = (m: string): Obj => ({ ...q['applicability'], markets: [m] }), two: string[] = []; for (const m of ['SG', 'MY']) two.push(await rule({ ...q, applicability: about(m) }, `${m} 一口价`, 'ann'))
  const took = await takenIn({ ...q, title: `统一价${made()}`, details: { statement: '都是 70 元', source_basis: 'own_word' } }), x = await ask(ann, 'resolve_conflict', { issue_ids: [took.conflicts[0]!.issue_ids[0]], keep_ref: took.ref, approval_first: true })
  assert.deepEqual([...x['preview']['什么时候能用'].matchAll(/也处理好以后|还要先检查和批准/g)].length, 2); assert.match(JSON.stringify(answer(x as never)), /once that is settled too\. The one that stays still needs its check and approval\./)
  // One that a colleague doubted, kept against one of two: also in the list of what waits. Only so much of what would change stands in one answer, so what earlier tests left open must not take its room.
  await alone(); await w.sql(`UPDATE issues SET status='closed' WHERE issue_type='conflict' AND status<>'closed'`); const r = fact('加急费 90 元'), held = (await keep(ann, r))['ref'], u = await use(kim, held); await kim.call('give_feedback', { use_id: u['use_id'], outcome: 'wrong', note: '不对' })
  for (const m of ['SG', 'MY']) await takenIn({ ...r, title: `${m}${made()}`, applicability: { ...r['applicability'], markets: [m] }, details: { statement: `${m} 一口价`, source_basis: 'own_word' } })
  const all = await ann.call('list_waiting', { limit: 50 }); assert.match(JSON.stringify(all), /也处理好以后，才能用。有同事说/); assert.match(JSON.stringify(answer(all as never)), /once that is settled too\. A colleague said that this method is wrong/)
})
test('a yes that comes second hears what holds now', async () => {
  await alone(); const p = fact('加急费 50 元'), one = await keep(ann, p), id = (await keep(lin, changed(p, one['ref'], '加急费 60 元')))['submission_id'], mine = await ask(ann, 'start_use', { submission_id: id }), hers = await ask(mei, 'start_use', { submission_id: id }), ref = `${String(one['ref']).split('@')[0]}@2`
  const first = await ann.call('start_use', { submission_id: id, digest: mine['digest'], person_said_yes: true }); assert.equal(first.ref, ref)
  for (const again of [() => mei.call('start_use', { submission_id: id, digest: hers['digest'], person_said_yes: true }), () => ann.call('start_use', { submission_id: id, digest: mine['digest'], person_said_yes: true }), () => ann.call('start_use', { ref })]) { const r = await again(); assert.deepEqual([r.ref, r.status, r.confirmed], [ref, 'in_use', true]); assert.match(r.notice, /已经生效/) }
  // What has ended since is not said to be in use, and somebody it was never for learns nothing.
  assert.ok(!/in_use|@2/.test(JSON.stringify(await tried(zhou.call('start_use', { submission_id: id }))))); const three = (await keep(ann, changed(p, ref, '加急费 70 元')))['ref']; assert.ok(three); for (const s of [ann, mei]) { const e = await tried(s.call('start_use', { submission_id: id })); assert.notEqual(e['status'], 'in_use'); assert.ok(!/检查和批准/.test(e['message']), e['message']) }
  await alone(); const { old: a, p: q } = await against(), b = await takenIn(q), input = { issue_ids: [b.conflicts[0]!.issue_ids[0]], keep_ref: b.ref }, x = await ask(ann, 'resolve_conflict', input), said = { ...input, digest: x['digest'], person_said_yes: true }, done = await ann.call('resolve_conflict', said)
  const again = await ann.call('resolve_conflict', said); assert.deepEqual([again.kept, again.suspended, again.usable], [done.kept, done.suspended, true]); assert.equal((await stops(a)).length, 1)
  // The other answer was not given, and whoever could not have decided it learns nothing.
  assert.equal((await tried(ann.call('resolve_conflict', { ...input, keep_ref: a })))['code'], 'CONFLICT'); assert.equal((await mei.call('resolve_conflict', input)).usable, true)
  const r = fact('运费 8 元'), his = await rule(r, '运费 8 元', 'ann'), few = await rule(r, '运费 12 元', 'mei', { scope: 'restricted' }); await found(few, his); const issue = { issue_ids: [(await w.sql(`SELECT issue_id FROM issues WHERE target_id||'@'||target_rev=$1`, [his]))[0]!['issue_id']], keep_ref: his }
  await (await trusted('mei')).call('resolve_conflict', issue); const e = await tried(ann.call('resolve_conflict', issue)); assert.equal(e['code'], 'NOT_FOUND', JSON.stringify(e)); assert.ok(!JSON.stringify(e).includes(few))
})

test('the way back is named after start_use as well only where one sentence does it', async () => {
  const told = async (out: Obj): Promise<void> => { assert.equal(named(out), undefined, out['next']); assert.match(out['next'], /prepare_share/) }
  // A third one says the same as the new one and waits: the one that ended would stand against that.
  await alone(); const { old: a, p } = await against(); await takenIn(p); await told(await yes(ann, 'start_use', { submission_id: (await keep(lin, { ...p, title: `我的${made()}` }))['submission_id'] })); assert.equal((await row(a))['status'], 'suspended')
  // A later version of the one that was kept is agreed upon, so the page says more about going back.
  await alone(); const { old: c, p: q } = await against(), b = await takenIn(q); await put(w, `${b.ref.split('@')[0]}@2`, { kind: 'knowledge', title: q['title'], payload: from(q, inDays(9))['payload'], details: { ...q['details'], statement: '加急费 50 元' }, about: q['applicability'] })
  await told(await yes(ann, 'resolve_conflict', { issue_ids: [b.conflicts[0]!.issue_ids[0]], keep_ref: b.ref })); assert.equal((await ann.call('suspend_version', undo(b.ref, c)))['status'], 'confirmation_required')
})
test('the page that takes back a choice speaks of no work made with one that still waited', async () => {
  await alone(); const { old: a, p } = await against(), b = await takenIn(p); await yes(ann, 'resolve_conflict', { issue_ids: [b.conflicts[0]!.issue_ids[0]], keep_ref: b.ref, approval_first: true })
  await not(); const x = await ann.call('suspend_version', undo(b.ref, a)); assert.deepEqual([x['status'], x['preview']['恢复版本'], x['preview']['以前的工作']], ['confirmation_required', a, undefined])
})
test('a replaced rule is not given out again beside one that says otherwise, whatever keeps the later one from being used', async () => {
  for (const how of ['due', 'disputed']) {
    await alone(); const p = fact('加急费 50 元'), one = (await keep(mei, p))['ref'], id = one.split('@')[0]!; await keep(mei, plain(changed(p, one, '加急费 80 元'))); const mine = (await keep(ann, { ...p, title: `另一条${made()}`, details: { statement: '加急费 80 元', source_basis: 'own_word' } }))['ref']
    if (how === 'due') await w.sql(`UPDATE asset_versions SET revalidate_at=$2 WHERE asset_id=$1 AND revision=2`, [id, new Date(w.env.now().getTime() - 1000)]); else await takenIn({ ...p, title: `第三条${made()}` })
    assert.deepEqual([await given(p), await usable(kim, one), await open(one)], [how === 'due' ? [mine] : [], false, []], how)
  }
})
test('a doubt that is settled lets the contradiction go that stood only meanwhile', async () => {
  await alone(); const p = fact('加急费 50 元'), one = (await keep(ann, p))['ref'], two = (await keep(ann, plain(changed(p, one, '加急费 80 元'))))['ref'], u = await use(kim, two); await kim.call('give_feedback', { use_id: u['use_id'], outcome: 'wrong', note: '不对' })
  const b = await takenIn({ ...p, title: `另一份${made()}`, details: { statement: '加急费 80 元', source_basis: 'own_word' } }); assert.deepEqual(b.conflicts.map((c) => c.with), [one]); await drainOutbox(w.env); assert.equal((await open(one, b.ref)).length, 2)
  await ann.call('resume_held_version', { ref: two, reason: '核对过，是对的' }); await drainOutbox(w.env); assert.deepEqual([await open(one, b.ref), await contradictions(ann, b.ref), await given(p)], [[], [], [two]])
})
test('a rule that does not hold today takes nothing from the replaced one that colleagues fall back on', async () => {
  for (const when of ['not begun', 'over', 'today']) {
    await alone(); const p = fact('加急费 50 元'), one = (await keep(mei, p))['ref'], id = one.split('@')[0]!; await keep(mei, plain(changed(p, one, '加急费 80 元')))
    const other = { ...p, title: `另一条${made()}`, details: { statement: '加急费 80 元', source_basis: 'own_word', ...(when === 'over' ? { valid_until: new Date(w.env.now().getTime() + DAY * 60_000).toISOString() } : {}) } }, its = (await keep(ann, when === 'not begun' ? from(other, inDays(5)) : other))['ref']
    const days = when === 'over' ? 2 : 0; w.advance(days * DAY); await agreed()
    try {
      await w.sql(`UPDATE asset_versions SET revalidate_at=$2 WHERE asset_id=$1 AND revision=2`, [id, new Date(w.env.now().getTime() - 1000)])
      assert.deepEqual([await given(p), await usable(kim, one)], when === 'today' ? [[its], false] : [[one], true], when)
    } finally { w.advance(-days * DAY) }
  }
})
test('whether the one that was kept can be used is said of that one, not of a later one that was called off', async () => {
  await alone(); const p = fact('加急费 50 元'), one = (await keep(ann, p))['ref'], plan = (await keep(ann, from(plain(changed(p, one, '加急费 80 元')), inDays(5))))['ref']
  const b = await takenIn({ ...p, title: `另一份${made()}`, details: { statement: '加急费 80 元', source_basis: 'own_word' } }), c = b.conflicts.find((x) => x.with === one)!
  await ann.call('suspend_version', { ref: plan, reason: 'wrong_content', why: '先不涨了' }); const issue = { issue_ids: [c.issue_ids[0]], keep_ref: one }
  const x = await yes(ann, 'resolve_conflict', issue), again = await ann.call('resolve_conflict', issue); assert.deepEqual([x['usable'], again['usable'], await given(p)], [true, true, [one]])
})
