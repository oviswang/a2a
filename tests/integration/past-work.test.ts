/**
 * R5.2, G2-04: when a method is replaced or stopped because it was wrong, whoever used it sees which of their own recorded work may need another look, one by one, and says so one by one. Nobody else learns anything.
 * Made-up people and content; no model is called.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { rejects, world, type Session, type World } from '../harness.ts'
import { migrate } from '../../scripts/migrate.ts'
import { startTestService } from '#service/testing.ts'
import { ways } from '../ways.ts'
import { put, share, submit } from './assets-fixtures.ts'
import { main, walk } from './walk.kit.ts'

type Obj = Record<string, any>
const DAY = 24 * 60, NOTE = '竖屏的字幕已经逐条量过', WHY = '旧行宽在竖屏显示不全'
const about = (kind: string): Obj => ({ task_kinds: [kind], markets: ['*'], languages: ['*'] })
const method = (kind = 'cut_check', steps = '每行不超过28字'): Obj => ({ ...share('skill', { title: `${kind} 的做法`, export_allowed: false, origin: undefined, applicability: about(kind) }), payload: { ...share('skill')['payload'], steps } })
/** The next version. `stops`: what is said when the one before ends with it. */
const next = (p: Obj, ref: string, steps: string, stops: Obj | null = { why: WHY }): Obj => { const [asset_id, rev] = ref.split('@'); return { ...p, asset_id, base_revision: Number(rev), payload: { ...p['payload'], steps }, ...(stops ? { stops_base: stops } : {}) } }
async function studio() {
  const w = await world({ useFirst: true }); w.env.orgLearning = 'on'; await w.join('kim', 'studio'); const on = (n: string, c: 'codex' | 'claude_code' = 'claude_code', org = 'studio') => w.connect(n, c, { singleOrg: org, autoLookup: true })
  const lin = await on('lin'), zhou = await on('zhou', 'codex'), kim = await on('kim'), mei = await on('mei'), p = method(), one = (await submit(lin, p)).ref as string
  /** Lin replaces a version by the next one. */
  const replace = async (ref: string, steps: string, stops?: Obj | null): Promise<string> => { w.advance(1); const r = (await submit(lin, next(p, ref, steps, stops))).ref as string; w.advance(1); return r }
  return { w, on, lin, zhou, kim, mei, p, one, replace }
}
const PIECE = (n: number | string, revision = 1): Obj => ({ project: 'story-in-house', delivery_id: `d-${n}`, revision })
const uses = async (s: Session, ref: string, delivery?: Obj, task_alias = '第七集'): Promise<string> => (await s.call('report_use', { explicit: true, ref, purpose: 'internal_production', task_alias, ...(delivery ? { delivery } : {}) })).use_id
const mine = (s: Session, i: Obj = {}): Promise<Obj> => s.call('my_affected_uses', i)
const row = async (s: Session, ref: string): Promise<Obj | undefined> => (await mine(s))['uses'].find((u: Obj) => u['ref'] === `asset:${ref}`)
const own = async (s: Session, use_id: string): Promise<Obj> => (await mine(s, { use_id }))['uses'][0].own_uses[0]
const say = (s: Session, use_id: string, result: string, check: string | string[] | null, more: Obj = {}, opts = {}): Promise<Obj> => s.call('record_follow_up', { use_id, result, note: NOTE, ...(check ? { checks: [check].flat() } : {}), ...more }, opts)
const waits = async (s: Session): Promise<Obj[]> => { const out: Obj[] = []; let cursor: string | undefined; do { const r = await s.raw<Obj>('list_waiting', { limit: 50, ...(cursor ? { cursor } : {}) }); out.push(...r.data['items']); cursor = r.next_cursor } while (cursor); return out.filter((x) => ['stopped_use', 'recheck'].includes(x['kind'])) }
const look = async (s: Session): Promise<Obj[]> => (await s.call('list_waiting', { scheduled: true })).items.filter((x: Obj) => ['stopped_use', 'recheck'].includes(x['kind']))
const rows = (w: World) => w.sql('SELECT use_id, issue_id, stop_id IS NOT NULL AS stop, result, against FROM use_rechecks ORDER BY id')
async function refresh(p: Promise<unknown>) { const e = await rejects(p, 'PRECONDITION'); assert.equal(e.details?.['reason'], 'refresh'); assert.match(e.message, /my_affected_uses/); return e }

test('replaced because it was wrong: each recorded use is named with its delivery, one that has none is only counted, and one answer is about one use', async () => {
  const { w, lin, zhou, kim, one, replace } = await studio(), automatic = await uses(zhou, one), first = await uses(zhou, one, PIECE(1)), second = await uses(zhou, one, PIECE(2)); w.advance(1); await kim.call('get_version', { ref: one }); const two = await replace(one, '每行不超过20字')
  const r = await mine(zhou), [u] = r['uses']; assert.deepEqual([r['uses'].length, r['to_recheck'], r['has_more'], r['window_days'], r['complete']], [1, [], false, 180, true])
  assert.deepEqual([u.ref, u.instead.ref, u.why, u.past_work, u.own_total, u.not_located], [`asset:${one}`, two, WHY, 'look_again', 3, 1])
  assert.deepEqual(u.own_uses.map((x: Obj) => [x['use_id'], x['delivery'], x['looked_at'], /^check_[0-9a-f]{24}\.0v2$/.test(x['check'])]).sort(), [[automatic, null, null, true], [first, PIECE(1), null, true], [second, PIECE(2), null, true]].sort())
  assert.deepEqual([(await mine(kim))['uses'], await waits(kim), await waits(lin)], [[], [], []], 'who only read it is told nothing')
  const [item, ...more] = await waits(zhou); assert.deepEqual([more, item!['kind'], item!['ref'], item!['instead'].ref, item!['own_uses']], [[], 'stopped_use', `asset:${one}`, two, { total: 3, located: 2, to_look: 3 }]); assert.match(item!['why'], /3 件做完的工作用过它/)
  const done = await say(zhou, first, 'corrected', (await own(zhou, first))['check']); assert.deepEqual([done['answered'], done['answered_versions'], done['still_open']], [[], [`asset:${one}`], undefined])
  assert.deepEqual([(await own(zhou, first))['looked_at'].result, (await own(zhou, second))['looked_at']], ['corrected', null]); assert.equal((await waits(zhou))[0]!['own_uses'].to_look, 2)
  await say(zhou, second, 'no_impact', (await own(zhou, second))['check']); await say(zhou, automatic, 'no_impact', (await own(zhou, automatic))['check']); assert.deepEqual(await waits(zhou), [], 'all looked at: nothing waits any more'); assert.equal((await row(zhou, one))!['own_uses'].length, 3, 'and what was said can still be read')
  assert.deepEqual([(await mine(kim))['uses'], (await mine(lin))['uses']], [[], []]); assert.doesNotMatch(w.logs.join(), /逐条量过/)
})

