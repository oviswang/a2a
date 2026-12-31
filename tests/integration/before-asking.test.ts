/** Before a question goes to colleagues: one method for the same work, or the person's own open question. And what is said when nobody decides, or nobody can. Made-up people and content. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { accept, approve, complete, LICENSE, applicability, share, submit, judgeAll } from './assets-fixtures.ts'
import { sha256 } from '#core/util.ts'
import { world, type Session, type World } from '../harness.ts'

type Obj = Record<string, any>
async function method(w: World, id: string, kinds: string[], over: Obj = {}): Promise<string> {
  const v = { org: 'studio', scope: 'org', status: 'verified', ...over }
  await w.sql('INSERT INTO assets(org_id,asset_id,kind,maintainer_id) VALUES ($1,$2,$3,$4)', [v.org, id, 'skill', 'user_mei'])
  await w.sql(`INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,export_allowed,payload,digest,applicability,status,verified_at) VALUES ($1,$2,1,'skill',$3,'user_mei','mei',$4,'r',$5,true,$6,$7,$8,$9,$10)`, [v.org, id, `${id} 的做法`, v.scope, LICENSE, complete.skill.payload, sha256(id), { ...applicability, markets: ['*'], task_kinds: kinds }, v.status, w.clock])
  await w.sql('INSERT INTO asset_details(org_id,asset_id,revision,details) VALUES ($1,$2,1,$3)', [v.org, id, complete.skill.details]); return `${id}@1`
}
/** The methods here are for Chinese, so what is asked is told to be about Chinese. */
const ask = (s: Session, kind: string, more: Obj = {}): Promise<Obj> => s.call('leave_question', { language: 'zh', task_kind: kind, text: `关于 ${kind} 的虚构问题 ${more['n'] ?? ''}`, ...Object.fromEntries(Object.entries(more).filter(([k]) => k !== 'n')) })
const untold = (s: Session, kind: string): Promise<Obj> => s.call('leave_question', { task_kind: kind, text: `关于 ${kind} 的虚构问题，没有说是哪种语言` })
async function studio(): Promise<{ w: World; lin: Session; plain: Session; kim: Session }> {
  const w = await world(); w.env.orgLearning = 'on'; await w.sql('UPDATE orgs SET auto_suggest=true'); await w.join('ann', 'studio'); await w.join('kim', 'studio')
  return { w, lin: await w.connect('ann', 'codex', { singleOrg: 'studio', autoLookup: true }), plain: await w.connect('ann', 'claude_code', { singleOrg: 'studio' }), kim: await w.connect('kim', 'codex', { singleOrg: 'studio', autoLookup: true }) }
}

test('one method for the same work is named before the question goes, and the question can still be left', async () => {
  const { w, lin } = await studio(), ref = await method(w, 'burn', ['burnt_in']), told = async () => w.sql('SELECT * FROM attention_told'), was = await told(), p = await ask(lin, 'burnt_in')
  assert.equal(p['status'], 'confirmation_required'); assert.equal(p['before_sending'].method.ref, ref); assert.ok(p['before_sending'].method.why.length && Array.isArray(p['before_sending'].method.limits)); assert.equal(p['before_sending'].your_open_question, undefined)
  assert.deepEqual(await told(), was, 'no reminder is used up'); assert.equal((await w.sql(`SELECT 1 FROM audit_log WHERE action='asset.suggested'`)).length, 0); assert.doesNotMatch(JSON.stringify((await w.sql('SELECT preview FROM confirmations WHERE id=$1', [p['intent_id']]))[0]), /burn@1/, 'what is stored may be stopped by the time it is read')
  assert.equal((await w.sql('SELECT 1 FROM questions')).length, 0); await lin.approve(p['intent_id']); assert.equal((await lin.call('leave_question', {}, { intentId: p['intent_id'] })).status, 'waiting'); assert.equal((await w.sql('SELECT 1 FROM questions')).length, 1)
})
test('nothing is looked up without permission, and nothing that may not be used is named', async () => {
  const { w, lin, plain } = await studio(); await method(w, 'burn', ['burnt_in'])
  assert.equal((await ask(plain, 'burnt_in'))['before_sending'], undefined, 'the person did not agree for this client')
  await w.sql('UPDATE orgs SET auto_suggest=false'); assert.equal((await ask(lin, 'burnt_in'))['before_sending'], undefined, 'the organization did not agree'); await w.sql('UPDATE orgs SET auto_suggest=true')
  await method(w, 'closed', ['sealed'], { scope: 'restricted' }); await method(w, 'draft', ['drafted'], { status: 'candidate' }); await method(w, 'two-a', ['twice']); await method(w, 'two-b', ['twice']); await method(w, 'wide', ['*'])
  for (const kind of ['sealed', 'drafted', 'twice', 'never_heard']) { assert.equal((await ask(lin, kind))['before_sending'], undefined, kind); assert.equal((await untold(lin, kind))['before_sending'], undefined, `${kind}: asking for the language would tell of it`) }
  assert.ok((await ask(lin, 'burnt_in'))['before_sending']); await w.sql(`UPDATE asset_versions SET status='retired' WHERE asset_id='burn'`); assert.equal((await ask(lin, 'burnt_in'))['before_sending'], undefined, 'stopped')
})
test('their own open question is offered to add to; that somebody else asked the same is never told', async () => {
  const { w, lin, plain, kim } = await studio(), p = await ask(lin, 'odd_kind'); await lin.approve(p['intent_id']); const { question_id: id } = await lin.call('leave_question', {}, { intentId: p['intent_id'] })
  assert.equal((await ask(plain, 'Odd-Kind', { n: 2 }))['before_sending'].your_open_question, id, 'their own, so it needs no lookup'); assert.equal((await ask(kim, 'odd_kind'))['before_sending'], undefined)
  assert.equal((await ask(lin, 'odd_kind', { audience: 'owners', n: 3 }))['before_sending'], undefined, 'other people would read it')
  const more = await lin.call('leave_question', { question_id: id, text: '再补充一句虚构内容' }); assert.equal(more['before_sending'], undefined); await lin.approve(more.intent_id); await lin.call('leave_question', {}, { intentId: more.intent_id }); assert.equal((await w.sql(`SELECT 1 FROM questions WHERE status<>'withdrawn'`)).length, 1)
})
test('nothing to decide is not told as nothing to do, and a proposal that nobody can take is said to be stuck', async () => {
  const w = await world(), lin = await w.connect('lin', 'other', { singleOrg: 'studio' }); await lin.call('prepare_share', share('skill', { title: '还没确认的一份', export_allowed: false, origin: undefined }))
  const none = await lin.call('list_waiting', { view: 'decisions' }); assert.deepEqual([none.total, none.confirmations?.count], [0, 1]); assert.match(none.note, /不代表没有别的事/); assert.doesNotMatch(JSON.stringify(none), /还没确认的一份/)
  const id = (await submit(lin, share('skill', { title: '等人看', reviewer_id: 'user_mei', export_allowed: false, origin: undefined }))).submission_id, why = async () => (await lin.call('list_waiting', {})).items.find((x: Obj) => x.ref === id).why
  await w.join('nia', 'studio', ['member', 'maintainer']); const nia = await w.connect('nia', 'other', { singleOrg: 'studio' }), sees = async () => (await nia.call('list_waiting', {})).items.filter((x: Obj) => x.ref === id).map((x: Obj) => `${x.group}/${x.duty}`)
  assert.deepEqual(await sees(), [], 'it is with the person named'); assert.match(await why(), /等一位维护人/)
  await w.sql(`UPDATE memberships SET status='left', ended_at=now() WHERE org_id='studio' AND user_id='user_mei'`); assert.deepEqual(await sees(), ['act/can_help']); assert.deepEqual(await sees(), ['act/can_help']); assert.match(await why(), /等一位维护人/)
  await w.sql(`UPDATE memberships SET permissions='{member}' WHERE org_id='studio' AND user_id<>'user_lin'`); await w.sql(`UPDATE memberships SET permissions='{member}' WHERE org_id='studio' AND user_id='user_lin'`)
  const alone = await w.connect('lin', 'other', { singleOrg: 'studio' }), said = (await alone.call('list_waiting', {})).items.find((x: Obj) => x.ref === id).why; assert.match(said, /没有人能处理/)
})

