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