test('a corrected problem and the stop of the version are two reasons: an answer to one never answers the other', async () => {
  const { w, mei, zhou, one, replace } = await studio(), use_id = await uses(zhou, one, PIECE(1)), { issue_id } = await zhou.call('give_feedback', { use_id, issue_type: 'too_wide', note: '第三行太宽' }); w.advance(1)
  await mei.call('close_issue', { issue_id, changed: '行宽已改', follow_up_by: 'mei', watch_until: new Date(+w.clock + 14 * 86_400_000).toISOString() }); await replace(one, '每行不超过20字')
  const both = await mine(zhou, { use_id }), stop = both['uses'][0].own_uses[0].check, fix = both['to_recheck'][0].corrections[0].check; assert.notEqual(stop, fix)
  await refresh(say(zhou, use_id, 'no_impact', null)); assert.deepEqual(await rows(w), [], 'without a choice it could be either')
  assert.deepEqual([await say(zhou, use_id, 'no_impact', stop)].map((r) => [r['answered'], r['answered_versions'], r['still_open']]), [[[], [`asset:${one}`], 1]])
  const now = await mine(zhou, { use_id }); assert.deepEqual([now['uses'][0].own_uses[0].looked_at.result, now['to_recheck'][0].corrections[0].looked_at], ['no_impact', null]); assert.deepEqual((await waits(zhou)).map((x) => x['kind']), ['recheck'])
  assert.deepEqual((await say(zhou, use_id, 'corrected', fix))['answered'], [issue_id]); assert.deepEqual(await waits(zhou), []); assert.deepEqual((await rows(w)).map((r) => [r['issue_id'], r['stop']]), [[null, true], [issue_id, false]])
  const other = await uses(zhou, (await mine(zhou))['uses'][0].instead.ref); await refresh(say(zhou, other, 'no_impact', stop).catch((e) => { assert.match(e.message, /没有为这次使用列出/); throw Object.assign(e, { details: { reason: 'refresh' }, message: 'my_affected_uses' }) }))
})

test('whoever replaces it says whether past work is concerned, reads it before the yes, and a change of wording asks nobody to look again', async () => {
  const { w, lin, zhou, mei, p, one, replace } = await studio(), before = await uses(zhou, one, PIECE(1)); w.advance(1)
  const wrong = await lin.call('prepare_share', next(p, one, '每行不超过20字')); assert.match(wrong.preview.past_work, /可以回头看看/)
  const words = await lin.call('prepare_share', next(p, one, '每行不超过28个字', { why: '只改了说法', past_work: 'not_affected' })); assert.match(words.preview.past_work, /不用回头看/); assert.notEqual(words.digest, wrong.digest)
  await lin.approve(words.intent_id); const two = (await lin.call('commit_share', { intent_id: words.intent_id })).ref as string; assert.ok(two); assert.deepEqual(await w.sql('SELECT past_work FROM version_stops'), [{ past_work: 'not_affected' }])
  const u = (await row(zhou, one))!; assert.deepEqual([u['past_work'], u['own_uses'].map((x: Obj) => [x['use_id'], x['check'], x['looked_at']])], ['not_affected', [[before, undefined, undefined]]])
  assert.deepEqual(await waits(zhou), [], 'the new one is found at once, and nothing is left to do')
  // A mere improvement stops nothing.
  await uses(zhou, two, PIECE(2)); const three = await replace(two, '每行不超过28个字，标点不算', null); assert.equal(await row(zhou, two), undefined); assert.ok(three)
  // Stopped without a successor: the kind of reason decides, and it can be said.
  for (const [reason, past_work, want] of [['wrong_content', undefined, 'look_again'], ['critical_failure', undefined, 'look_again'], ['critical_failure', 'not_affected', 'not_affected'], ['other', undefined, undefined], ['other', 'look_again', 'look_again'], ['leaked_content', 'look_again', undefined], ['rights_problem', undefined, undefined]] as const) {
    const ref = await put(w, `m-${reason.slice(0, 5).replace('_', '-')}-${past_work?.slice(0, 3) ?? 'no'}@1`), use_id = await uses(zhou, ref, PIECE('x')), ask = await mei.call('suspend_version', { ref, reason, ...(past_work ? { past_work } : {}) }), told = ask.preview['以前的工作']
    assert.equal(told === undefined ? undefined : /不用回头看/.test(told) ? 'not_affected' : 'look_again', want, reason); await mei.approve(ask.intent_id); await mei.call('suspend_version', {}, { intentId: ask.intent_id })
    const r = (await row(zhou, ref))!; assert.deepEqual([r['past_work'], !!r['own_uses'][0].check, r['own_uses'][0].use_id], [want, want === 'look_again', use_id], reason)
  }
})

test('taken back by its author as wrong, and silenced later because of a leak', async () => {
  const { w, lin, zhou, mei, one } = await studio(), use_id = await uses(zhou, one, PIECE(1)); w.advance(1); const [s] = await w.sql('SELECT submission_id FROM submissions'); await lin.call('withdraw_submission', { submission_id: s.submission_id, why: WHY })
  const check = (await own(zhou, use_id))['check']; assert.ok(check); const [item] = await waits(zhou); assert.match(item!['why'], /还没有可以代替它的.*1 件/); await mei.call('suspend_version', { ref: one, reason: 'leaked_content' })
  await rejects(say(zhou, use_id, 'no_impact', check), 'PRECONDITION'); const u = (await row(zhou, one))!; assert.deepEqual([u['why'], u['past_work'], u['own_uses'][0].check], [undefined, undefined, undefined]); assert.equal((await waits(zhou))[0]!['why'], '你用过的这个版本现在不能继续使用')
})