test('a name of the house: not found after the answer, offered to be kept, found once the change is approved, and gone when that version is stopped', async () => {
  const { w, lin, kim } = await studio(); await judgeAll(w); await w.sql(`INSERT INTO orgs(id,name,created_by,auto_suggest) SELECT 'other_house','别的组织',created_by,true FROM orgs WHERE id='studio' ON CONFLICT DO NOTHING`); await w.join('sela', 'other_house', ['member', 'owner'])
  const ref = await method(w, 'final-look', ['subtitle_check']), mei = await w.session('mei', 'claude_code', 'studio'), finds = async (s: Session): Promise<string[]> => (await s.call('search_assets', { query: '青柠验片' })).items.filter((x: Obj) => x.usable).map((x: Obj) => x.ref)
  const p = await ask(lin, '青柠验片'); assert.equal(p['before_sending'], undefined); await lin.approve(p['intent_id']); const { question_id: id } = await lin.call('leave_question', {}, { intentId: p['intent_id'] })
  const answer = (over: Obj) => mei.confirmed('handle_question', { question_id: id, version: 1, action: 'answer', ref, ...over })
  await assert.rejects(answer({ outcome: 'other_name', name: '青柠验片' }), /还找不到这个方法/)
  const said = await answer({ outcome: 'already_answered' }) as Obj; assert.equal(said['status'], 'answered'); assert.deepEqual([said['not_found_under']?.ref, said['not_found_under']?.task_kind], [ref, '青柠验片']); assert.deepEqual(await finds(kim), [], 'an answer alone changes nothing for others')
  const change = { baseline_ref: ref, payload: complete.skill.payload, details: { ...complete.skill.details, search_words: ['青柠验片'] }, counterexample: { input: '按“青柠验片”搜索', expected: '找到这个方法', observed: '找不到' }, expected_change: '补一个组织里常用的叫法', regression_refs: [], rollback_ref: ref, rollback_when: '搜到它的人说不是同一类工作' }
  const s = await submit(await w.session('kim', 'codex', 'studio'), change, 'propose_change'); assert.deepEqual(await finds(kim), [], 'not before it is approved')
  const { ref: next } = await accept(mei, s.submission_id); assert.deepEqual(await finds(kim), []); await w.join('rhea', 'studio', ['member', 'maintainer']); await approve(mei, await w.session('rhea', 'codex', 'studio'), next)
  assert.deepEqual(await finds(kim), [next]); assert.ok((await kim.call('get_version', { ref: next })).usable); assert.deepEqual(await finds(await w.session('sela', 'codex', 'other_house')), [])
  await w.sql(`UPDATE asset_versions SET status='retired' WHERE asset_id='final-look' AND revision=2`); assert.ok(!(await finds(kim)).includes(next))
})