test('cannot tell: kept apart, on the named day told once for all of them, never daily; and once more when there is something to compare with', async () => {
  const { w, zhou, kim, mei, one, on } = await studio(), a = await uses(zhou, one, PIECE(1)), b = await uses(zhou, one, PIECE(2)); w.advance(1); await mei.confirmed('suspend_version', { ref: one, reason: 'wrong_content', why: WHY }); assert.equal((await look(zhou)).length, 1)
  for (const id of [a, b]) await say(zhou, id, 'cannot_tell', (await own(zhou, id))['check'], id === a ? { look_again: '2026-12-28' } : { look_again: '2026-12-28', note: '等客户发原始文件' })
  const { undecided } = await mine(zhou); assert.deepEqual([undecided.total, undecided.items.map((x: Obj) => [x['ref'], x['issue_id'], x['changed'], x['due']])], [2, Array(2).fill([`asset:${one}`, undefined, WHY, false])]); assert.deepEqual((await waits(zhou)).map((x) => [x['kind'], x['group'], /2026-12-28/.test(x['why'])]), [['stopped_use', 'waiting', true]])
  const told: string[] = [], other = await on('zhou', 'claude_code'); for (let d = 1; d < 12; d++) { w.advance(DAY); for (const s of [zhou, other]) for (const x of await look(s)) told.push(`${w.clock.toISOString().slice(0, 10)} ${x['why']}`) }
  assert.deepEqual(told, ['2026-12-28 你上次说还不能判断，现在到了你定的日子，可以再看一次'])
  // A version that can be used now, from somebody who may put it in force.
  await say(zhou, a, 'no_impact', (await own(zhou, a))['check']); const [asset] = one.split('@'), late = (await own(zhou, b))['check']; await put(w, `${asset}@2`); await refresh(say(zhou, b, 'cannot_tell', late)); assert.deepEqual((await look(zhou)).map((x) => [x['ref'], x['instead'].ref, /改正版/.test(x['why'])]), [[`asset:${one}`, `${asset}@2`, true]]); w.advance(DAY); assert.deepEqual(await look(zhou), [])
  // Older than half a year: still not known, and it can still be answered. Never again: only counted.
  w.advance(181 * DAY); const later = await on('zhou', 'codex'); assert.equal((await mine(later))['undecided'].total, 1); const [u] = (await mine(later))['undecided'].items; assert.equal((await own(later, b))['check'], u.check)
  await say(later, b, 'cannot_tell', u.check, { look_again: 'never' }); assert.deepEqual([(await mine(later))['undecided'], await waits(later), await look(later)], [{ total: 1, not_again: 1, items: [] }, [], []]); assert.deepEqual((await mine(kim))['undecided'], undefined)
})

test('two revisions in a row: what was said is kept, only the version that holds now is named, and whoever was told of the one in between hears once more', async () => {
  const { w, zhou, kim, one, replace } = await studio(), a = await uses(zhou, one, PIECE(1)), k = await uses(kim, one, PIECE('k')); w.advance(1); const two = await replace(one, '每行不超过20字'); assert.deepEqual([(await look(zhou)).length, (await look(kim)).length], [1, 1])
  await say(zhou, a, 'corrected', (await own(zhou, a))['check']); const again = await uses(zhou, two, PIECE(1, 2)), stale = (await own(kim, k))['check']; w.advance(1); const three = await replace(two, '每行不超过18字', { why: '20字在小屏仍然不全' })
  assert.deepEqual((await look(zhou)).map((x) => [x['ref'], x['instead'].ref]), [[`asset:${two}`, three]], 'one for the version they used since, none for the first'); assert.deepEqual((await look(kim)).map((x) => [x['ref'], x['instead'].ref, x['wrong']]), [[`asset:${one}`, three, '20字在小屏仍然不全']], 'what they were told to use was wrong as well'); w.advance(DAY); assert.deepEqual(await look(kim), []); assert.deepEqual((await waits(kim)).map((x) => x['instead'].ref), [three])
  const list = (await mine(zhou))['uses']; assert.deepEqual(list.map((u: Obj) => [u['ref'], u['instead'].ref, u['own_uses'].map((x: Obj) => x['looked_at']?.result ?? null)]), [[`asset:${two}`, three, [null]], [`asset:${one}`, three, ['corrected']]]); assert.doesNotMatch(JSON.stringify(list), new RegExp(`"instead":{"ref":"${two}"`))
  await refresh(say(kim, k, 'corrected', stale)); await say(kim, k, 'corrected', (await own(kim, k))['check']); await say(zhou, again, 'cannot_tell', (await own(zhou, again))['check']); assert.deepEqual((await rows(w)).map((r) => [r['use_id'], r['against']]), [[a, 2], [k, 3], [again, 3]])
})

test('looked at against a version that was wrong itself: the work is open again, told once, unless the use of that version is told anyway', async () => {
  const { w, zhou, one, replace } = await studio(), a = await uses(zhou, one, PIECE(1)); w.advance(1); const two = await replace(one, '每行不超过20字'); await look(zhou); await say(zhou, a, 'corrected', (await own(zhou, a))['check']); w.advance(DAY); assert.deepEqual([await look(zhou), await waits(zhou)], [[], []])
  const three = await replace(two, '每行不超过18字'); assert.deepEqual([(await own(zhou, a))['looked_at'].result, (await own(zhou, a))['looked_at'].outdated], ['corrected', true]); assert.deepEqual((await look(zhou)).map((x) => [x['ref'], x['instead'].ref]), [[`asset:${one}`, three]]); w.advance(DAY); assert.deepEqual(await look(zhou), [])
  await say(zhou, a, 'no_impact', (await own(zhou, a))['check']); assert.deepEqual([(await own(zhou, a))['looked_at'].outdated, await waits(zhou)], [undefined, []])
})

test('while two versions contradict each other no successor is named; one that is brought back asks nothing any more', async () => {
  const { w, lin, zhou, one, replace } = await studio(), a = await uses(zhou, one, PIECE(1)); w.advance(1); const two = await replace(one, '每行不超过20字'), check = (await own(zhou, a))['check'], [asset] = one.split('@')
  await w.sql(`INSERT INTO issues(org_id,issue_id,target_type,target_id,target_rev,env_id,issue_type,trait,severity,status,occurrences,created_at,updated_at) VALUES ('studio','clash','asset',$1,2,'*','conflict','x','critical','open',1,$2,$2)`, [asset, w.clock]); await w.sql(`UPDATE issues SET confirmed_at=$1`, [w.clock])
  assert.deepEqual([(await row(zhou, one))!['instead'], (await waits(zhou))[0]!['instead']], [undefined, undefined]); await refresh(say(zhou, a, 'no_impact', check)); await w.sql('DELETE FROM issues')
  await lin.call('suspend_version', { ref: two, reason: 'wrong_content', why: '还是旧的对', go_back_to: one })
  // They had been told to use the other one and had said nothing of it yet, so they hear once that this one holds again. That asks nothing of them.
  const [told, ...more] = await waits(zhou); assert.deepEqual([await row(zhou, one), more, told!['url'], await waits(zhou)], [undefined, [], '', []]); assert.match(told!['why'], /又有效了/); await rejects(say(zhou, a, 'no_impact', check), 'PRECONDITION')
  // Stopped once more: another stop, so what was said or shown of the first says nothing about it.
  w.advance(1); await lin.call('suspend_version', { ref: one, reason: 'wrong_content', why: '又不对了' }); await refresh(say(zhou, a, 'no_impact', check)); assert.equal((await own(zhou, a))['looked_at'], null)
})

test('a choice is good for one person, one use, one organization and one membership; sent again it is written once', async () => {
  const { w, on, lin, zhou, kim, one, replace } = await studio(), a = await uses(zhou, one, PIECE(1)), other = await uses(zhou, one, PIECE(2)), k = await uses(kim, one); w.advance(1); await replace(one, '每行不超过20字'); const { check } = await own(zhou, a), key = { idempotencyKey: 'key_past_work_0123456789' }
  await rejects(say(kim, a, 'no_impact', check!), 'NOT_FOUND'); await refresh(say(kim, k, 'no_impact', check!)); await refresh(say(zhou, other, 'no_impact', check!)); await rejects(mine(kim, { use_id: a }), 'NOT_FOUND'); await rejects(mine(lin, { use_id: 'use_nothing' }), 'NOT_FOUND'); await rejects(mine(await on('lin', 'codex', 'guild'), { use_id: a }), 'NOT_FOUND')
  const first = await say(zhou, a, 'no_impact', check!, {}, key); assert.deepEqual(await say(zhou, a, 'no_impact', check!, {}, key), first); await say(await on('zhou'), a, 'no_impact', check!); assert.equal((await rows(w)).length, 1); await refresh(say(zhou, a, 'corrected', check!)); await refresh(say(zhou, other, 'no_impact', null))
  const now = (await own(zhou, other))['check']; await w.sql(`UPDATE orgs SET writes_paused=true WHERE id='studio'`); await assert.rejects(say(zhou, other, 'no_impact', now)); assert.ok((await row(zhou, one))!['own_uses'].length); await w.sql(`UPDATE orgs SET writes_paused=false WHERE id='studio'`)
  const both = await Promise.allSettled([say(zhou, other, 'no_impact', now), say(await on('zhou'), other, 'corrected', now)]); assert.deepEqual(both.map((r) => r.status).sort(), ['fulfilled', 'rejected']); assert.equal((await rows(w)).length, 2)
  await kim.confirmed('leave_org', { org_id: 'studio' }); await w.sql(`UPDATE memberships SET status='active', ended_at=NULL, epoch=epoch+1 WHERE org_id='studio' AND user_id='user_kim'`); const back = await on('kim'), mark = (await own(back, k))['check']; await say(back, k, 'cannot_tell', mark, { look_again: '2027-01-05' }); await back.confirmed('leave_org', { org_id: 'studio' })
  assert.deepEqual(await w.sql(`SELECT note, look_again FROM use_rechecks WHERE use_id=$1`, [k]), [{ note: null, look_again: null }], 'goes with them')
})

/** So many uses of one version by one person, one minute apart, straight into the table. */
const many = (w: World, ref: string, n: number, tag = 'u', user = 'zhou') => w.sql(`INSERT INTO uses(org_id,use_id,ref_type,ref_id,ref_rev,user_id,connection_id,client_kind,task_alias,purpose,project,delivery_id,delivery_revision,created_at) SELECT 'studio','${tag}-'||g,'asset',$1,$2,$3,'c','other','t','internal_production','p','d-'||g,1,$4::timestamptz-(g/2)*interval '1 minute' FROM generate_series(1,$5::int) g`, [...ref.split('@'), `user_${user}`, w.clock, n])
const correct = (w: World, ref: string, id: string) => w.sql(`INSERT INTO issues(org_id,issue_id,target_type,target_id,target_rev,env_id,issue_type,trait,severity,status,occurrences,created_at,updated_at,resolution,closed_at) VALUES ('studio',$1,'asset',$2,$3,'*',$1,'','normal','closed',1,$4,$4,'改过了',$4)`, [id, ...ref.split('@'), w.clock])
/** Turns every page. `between` runs after each. */
async function pages(s: Session, between: (page: Obj, n: number) => Promise<unknown> = async () => {}): Promise<{ stopped: string[]; corrected: string[]; pages: Obj[] }> {
  const all: Obj[] = []; let cursor: string | undefined
  do { const r = await s.raw<Obj>('my_affected_uses', cursor ? { cursor } : {}); assert.equal(r.data['has_more'], !!r.next_cursor); all.push(r.data); cursor = r.next_cursor; await between(r.data, all.length) } while (cursor && all.length < 40)
  return { stopped: all.flatMap((p) => p['uses'].flatMap((u: Obj) => u['own_uses'].map((x: Obj) => x['use_id']))), corrected: all.flatMap((p) => p['to_recheck'].map((x: Obj) => x['use_id'])), pages: all }
}
const whole = (tag: string, n: number): string[] => Array.from({ length: n }, (_, i) => `${tag}-${i + 1}`).sort()

test('49, 50, 51, 52 and 501 uses: every one of both kinds is there once, nothing has to be answered first, and it says when it is all', async () => {
  for (const n of [49, 50, 51, 52, 501]) {
    const { w, zhou, mei, one } = await studio(); await put(w, 'cut@1'); await many(w, one, n, 's'); await many(w, 'cut@1', n, 'c'); w.advance(1); await correct(w, 'cut@1', 'i-1'); await mei.confirmed('suspend_version', { ref: one, reason: 'wrong_content', why: WHY })
    const r = await pages(zhou); assert.deepEqual([r.stopped.length, r.corrected.length], [n, n]); assert.deepEqual([r.stopped.sort(), r.corrected.sort()], [whole('s', n), whole('c', n)]); assert.equal(r.pages.length, Math.ceil(n / 50)); assert.deepEqual(r.pages.map((p) => p['complete']), r.pages.map((_, i) => i === r.pages.length - 1))
    assert.deepEqual([r.pages[0]!['uses'][0].own_total, r.pages[0]!['uses'][0].not_located], [n, 0]); if (n > 50) assert.ok(r.pages[1]!['uses'][0].ref === `asset:${one}` && r.pages[1]!['undecided'] === undefined)
    if (n === 52) { const [last] = (await mine(zhou, { use_id: 'c-52' }))['to_recheck']; assert.equal(last.delivery.delivery_id, 'd-52'); assert.equal((await own(zhou, 's-52'))['delivery'].delivery_id, 'd-52') }
  }
})

test('while pages are turned, answers, another correction and a new use make nothing disappear and nothing come twice', async () => {
  const { w, zhou, mei, one, on } = await studio(), other = await on('zhou'); await put(w, 'cut@1'); await many(w, one, 120, 's'); await many(w, 'cut@1', 120, 'c'); w.advance(1); await correct(w, 'cut@1', 'i-1'); await mei.confirmed('suspend_version', { ref: one, reason: 'wrong_content', why: WHY })
  // Some were answered before the first page: they come last, and stay there.
  for (const id of ['s-3', 's-119']) await say(zhou, id, 'no_impact', (await own(zhou, id))['check'])
  const r = await pages(zhou, async (p, n) => {
    w.advance(30); if (n > 2) return
    for (const u of [p['uses'][0].own_uses[1], p['uses'][0].own_uses[49]]) await say(other, u.use_id, 'no_impact', u.check); await say(zhou, 's-100', n === 1 ? 'corrected' : 'no_impact', (await own(zhou, 's-100'))['check'])
    for (const u of [p['to_recheck'][0], p['to_recheck'][40]]) await say(other, u.use_id, 'cannot_tell', u.corrections[0].check); await correct(w, 'cut@1', `i-${n + 1}`); await uses(zhou, (await put(w, `new-${n}@1`)))
  })
  assert.deepEqual([r.stopped.length, new Set(r.stopped).size, r.corrected.length, new Set(r.corrected).size], [120, 120, 120, 120]); assert.deepEqual(r.stopped.slice(-2), ['s-3', 's-119'])
})

test('a right taken away while pages are turned: what is lost is not shown any more, the rest comes whole; and a cursor is good for nobody else', async () => {
  const { w, zhou, kim, mei, one, on } = await studio(); await put(w, 'cut@1'); await put(w, 'cap@1'); await many(w, one, 60, 's'); await many(w, 'cut@1', 60, 'c'); await many(w, 'cap@1', 60, 'k'); w.advance(1); await correct(w, 'cut@1', 'i-1'); await correct(w, 'cap@1', 'i-2'); await mei.confirmed('suspend_version', { ref: one, reason: 'wrong_content', why: WHY })
  const first = await zhou.raw<Obj>('my_affected_uses'), cursor = first.next_cursor!; await rejects(mine(kim, { cursor }), 'INVALID'); await rejects(mine(await on('lin', 'codex', 'guild'), { cursor }), 'INVALID'); await rejects(mine(zhou, { cursor: 'x' }), 'INVALID'); await rejects(mine(zhou, { cursor, use_id: 's-1' }), 'INVALID')
  const r = await pages(zhou, async (_, n) => { if (n === 1) { await w.sql(`ALTER TABLE asset_versions DISABLE TRIGGER freeze_body`); await w.sql(`UPDATE asset_versions SET scope='restricted' WHERE asset_id='cap'`); await w.sql(`ALTER TABLE asset_versions ENABLE TRIGGER freeze_body`); await w.sql(`UPDATE orgs SET rights_epoch=rights_epoch+1`) } })
  assert.deepEqual([r.stopped.sort(), r.corrected.filter((x) => x.startsWith('c')).sort()], [whole('s', 60), whole('c', 60)]); assert.ok(r.pages.slice(1).every((p) => !JSON.stringify(p).includes('asset:cap@1')))
  assert.ok((await mine(await on('zhou'), { cursor }))['uses'].length, 'another agent of the same person may go on'); w.advance(2 * DAY); await rejects(mine(await on('zhou'), { cursor }), 'INVALID')
})

test('179, 180 and 181 days: the window is said, and one just outside it is not called unaffected', async () => {
  const { w, zhou, mei, one, on } = await studio(), at = (id: string, days: number) => w.sql('UPDATE uses SET created_at=$2 WHERE use_id=$1', [id, new Date(+w.clock - days * 86_400_000)]), ids = [await uses(zhou, one, PIECE(1)), await uses(zhou, one, PIECE(2)), await uses(zhou, one, PIECE(3))]
  for (const [i, days] of [179, 180, 181].entries()) await at(ids[i]!, days); await mei.confirmed('suspend_version', { ref: one, reason: 'wrong_content' }); const s = await on('zhou'), r = await mine(s)
  assert.deepEqual([r['uses'][0].own_uses.map((x: Obj) => x['use_id']), r['uses'][0].own_total, r['window_days']], [[ids[0]], 1, 180]); const old = await mine(s, { use_id: ids[2] }); assert.deepEqual([old['uses'], old['complete']], [[], true]); assert.match(old['note'], /不能说明没有受影响/)
})

test('two pieces of work under one short name stay two, and a possible repeat is only a hint', async () => {
  const { w, on, zhou, one, replace } = await studio(), b = await on('zhou'), a = await uses(zhou, one, PIECE(1)), c = await uses(b, one, PIECE(2)), x = await uses(zhou, one), y = await uses(b, one); w.advance(1); await replace(one, '每行不超过20字')
  const u = (await row(zhou, one))!; assert.deepEqual(new Set(u['own_uses'].map((z: Obj) => z['use_id'])), new Set([a, c, x, y])); const hint = u['own_uses'].filter((z: Obj) => z['possible_repeat_of']); assert.ok(hint.length >= 1); await say(zhou, x, 'no_impact', (await own(zhou, x))['check']); assert.equal((await waits(zhou))[0]!['own_uses'].to_look, 3)
})

test('switched off, everything is as it was before', async () => {
  const { w, zhou, one, replace } = await studio(), a = await uses(zhou, one, PIECE(1)); w.advance(1); await replace(one, '每行不超过20字'); w.env.orgLearning = 'off'
  const r = await mine(zhou); assert.deepEqual(Object.keys(r), ['uses']); assert.deepEqual(Object.keys(r['uses'][0]).sort(), ['env_id', 'instead', 'last_used_at', 'message', 'ref', 'state', 'title', 'why']); assert.equal((await waits(zhou))[0]!['why'], '你用过的这个方法已经停用，现在请用新的'); assert.ok(a)
})

test('once everything was looked at, opening the organization does not mention it any more', async () => {
  const { w, zhou, one, replace } = await studio(), a = await uses(zhou, one, PIECE(1)); w.advance(1); await replace(one, '每行不超过20字'); const news = async () => { w.advance(DAY); return (await zhou.call('suggest_assets', { task_kind: 'nothing_here', explicit: true })).attention?.stopped_uses }
  assert.equal(await news(), 1); await say(zhou, a, 'no_impact', (await own(zhou, a))['check']); assert.equal(await news(), undefined)
})

test('on the page the person reads whether earlier work is concerned, with a replacement and with a mere stop', async () => {
  const { w, lin, mei, p, one } = await studio(), s = await startTestService(w)
  try {
    const { page } = walk(s, 'studio'), swap = async (stops: Obj) => main(await page('lin', `/confirm/${(await lin.call('prepare_share', next(p, one, '每行不超过20字', stops))).intent_id}`)), open = (html: string) => html.replace(/<details>[\s\S]*?<\/details>/g, '')
    assert.match(open(await swap({ why: WHY })), /以前的工作[\s\S]*可以回头看看/); assert.match(open(await swap({ why: WHY, past_work: 'not_affected' })), /以前的工作不用回头看/)
    const stop = async (i: Obj) => open(main(await page('mei', `/confirm/${(await mei.call('suspend_version', { ref: one, ...i })).intent_id}`))); assert.match(await stop({ reason: 'wrong_content' }), /可以回头看看/); assert.match(await stop({ reason: 'critical_failure', past_work: 'not_affected' }), /以前的工作不用回头看/); assert.doesNotMatch(await stop({ reason: 'leaked_content' }), /以前的工作/)
  } finally { await s.close() }
})

test('059 can be taken back while nobody answered; the service before writes on this schema; afterwards it is refused', async () => {
  const { w, zhou, one, replace } = await studio(), a = await uses(zhou, one, PIECE(1)); w.advance(1); await replace(one, '每行不超过20字'); const steps = (await migrate(w.url, 'status')).filter((l) => l.split(' ')[1]! >= '059').length
  await migrate(w.url, 'down', steps); await migrate(w.url, 'up'); await correct(w, one, 'i-1'); await w.sql(`INSERT INTO use_rechecks(org_id,use_id,issue_id,closed_at,result,note,at) VALUES ('studio',$1,'i-1',$2,'no_impact','旧版写的',$2)`, [a, w.clock]); await w.sql(`INSERT INTO version_stops(org_id,asset_id,revision,actor,reason,why,swapped,at) SELECT org_id,asset_id,revision,actor,reason,why,swapped,at FROM version_stops`)
  await assert.rejects(w.sql(`INSERT INTO use_rechecks(org_id,use_id,closed_at,result,at) VALUES ('studio',$1,$2,'no_impact',$2)`, [a, w.clock]), /use_rechecks_about/); await say(zhou, a, 'corrected', (await own(zhou, a))['check']); await assert.rejects(migrate(w.url, 'down', steps), /looked at again here/)
})

test('the last case of the task over the wire: A and B used the rule, C only read it, D used it without saying so', async () => {
  const w = await world({ useFirst: true }); w.env.orgLearning = 'on'; await w.sql('UPDATE orgs SET auto_suggest=true'); for (const n of ['keeper', 'jia', 'yi', 'bing', 'ding']) await w.join(n, 'studio'); const s = await startTestService(w)
  try {
    const client = async (user: string, clientName: string) => { const { accessToken } = await s.authorize({ user, clientName, singleOrg: 'studio', autoLookup: true } as Parameters<typeof s.authorize>[0]), { plain } = ways(s); return async (op: string, input: Obj = {}, intent?: string): Promise<Obj> => { const r = await plain(accessToken, op, input, intent ? { intent } : {}); assert.equal(r.error, null, `${user} ${op}: ${JSON.stringify(r.body)}`); return r.body['data'] ?? r.body } }
    const keeper = await client('keeper', 'Claude Code'), jia = await client('jia', 'Codex'), yi = await client('yi', 'Claude Code'), bing = await client('bing', 'Codex'), ding = await client('ding', 'Claude Code'), p = method('line_width_check')
    const keeps = async (input: Obj): Promise<Obj> => { const x = await keeper('prepare_share', input); await w.approve('user_keeper', x['intent_id']); return keeper('commit_share', { intent_id: x['intent_id'] }) }, stoppedFor = async (c: typeof jia) => ((await c('list_waiting', { scheduled: true }))['items'] as Obj[]).filter((x) => x['kind'] === 'stopped_use')
    const works = async (c: typeof jia, delivery: Obj) => { const [card] = (await c('suggest_assets', { task_kind: 'line_width_check' }))['cards']; await c('get_version', { ref: card.ref }); return { ref: card.ref as string, use_id: (await c('report_use', { ref: card.ref, purpose: 'internal_production', task_alias: 'line_width_check', explicit: true, delivery }))['use_id'] as string } }
    const one = (await keeps(p))['ref'] as string, a = await works(jia, PIECE('jia')), b = await works(yi, PIECE('yi')); await bing('get_version', { ref: one }); await ding('get_version', { ref: one })
    w.advance(5); const swapped = await keeps(next(p, one, '每行不超过20字')), two = swapped['ref'] as string; assert.equal(swapped['stopped'], one); w.advance(5)
    const told = async () => Object.fromEntries(await Promise.all(Object.entries({ jia, yi, bing, ding }).map(async ([n, c]) => [n, (await stoppedFor(c)).length]))); assert.deepEqual(await told(), { jia: 1, yi: 1, bing: 0, ding: 0 }); w.advance(20); assert.deepEqual(await told(), { jia: 0, yi: 0, bing: 0, ding: 0 }, 'once')
    const answer = async (c: typeof jia, use_id: string, result: string, note: string) => { const [u] = (await c('my_affected_uses', { use_id }))['uses']; assert.ok(u.own_uses[0].delivery); return c('record_follow_up', { use_id, result, note, checks: [u.own_uses[0].check] }) }
    await answer(jia, a.use_id, 'corrected', '已按新行宽改好并重新交付'); await answer(yi, b.use_id, 'cannot_tell', '缺少原始字幕，等客户发来')
    // What an audit reads, worked out here on made-up data from what each person sees of their own. The service itself shows it to nobody.
    const audit = async (ref: string, who = [jia, yi, bing, ding]) => { const r = await Promise.all(who.map(async (c) => (await c('my_affected_uses'))['uses'].filter((u: Obj) => u['ref'] === `asset:${ref}`).flatMap((u: Obj) => u['own_uses']))), all = r.flat(); return { candidates: all.length, done: all.filter((u: Obj) => ['corrected', 'no_impact'].includes(u['looked_at']?.result)).length, pending: all.filter((u: Obj) => u['looked_at']?.result === 'cannot_tell').length, open: all.filter((u: Obj) => !u['looked_at']).length, located: all.filter((u: Obj) => u['delivery']).length } }
    const first = await audit(one); console.log('FINDING ' + JSON.stringify({ id: 'SMOKE', o: { ...first, unreported: 'ding: unknown' } })); assert.deepEqual(first, { candidates: 2, done: 1, pending: 1, open: 0, located: 2 }); assert.match((await ding('my_affected_uses'))['note'], /never recorded/)
    // Somebody new has the new version at once, and never hears of the old one.
    await w.join('xin', 'studio'); const xin = await client('xin', 'Codex'), c = await works(xin, PIECE('xin')); assert.equal(c.ref, two)
    const redone = await works(jia, PIECE('jia', 2)); w.advance(5); const three = (await keeps(next(p, two, '每行不超过18字', { why: '小屏仍然显示不全' })))['ref'] as string; w.advance(5)
    assert.deepEqual((await stoppedFor(jia)).map((x) => [x['ref'], x['instead'].ref]), [[`asset:${two}`, three]]); assert.deepEqual((await stoppedFor(xin)).map((x) => x['ref']), [`asset:${two}`]); assert.deepEqual([(await stoppedFor(yi)).length, (await stoppedFor(bing)).length, (await stoppedFor(ding)).length], [0, 0, 0])
    const [olds] = [(await yi('my_affected_uses'))['uses']]; assert.deepEqual(olds.map((u: Obj) => [u['ref'], u['instead'].ref]), [[`asset:${one}`, three]]); assert.equal(redone.ref, two); assert.deepEqual(await audit(two, [jia, yi, bing, ding, xin]), { candidates: 2, done: 0, pending: 0, open: 2, located: 2 })
  } finally { await s.close() }
})

/** The day so many days after now, as the service counts days. */
const dayOf = (w: World, days: number): string => new Date(+w.clock + days * 86_400_000 + 8 * 3_600_000).toISOString().slice(0, 10)
const WORDING: Obj = { why: '只改了说法', past_work: 'not_affected' }

test('only the wording changed, and then the rule itself was wrong: whoever used the version before the change of wording hears of it once, and can answer', async () => {
  const { w, zhou, kim, mei, lin, one, replace } = await studio(), a = await uses(zhou, one, PIECE(1)), k = await uses(kim, one, PIECE('k')); w.advance(1); const two = await replace(one, '每行不超过28个字', WORDING)
  assert.deepEqual([await look(zhou), await look(kim)], [[], []], 'nothing of a change of wording'); assert.equal((await own(zhou, a))['check'], undefined)
  const both = await uses(kim, two, PIECE('k2')); w.advance(1); const three = await replace(two, '每行不超过20字')
  assert.deepEqual((await look(zhou)).map((x) => [x['ref'], x['instead'].ref, x['wrong'], x['own_uses'], /1 件做完的工作用过它/.test(x['why'])]), [[`asset:${one}`, three, WHY, { total: 1, located: 1, to_look: 1 }, true]]); w.advance(DAY); assert.deepEqual(await look(zhou), [], 'once')
  // Who used both versions of the same content is told in one line, not in two.
  assert.deepEqual((await waits(kim)).map((x) => [x['ref'], x['own_uses']]), [[`asset:${two}`, { total: 2, located: 2, to_look: 2 }]]); assert.equal((await look(kim)).length, 1)
  const u = (await row(zhou, one))!; assert.deepEqual([u['why'], u['past_work'], u['own_uses'][0].looked_at], [WHY, 'look_again', null]); const done = await say(zhou, a, 'corrected', u['own_uses'][0].check); assert.deepEqual([done['answered_versions'], await waits(zhou)], [[`asset:${one}`], []])
  for (const id of [k, both]) await say(kim, id, 'no_impact', (await own(kim, id))['check']); assert.deepEqual(await waits(kim), [])
  // The same one step later: compared with a version whose wording changed, and what took over was wrong.
  const four = await replace(three, '每行不超过20个字', WORDING); w.advance(DAY); assert.deepEqual([await look(zhou), (await own(zhou, a))['looked_at'].outdated], [[], undefined]); const five = await replace(four, '每行不超过18字')
  assert.deepEqual([(await own(zhou, a))['looked_at'].result, (await own(zhou, a))['looked_at'].outdated], ['corrected', true]); assert.deepEqual((await look(zhou)).map((x) => [x['ref'], x['instead'].ref, x['own_uses'].to_look]), [[`asset:${one}`, five, 1]]); w.advance(DAY); assert.deepEqual(await look(zhou), [])
  await say(zhou, a, 'corrected', (await own(zhou, a))['check']); assert.deepEqual(await waits(zhou), [])
  // After a leak nothing is told, also not of the versions before it with the same content.
  await mei.call('suspend_version', { ref: two, reason: 'leaked_content' }); const last = (await row(zhou, one))!; assert.deepEqual([last['past_work'], last['own_uses'][0].check, await waits(lin)], ['not_affected', undefined, []]); assert.doesNotMatch(JSON.stringify(last), new RegExp(WHY))
})

test('a stop that says nothing of a replacement starts no chain: a later version is another content', async () => {
  const { w, zhou, mei, one } = await studio(), a = await uses(zhou, one, PIECE(1)), [asset] = one.split('@'); w.advance(1); await mei.confirmed('suspend_version', { ref: one, reason: 'critical_failure', past_work: 'not_affected' }); w.advance(1); await put(w, `${asset}@2`); await mei.confirmed('suspend_version', { ref: `${asset}@2`, reason: 'wrong_content' })
  assert.equal((await own(zhou, a))['check'], undefined)
})

test('work compared with a version that was wrong itself is open again, also when that version was used for something else; one line counts both', async () => {
  const { w, zhou, one, replace } = await studio(), a = await uses(zhou, one, PIECE(1)), c = await uses(zhou, one, PIECE(3)); w.advance(1); const two = await replace(one, '每行不超过20字'); await look(zhou); for (const id of [a, c]) await say(zhou, id, 'corrected', (await own(zhou, id))['check'])
  // Piece 3 was made again with the new version, so the end of that one asks about it. Piece 1 was not.
  const other = await uses(zhou, two, PIECE(9)), again = await uses(zhou, two, PIECE(3, 2)); w.advance(1); const three = await replace(two, '每行不超过18字')
  assert.deepEqual([(await own(zhou, a))['looked_at'].outdated, (await own(zhou, c))['looked_at'].outdated], [true, undefined]); assert.deepEqual((await look(zhou)).map((x) => [x['ref'], x['instead'].ref, x['own_uses']]), [[`asset:${two}`, three, { total: 3, located: 3, to_look: 3 }]]); w.advance(DAY); assert.deepEqual(await look(zhou), [])
  for (const id of [other, again]) await say(zhou, id, 'no_impact', (await own(zhou, id))['check']); assert.deepEqual((await waits(zhou)).map((x) => x['own_uses'].to_look), [1]); await say(zhou, a, 'corrected', (await own(zhou, a))['check']); assert.deepEqual(await waits(zhou), [])
})

test('the day a person named is told, also when nothing was looked at since they heard of the new version, and for each use that has a day of its own', async () => {
  const { w, zhou, mei, one } = await studio(), a = await uses(zhou, one, PIECE(1)), b = await uses(zhou, one, PIECE(2)); w.advance(1); await mei.confirmed('suspend_version', { ref: one, reason: 'wrong_content', why: WHY }); await look(zhou)
  for (const id of [a, b]) await say(zhou, id, 'cannot_tell', (await own(zhou, id))['check']); w.advance(DAY); const [asset] = one.split('@'); await put(w, `${asset}@2`); assert.match((await look(zhou))[0]!['why'], /有了可以用的改正版/)
  // On Friday they name Monday, the next look, and Wednesday for the other one.
  await say(zhou, a, 'cannot_tell', (await own(zhou, a))['check'], { look_again: dayOf(w, 3) }); await say(zhou, b, 'cannot_tell', (await own(zhou, b))['check'], { look_again: dayOf(w, 5) })
  const told: string[] = []; for (let d = 1; d < 8; d++) { w.advance(DAY); if (d > 2) for (const x of await look(zhou)) told.push(`${d} ${x['why']}`) }
  assert.deepEqual(told, [3, 5].map((d) => `${d} 你上次说还不能判断，现在到了你定的日子，可以再看一次`))
})

test('one version is one line in what waits, also when some of the work was never looked at and the day has come for the rest', async () => {
  const { w, zhou, mei, one } = await studio(), a = await uses(zhou, one, PIECE(1)); await uses(zhou, one); w.advance(1); await mei.confirmed('suspend_version', { ref: one, reason: 'wrong_content', why: WHY }); await look(zhou); await say(zhou, a, 'cannot_tell', (await own(zhou, a))['check'], { look_again: dayOf(w, 1) }); w.advance(DAY)
  const [item, ...more] = await waits(zhou); assert.deepEqual([more, item!['own_uses']], [[], { total: 2, located: 1, to_look: 2 }]); assert.match(item!['why'], /1 件做完的工作用过它.*另外有 1 件.*到了你定的日子/); const all = await zhou.call('list_waiting', {}); assert.deepEqual([all.total, all.items.length], [1, 1])
  const news = await look(zhou); assert.deepEqual(news.map((x) => x['why']), ['你上次说还不能判断，现在到了你定的日子，可以再看一次'], 'the rest was told before'); w.advance(DAY); assert.deepEqual(await look(zhou), [])
})

test('what was said about finished work can be corrected by a maintainer, on the page and with all else as it was; the people concerned hear of it once', async () => {
  const { w, lin, zhou, kim, mei, one, replace } = await studio(), a = await uses(zhou, one, PIECE(1)); w.advance(1); const two = await replace(one, '每行不超过20字', WORDING); await look(zhou); const before = await w.sql('SELECT actor, reason, why, swapped, at FROM version_stops')
  const wrong: Obj = { ref: one, reason: 'wrong_content', past_work: 'look_again', why: '其实旧的错了' }; await rejects(kim.call('suspend_version', wrong), 'NOT_FOUND')
  const ask = await mei.call('suspend_version', wrong); assert.equal(ask.status, 'confirmation_required'); assert.match(ask.preview['以前的工作'], /可以回头看看/); assert.match(ask.preview['原来'], /不用回头看/); assert.equal((await own(zhou, a))['check'], undefined, 'nothing before the yes')
  const s = await startTestService(w); try { const html = main(await walk(s, 'studio').page('mei', `/confirm/${ask.intent_id}`)); assert.match(html, /已经停用[\s\S]*原来[\s\S]*不用回头看[\s\S]*可以回头看看/); assert.doesNotMatch(html, /停用这个版本吗/) } finally { await s.close() }
  await mei.approve(ask.intent_id); const done = await mei.call('suspend_version', {}, { intentId: ask.intent_id }); assert.match(done.past_work, /可以回头看看/)
  const u = (await row(zhou, one))!; assert.deepEqual([u['past_work'], u['why'], u['instead'].ref, !!u['own_uses'][0].check], ['look_again', '其实旧的错了', two, true]); assert.deepEqual((await look(zhou)).map((x) => [x['ref'], x['wrong'], x['own_uses'].to_look]), [[`asset:${one}`, '其实旧的错了', 1]]); w.advance(DAY); assert.deepEqual(await look(zhou), [])
  const after = await w.sql('SELECT actor, reason, why, swapped, at FROM version_stops ORDER BY id'); assert.deepEqual(after, [before[0], { ...before[0], why: '其实旧的错了' }], 'who stopped it, when and why stays')
  // Said again it changes nothing, and it can be taken back. Then nobody is asked any more.
  assert.match((await mei.call('suspend_version', wrong)).past_work, /可以回头看看/); assert.equal((await w.sql('SELECT 1 FROM version_stops')).length, 2); await rejects(lin.call('suspend_version', { ...wrong, past_work: 'not_affected', go_back_to: one }), 'INVALID')
  await w.sql(`UPDATE orgs SET writes_paused=true WHERE id='studio'`); await assert.rejects(mei.call('suspend_version', { ...wrong, past_work: 'not_affected' })); await w.sql(`UPDATE orgs SET writes_paused=false WHERE id='studio'`)
  // Lin wrote and stopped it herself, so her own word is enough. She sees in the answer how it stands.
  assert.match((await lin.call('suspend_version', { ref: one, reason: 'wrong_content', past_work: 'not_affected' })).past_work, /不用回头看/); assert.equal((await own(zhou, a))['check'], undefined); assert.deepEqual(await waits(zhou), [])
  // Of a leak nothing is told, and it is said that nothing was changed.
  await mei.call('suspend_version', { ref: one, reason: 'leaked_content' }); const e = await rejects(mei.call('suspend_version', wrong), 'PRECONDITION'); assert.match(e.message, /没有改/)
})

test('an author who stops their own method reads in the answer what is said about finished work, and may not overrule a maintainer', async () => {
  const { w, lin, mei, one, replace } = await studio(), said = await lin.call('suspend_version', { ref: one, reason: 'wrong_content', past_work: 'not_affected' }); assert.match(said.past_work, /不用回头看/); assert.equal((await mei.call('suspend_version', { ref: await put(w, 'r-1@1'), reason: 'other' })).preview['以前的工作'], undefined); void replace
  const own2 = (await submit(lin, method('cap_check', '每行一句'))).ref as string; await mei.confirmed('suspend_version', { ref: own2, reason: 'wrong_content' }); await rejects(lin.call('suspend_version', { ref: own2, reason: 'wrong_content', past_work: 'not_affected' }), 'FORBIDDEN')
})

test('a cursor tells nothing of what others answered, and one that was tampered with is refused in plain words', async () => {
  const { w, zhou, kim, mei, one } = await studio(); await many(w, one, 60, 's'); await many(w, one, 5, 'k', 'kim'); w.advance(1); await mei.confirmed('suspend_version', { ref: one, reason: 'wrong_content', why: WHY }); const raw = async (): Promise<unknown[]> => JSON.parse(Buffer.from((await zhou.raw<Obj>('my_affected_uses')).next_cursor!, 'base64url').toString())
  const before = await raw(); for (const n of [1, 2, 3]) await say(kim, `k-${n}`, 'no_impact', (await own(kim, `k-${n}`))['check']); assert.deepEqual(await raw(), before); await say(zhou, 's-60', 'no_impact', (await own(zhou, 's-60'))['check']); assert.equal((await raw())[1], 1, 'only their own')
  const spot = (x: unknown): string => Buffer.from(JSON.stringify([before[0], before[1], before[2], x, 'end'])).toString('base64url')
  for (const x of [[0, '0000-01-01T00:00:00.000000Z', 'x'], [0, '9999-01-01T00:00:00.000000Z', 'x'], [0, '2026-12-20T00:00:00.000000Z', 'x\u0000'], [0, '2026-12-20T00:00:00.000000Z', '']]) assert.match((await rejects(mine(zhou, { cursor: spot(x) }), 'INVALID')).message, /翻页位置已失效/)
})

test('it is said that what they may not see any more is left out, and a use older than the window counts when it is asked for', async () => {
  const { w, on, zhou, mei, one } = await studio(), a = await uses(zhou, one, PIECE(1)); await uses(zhou, one); w.advance(1); await mei.confirmed('suspend_version', { ref: one, reason: 'wrong_content', why: WHY }); await say(zhou, a, 'cannot_tell', (await own(zhou, a))['check']); w.advance(181 * DAY)
  const s = await on('zhou', 'codex'), old = (await mine(s, { use_id: a }))['uses'][0]; assert.deepEqual([old.own_uses.length, old.own_total, old.not_located], [1, 1, 0]); assert.match((await mine(s))['note'], /不能再看|无权|看不到/)
})
