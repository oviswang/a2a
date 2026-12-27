/** What the author of a version is told of its check, and when: nothing while somebody who was asked has yet to judge, then all of it; and what a person who has not checked finds on their list meanwhile. */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { rejects, world, type Session, type World } from '../harness.ts'
import { AppError } from '#core/errors.ts'
import { tell } from '#service/answers.ts'
import { startTestService } from '#service/testing.ts'
import { viewNext, viewProposal, viewVersion, viewWaiting } from '#domain/act.ts'
import { REMIND_AFTER_DAYS, TELL_AFTER_DAYS } from '#domain/capabilities/author.ts'
import { accept, applicability, complete, judgeAll, share, submit } from './assets-fixtures.ts'
import { walk } from './walk.kit.ts'

type Obj = Record<string, any>
const close: (() => Promise<void>)[] = []
after(async () => { for (const c of close) await c() })
const DAY = 24 * 60, WHY = '首尾相接时仍会误报。', FINE = '五条样本都对。'
/** mei owns, ana and bo look after things too; lin, zhou and kim only belong. */
async function studio(more: Record<string, string[]> = {}) {
  const w = await world(); for (const [u, p] of Object.entries({ ana: ['member', 'maintainer'], bo: ['member', 'maintainer'], kim: ['member'], ...more })) await w.join(u, 'studio', p)
  // The candidate that the demo comes with is nobody's concern here.
  await judgeAll(w); await w.sql(`UPDATE asset_versions SET status='suspended' WHERE org_id='studio' AND asset_id='skill' AND revision=2`)
  // A session lasts eight hours, and days pass here.
  const s = async (u: string) => { const x = await w.session(u, 'claude_code', 'studio'); await w.sql(`UPDATE contexts SET expires_at='2030-01-01'`); return x }
  return { w, s, mei: await s('mei'), ana: await s('ana'), bo: await s('bo'), lin: await s('lin'), zhou: await s('zhou'), kim: await s('kim') }
}
const opinion = (ref: string, over: Obj = {}) => ({ target: `asset:${ref}`, sample_digest: 'sample-a', rubric_ref: 'judgment@1', verdict: 'pass', hard_failure: false, blind: true, holdout: true, cases: [{ id: 'c1', result: 'pass' }], reasons: FINE, ...over })
const FAIL = { verdict: 'fail', reasons: WHY, cases: [{ id: 'c1', result: 'fail' }] }
const judge = (s: Session, ref: string, over: Obj = {}) => s.confirmed('record_review', opinion(ref, over))
const candidate = async (from: Session, keeper: Session, over: Obj = {}): Promise<string> => (await accept(keeper, (await submit(from, share('skill', { title: '字幕重叠检查', ...over }))).submission_id)).ref
/** Whatever a test meets here also has an English form, all of it. */
const inEnglish = (...texts: (string | null | undefined)[]) => { for (const x of texts) if (x) assert.doesNotMatch(tell(x) ?? x, /\p{Script=Han}/u, x) }
const asAgent = async (s: Session, ref: string): Promise<Obj> => { const v = (await s.call('get_my_contributions')).versions.find((x: Obj) => x.ref === ref); inEnglish(v?.check?.text, v?.check?.next); return v }
const own = async (s: Session, ref: string) => { const { state, reviews, check } = await asAgent(s, ref); return { state, reviews, status: check?.status ?? null, days: check?.days, left: check?.not_checked_yet } }
const listed = async (w: World, user: string) => (await viewWaiting(w.env, `user_${user}`)).orgs.find((o) => o.place.id === 'studio')!
const seen = async (w: World, user: string, ref: string) => { const v = await viewVersion(w.env, `user_${user}`, ref, 'studio'); assert('version' in v); return v }
const notice = async (w: World, s: Session): Promise<Obj | undefined> => { await w.sql('DELETE FROM attention_told'); const n = (await s.call('search_assets', { query: '没有这个' })).attention; inEnglish(n?.message); return n }
const days = (w: World, n: number) => w.advance(n * DAY)

const CHECKING = { state: '已接受，待独立验证', reviews: [], status: 'being_checked' }

test('the numbers of days stand in one place', () => assert.deepEqual([REMIND_AFTER_DAYS, TELL_AFTER_DAYS], [3, 7]))

/** Everything the author of `ref` can ask of it, by name. */
async function everything(w: World, user: string, ref: string, cap?: string): Promise<Obj> {
  const s = await w.session(user, 'claude_code', 'studio'), out: Obj = {}, ask = async (name: string, op: string, input: object) => { try { out[name] = await s.call(op, input) } catch (e) { if (!(e instanceof AppError)) throw e; out[name] = { code: e.code, message: e.message, details: e.details } } }
  await w.sql('DELETE FROM attention_told'); await ask('search', 'search_assets', { ref, include_candidates: true }); await ask('version', 'get_version', { ref }); await ask('mine', 'get_my_contributions', {}); await ask('list', 'search_assets', { query: '重叠', include_candidates: true })
  await ask('issues', 'list_issues', { target: `asset:${ref}` }); await ask('due', 'list_due_reviews', {}); await ask('affected', 'list_affected', { ref: `asset:${ref}` }); await ask('submissions', 'list_submissions', {}); await ask('receipts', 'my_feedback_receipts', {})
  await ask('settle', 'adjudicate', { target: `asset:${ref}`, sample_digest: 'sample-a', verdict: 'pass', reasons: '依据充分。' }); await ask('approve', 'approve_version', { ref, reason: '通过' }); await ask('review', 'record_review', opinion(ref, { sample_digest: 'another' }))
  if (cap) { await ask('capability', 'get_capability', { capability_id: cap, revision: 3 }); await ask('capability there', 'get_capability', { capability_id: cap, revision: 3, env_id: 'env-a' }); await ask('promote', 'set_default', { capability_id: cap, task_scope: 'subtitle_check', env_id: 'env-a', action: 'promote', to_revision: 3, expected_generation: 0, reason: '新版减少误报。' }) }
  if (user === 'mei') await ask('export', 'request_export', { scope: 'all' })
  out['page'] = await viewVersion(w.env, `user_${user}`, ref, 'studio'); out['do'] = await viewWaiting(w.env, `user_${user}`)
  const sent = (await w.sql(`SELECT submission_id FROM submissions WHERE org_id='studio' AND asset_id=$1`, [ref.split('@')[0]]))[0]!['submission_id']; out['proposal'] = await viewProposal(w.env, `user_${user}`, sent)
  return out
}
const plain = (x: unknown, ref: string): string => JSON.stringify(x, null, 1).replaceAll(ref.split('@')[0]!, 'THIS').replace(/\b[a-z]+_[0-9a-f]{12,}\b/g, 'ID').replace(/\b[0-9a-f]{64}\b/g, 'DIGEST').replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, 'TIME').replace(/"(size_bytes|request_id|intent_id|confirm_url|expires_at)": .*/g, '')

for (const [what, over] of [['passed it', {}], ['did not pass it', FAIL], ['found it unacceptable', { ...FAIL, hard_failure: true, cases: [{ id: 'c1', result: 'fail', must_pass: true }] }], ['disagree about it', null]] as const)
  for (const author of ['lin', 'mei']) for (const day of [0, 3]) test(`until everybody has checked, ${author === 'lin' ? 'an author' : 'an author who looks after things here'} cannot tell on day ${day} from anything that some ${what}`, async () => {
    // The same organization twice: in one of them two people have judged it, in the other nobody has.
    const make = async (told: boolean) => {
      const x = await studio({ cat: ['member', 'maintainer'] }), { w, s, ana, bo } = x, from = author === 'lin' ? x.lin : x.mei, ref = await candidate(from, ana)
      await w.sql(`INSERT INTO environments(org_id,env_id,provider,model,model_revision,client,client_version,tools_digest,config_digest,confidence,fingerprint,reported_by) VALUES ('studio','env-a','p','m','r1','claude_code','1.0','t','c','reported','env-a','user_ana')`)
      await x.mei.call('publish_capability_version', { capability_id: 'subtitle-check', base_revision: 2, title: '字幕边界检查', scope: '单轨字幕', applicability, required: [ref, 'judgment@1'] })
      if (told) { await judge(ana, ref, over ?? {}); await judge(bo, ref, over ?? FAIL) }
      // The author may add a remark of their own. What it answers names no disagreement of others.
      days(w, day); const own_ = await judge(await s(author), ref, { ...FAIL, reasons: '我自己又看了一遍。' }); return { ref, w, all: { ...await everything(w, author, ref, author === 'mei' ? 'subtitle-check' : undefined), own: own_ } as Obj }
    }
    const quiet = await make(false), judged = await make(true); assert.deepEqual(Object.keys(quiet.all), Object.keys(judged.all))
    for (const k of Object.keys(quiet.all)) assert.equal(plain(judged.all[k], judged.ref), plain(quiet.all[k], quiet.ref), k)
    assert.ok(!JSON.stringify(judged.all).includes(WHY)); const check = judged.all['mine'].versions.find((v: Obj) => v.ref === judged.ref).check
    assert.equal(check.status, 'being_checked'); assert.equal(check.days, day); assert.equal('not_checked_yet' in check, false); assert.match(check.text, day ? /正在检查，已经 3 天/ : /^正在检查。/); assert.doesNotMatch(check.text, /通过|\d 人/)
  })

test('once everybody has checked, the author reads what it came to, why, and what to do next, and never who said it', async () => {
  const { w, mei, ana, bo, lin, zhou } = await studio(), ref = await candidate(lin, mei), other = await candidate(zhou, mei)
  await judge(ana, ref, FAIL); await judge(bo, ref); assert.deepEqual(await own(lin, ref), { ...CHECKING, days: 0, left: undefined }); await judge(mei, ref, { ...FAIL, sample_digest: 'sample-b', reasons: '另一个例子也不行。' })
  const got = await asAgent(lin, ref); assert.equal(got['state'], '需补证据'); assert.deepEqual(got['reviews'], [{ verdict: 'fail', reasons: WHY }, { verdict: 'pass', reasons: FINE }, { verdict: 'fail', reasons: '另一个例子也不行。' }])
  assert.deepEqual([got['check'].status, got['check'].text], ['failed', '没有通过检查。']); assert.match(got['check'].next, new RegExp(`提一个新版本.*按检查的理由修改 ${ref}`)); assert.equal('not_checked_yet' in got['check'], false)
  const page = await seen(w, 'lin', ref); assert.equal(page.told!.status, 'failed'); assert.deepEqual(page.said, got['reviews']); assert.doesNotMatch(JSON.stringify([got, page]), /user_(ana|bo|mei)|"(ana|bo)"/)
  const mine = await listed(w, 'lin'); assert.deepEqual([mine.failed.map((x) => x.ref), mine.own], [[ref], []], 'theirs to go on with, not waiting for others')
  assert.equal((await viewProposal(w.env, 'user_lin', (await lin.call('get_my_contributions')).submissions.find((s: Obj) => s.asset_id === ref.split('@')[0]).submission_id)).became!.status, 'check_failed')
  // Nobody else learns of it: not another member, nor their agent.
  await rejects(zhou.call('get_version', { ref }), 'NOT_FOUND'); assert.ok(!JSON.stringify(await zhou.call('get_my_contributions')).includes(ref)); assert.equal((await own(zhou, other)).status, 'being_checked')
  // A failed one waits for its author alone.
  for (const u of ['mei', 'ana', 'bo']) { const l = await listed(w, u); assert.ok(![...l.checks, ...l.approvals, ...l.undecided].some((x) => x.ref === ref), u) }
})

test('the author hears once that it did not pass, in words that name nothing but the reference', async () => {
  const { w, mei, ana, bo, lin } = await studio(), ref = await candidate(lin, mei), hear = async () => (await (await w.session('lin', 'claude_code', 'studio')).call('search_assets', { query: '没有这个' })).attention
  const { submission_id } = (await lin.call('get_my_contributions')).submissions[0]
  assert.equal((await hear()).message, `你分享的内容有了结果：1 条已接受。可以在这里查看：https://a2a.test/do/proposal/${submission_id}`); await judge(ana, ref, FAIL); await judge(bo, ref, FAIL); w.advance(21 * 60); assert.equal(await hear(), undefined)
  await judge(mei, ref, FAIL); w.advance(21 * 60); const told = await hear(); assert.deepEqual([told.results, told.refs, told.message], [1, [ref], `你分享的内容有了结果：1 条没有通过检查。可以在这里查看：https://a2a.test/do/version/${ref}`]); assert.doesNotMatch(JSON.stringify(told), new RegExp(`${WHY}|字幕重叠检查`))
  w.advance(21 * 60); assert.equal(await hear(), undefined, 'told before')
})

test('from the third day whoever has not checked finds it first, with how long the author has waited, whether or not others have judged', async () => {
  const { w, mei, ana, bo, lin, zhou } = await studio(), old = await candidate(lin, mei); w.advance(3 * DAY - 1); const fresh = await candidate(zhou, mei), sent = (await submit(await w.session('zhou', 'claude_code', 'studio'), share('skill', { title: '还没有处理' }))).submission_id
  const s = { ana: await w.session('ana', 'claude_code', 'studio'), lin: await w.session('lin', 'claude_code', 'studio') }
  // One minute before: nothing special yet, and the author reads no number.
  assert.deepEqual((await listed(w, 'ana')).checks.map((x) => [x.ref, x.waited]), [[old, undefined], [fresh, undefined]]); assert.equal((await notice(w, s.ana))!['message'].startsWith('1 条提案等你处理；2 个候选版本等你检查'), true)
  assert.match((await asAgent(s.lin, old))['check'].text, /^正在检查。/)
  w.advance(1)
  const before = await notice(w, s.ana), list = (await listed(w, 'ana')).checks; assert.deepEqual(list.map((x) => [x.ref, x.waited]), [[old, 3], [fresh, undefined]]); assert.match((await asAgent(s.lin, old))['check'].text, /^正在检查，已经 3 天。/)
  assert.deepEqual([before!['to_check'], before!['longest_wait_days'], before!['refs'][0]], [2, 3, old]); assert.match(before!['message'], /^1 个候选版本等你检查，作者已经等了 3 天，请先看；1 条提案等你处理；1 个候选版本等你检查。/); assert.ok(before!['refs'].includes(sent))
  await judge(await w.session('bo', 'claude_code', 'studio'), old, FAIL); assert.deepEqual(await notice(w, s.ana), before, 'that somebody judged it meanwhile changes nothing'); assert.deepEqual((await listed(w, 'ana')).checks, list)
  // Whoever has checked is not reminded.
  assert.deepEqual((await listed(w, 'bo')).checks.map((x) => x.ref), [fresh]); void bo; void ana
})

test('after seven full days the author alone gets what there is so far, and the rest follows as it comes', async () => {
  const { w, s, mei, ana, bo, lin } = await studio(), ref = await candidate(lin, mei); await judge(ana, ref, FAIL); void bo
  w.advance(7 * DAY - 1); assert.deepEqual(await own(await s('lin'), ref), { ...CHECKING, days: 6, left: undefined }); assert.deepEqual((await listed(w, 'lin')).failed, [])
  const blind = async () => { const l = await listed(w, 'bo'), b = await s('bo'), v = await b.call('get_version', { ref }); return JSON.stringify([l.checks, v.opinions, v.opinions_note, v.author, v.notice, (await seen(w, 'bo', ref)).check, (await b.call('record_review', opinion(ref))).preview, (await rejects(b.call('approve_version', { ref, reason: '好' }), 'NOT_READY').catch((e) => e)).message]) }
  const before = await blind(); w.advance(1)
  const early = await asAgent(await s('lin'), ref); assert.deepEqual([early['check'].status, early['check'].days, early['check'].not_checked_yet, early['reviews']], ['failed', 7, 2, [{ verdict: 'fail', reasons: WHY }]])
  assert.match(early['check'].text, /已经 7 天了，还有 2 人没有检查。到现在为止：没有通过检查。请先不要告诉还没有检查的人/); assert.deepEqual((await listed(w, 'lin')).failed.map((x) => x.ref), [ref])
  assert.match((await notice(w, await s('lin')))!['message'], /1 条检查满 7 天还没有做完。可以在这里查看/)
  // Nobody else does: not whoever has yet to check, nor any other member, nor the author of nothing here.
  assert.equal((await blind()).replace(/"waited":7/, '"waited":6'), before); await rejects((await s('kim')).call('get_version', { ref }), 'NOT_FOUND'); assert.equal((await listed(w, 'bo')).undecided.length, 0)
  // Nothing is decided by time.
  assert.equal((await w.sql(`SELECT status FROM asset_versions WHERE org_id='studio' AND asset_id=$1`, [ref.split('@')[0]]))[0]!['status'], 'candidate')
  // Somebody judges after that. The author reads it at once, and the last one makes it complete.
  w.advance(DAY); await judge(await s('bo'), ref, { reasons: '我这里没有误报。' }); const then = await asAgent(await s('lin'), ref); assert.deepEqual([then['check'].status, then['check'].days, then['check'].not_checked_yet, then['reviews'].length], ['disputed', 8, 1, 2])
  await judge(await s('mei'), ref, { ...FAIL, sample_digest: 'sample-c' }); assert.deepEqual([(await own(await s('lin'), ref)).status, (await own(await s('lin'), ref)).left], ['failed', undefined])
})

test('after seven days without any check the author reads just that, and how to remind a maintainer', async () => {
  const { w, s, mei, lin } = await studio(), ref = await candidate(lin, mei); w.advance(7 * DAY)
  const { check, reviews } = await asAgent(await s('lin'), ref); assert.deepEqual([check.status, check.not_checked_yet, reviews], ['not_checked', 3, []]); assert.equal(check.text, '已经 7 天了，还没有人检查过它。'); assert.ok(check.next.includes(`https://a2a.test/do/version/${ref}`))
  const l = await listed(w, 'lin'); assert.deepEqual([l.own.map((x) => [x.ref, x.told?.status]), l.failed], [[[ref, 'not_checked']], []])
})

test('leaving, losing the right, having written a part or having read the opinions takes a person out of those who are waited for', async () => {
  const { w, s, mei, ana, bo, lin } = await studio(), part = await candidate(ana, mei, { title: '安娜写的' }), ref = await candidate(lin, mei), status = async () => (await own(await s('lin'), ref)).status
  // ana wrote a part of it, so they are not among those who are asked.
  await mei.call('link_assets', { src: `asset:${ref}`, dst: `asset:${part}`, relation: 'depends_on', requirement: 'required', basis: '步骤里用到它' })
  await judge(bo, ref, FAIL); assert.equal(await status(), 'being_checked', 'mei has yet to check it')
  // Whoever wrote a part and looks after things here reads nothing either while mei has not judged: they are neither its author nor somebody who checks it.
  const view = await ana.call('get_version', { ref }); assert.deepEqual([view.opinions, view.opinions_note], [[], '还有人没有检查，所以这里不显示意见，也不说明有没有。'])
  await w.sql(`UPDATE memberships SET permissions='{member,maintainer,owner}' WHERE org_id='studio' AND user_id='user_ana'`); const no = JSON.stringify((await rejects(ana.call('approve_version', { ref, reason: '好' }), 'NOT_READY')).details); assert.match(no, /还有人没有检查，所以这里不说明有没有结果/); assert.doesNotMatch(no, /sample_failed/)
  await w.sql(`UPDATE memberships SET permissions='{member,maintainer}' WHERE org_id='studio' AND user_id='user_ana'`)
  w.advance(6 * DAY); await w.join('eve', 'studio', ['member', 'owner']); assert.equal(await status(), 'being_checked', 'somebody new may check it, and the count goes on')
  assert.equal((await asAgent(await s('lin'), ref))['check'].days, 6); await (await s('mei')).confirmed('remove_member', { user_id: 'user_eve' }); assert.equal(await status(), 'being_checked')
  // mei leaves on day six: nobody is left, so nothing is held back any more.
  await w.sql(`UPDATE memberships SET permissions='{member,maintainer,owner}' WHERE org_id='studio' AND user_id='user_bo'`); await (await s('mei')).confirmed('leave_org', {}).catch(async () => (await s('bo')).confirmed('remove_member', { user_id: 'user_mei' })); assert.equal(await status(), 'failed')
})

test('a maintainer who approves on the word of others stands aside, and one who loses the right is not waited for', async () => {
  const { w, s, mei, ana, bo, lin } = await studio(), a = await candidate(lin, mei), b = await candidate(lin, mei)
  await judge(ana, a); await judge(bo, a); await judge(ana, b, FAIL); await judge(bo, b, FAIL); assert.equal((await own(lin, a)).status, 'being_checked')
  await mei.call('approve_version', { ref: a, reason: '两位都通过' }); assert.equal((await own(lin, a)).status, 'passed', 'mei has read what they said, and has not approved it yet')
  await w.sql(`UPDATE memberships SET permissions='{member,maintainer,owner}' WHERE org_id='studio' AND user_id='user_ana'`); await w.sql(`UPDATE memberships SET permissions='{member}' WHERE org_id='studio' AND user_id='user_mei'`); assert.equal((await own(await s('lin'), b)).status, 'failed')
})

test('an approval ends the waiting, a newer approved version does too, and a new version is counted by itself', async () => {
  const { w, s, mei, ana, bo, lin } = await studio(), a = await candidate(lin, mei), b = await candidate(lin, mei), id = b.split('@')[0]!
  await judge(mei, a); await mei.confirmed('approve_version', { ref: a, reason: '通过' }); assert.deepEqual([(await own(lin, a)).status, (await own(lin, a)).reviews], [null, [{ verdict: 'pass', reasons: FINE }]]); assert.deepEqual((await seen(w, 'lin', a)).said, [{ verdict: 'pass', reasons: FINE }])
  // Not passed, so a new version is made while the first one still has a check open.
  await judge(ana, b, FAIL); w.advance(4 * DAY); const l = await s('lin')
  const next = await submit(l, { baseline_ref: b, payload: { ...complete.skill.payload, steps: '先校验起止，再比较。' }, details: complete.skill.details, applicability, origin: { org_id: 'studio' }, counterexample: { input: '甲', expected: '不重叠', observed: '提示重叠' }, expected_change: '不再误报', regression_refs: ['failure@1'], rollback_ref: b, rollback_when: '误报再次出现' }, 'propose_change')
  const newer = (await accept(await s('mei'), next.submission_id)).ref; assert.equal(newer, `${id}@2`); assert.deepEqual([(await own(l, b)).days, (await own(l, newer)).days, (await own(l, b)).status], [4, 0, 'being_checked'])
  await judge(await s('bo'), b, FAIL); await judge(await s('mei'), b, FAIL); assert.equal((await own(l, b)).status, 'failed'); assert.deepEqual((await listed(w, 'lin')).failed, [], 'they have gone on already'); assert.deepEqual((await listed(w, 'lin')).own.map((x) => x.ref), [newer]); void bo
  await w.sql(`UPDATE asset_versions SET status='verified', verified_at=$2 WHERE org_id='studio' AND asset_id=$1 AND revision=2`, [id, w.clock]); assert.deepEqual([(await own(l, b)).status, (await own(l, b)).reviews.length], ['replaced', 3])
})

test('when checks do not settle it, a maintainer finds it on their list, and the author reads that more is needed', async () => {
  const { w, mei, ana, bo, lin } = await studio(), split = await candidate(lin, mei), vital = await candidate(lin, mei), must = { cases: [{ id: 'c1', result: 'pass', must_pass: true }] }
  await judge(ana, split, FAIL); await judge(bo, split); assert.ok((await listed(w, 'mei')).checks.some((x) => x.ref === split)); assert.deepEqual((await listed(w, 'mei')).undecided, [])
  await judge(mei, split, { sample_digest: 'sample-b' }); assert.equal((await own(lin, split)).status, 'disputed'); assert.deepEqual((await listed(w, 'mei')).undecided.map((x) => x.ref), [split]); assert.equal((await notice(w, mei))!['to_settle'], 1)
  assert.deepEqual((await listed(w, 'ana')).undecided, [], 'it is mei who decides on it')
  // One person's pass of a case that must pass asks for a second, who has to run it as well.
  for (const s of [ana, bo]) await judge(s, vital, s === ana ? must : {}); assert.equal((await own(lin, vital)).status, 'being_checked')
  await w.sql(`UPDATE memberships SET permissions='{member}' WHERE org_id='studio' AND user_id='user_bo'`); await judge(mei, vital, { ...must, sample_digest: 'sample-z' })
  assert.equal((await own(lin, vital)).status, 'being_checked', 'each has a case of the other left')
})

test('one that passed and still cannot be approved is on the page of whoever decides on it, with what is missing', async () => {
  const { w, mei, ana, bo, lin } = await studio(), ref = await candidate(lin, mei); for (const x of [mei, ana, bo]) await judge(x, ref)
  assert.deepEqual((await listed(w, 'mei')).approvals.map((x) => x.ref), [ref]); await w.sql(`INSERT INTO issues(org_id,issue_id,target_type,target_id,target_rev,issue_type,severity,confirmed_at) VALUES ('studio','i-1','asset',$1,1,'wrong_result','critical',now())`, [ref.split('@')[0]])
  const l = await listed(w, 'mei'); assert.deepEqual([l.approvals, l.undecided.map((x) => [x.ref, x.open])], [[], [[ref, false]]]); assert.equal((await own(lin, ref)).status, 'passed'); assert.match(JSON.stringify((await seen(w, 'mei', ref)).approval), /有关键问题尚未解决/)
})

test('where nobody can check it, the author reads that at once', async () => {
  const { w, s, mei } = await studio(), l = await listed(w, 'mei'); void l
  await w.sql(`UPDATE memberships SET permissions='{member}' WHERE org_id='studio' AND user_id IN ('user_ana','user_bo')`)
  await w.sql(`UPDATE memberships SET permissions='{member,maintainer}' WHERE org_id='studio' AND user_id='user_ana'`); const ref = await candidate(mei, await s('ana')); assert.equal((await own(mei, ref)).status, 'being_checked')
  await w.sql(`UPDATE memberships SET permissions='{member}' WHERE org_id='studio' AND user_id='user_ana'`); const { check } = await asAgent(mei, ref); assert.equal(check.status, 'nobody_can_check'); assert.match(check.next, /邀请一位维护人/)
})

test('one person can be author here and checker there: what they hear of one says nothing of the other', async () => {
  const { w, s, mei, ana, bo, lin } = await studio(), mine = await candidate(ana, mei), theirs = await candidate(lin, mei); await judge(bo, mine, FAIL); await judge(bo, theirs, FAIL); w.advance(7 * DAY)
  const agent = await s('ana'), n = (await notice(w, agent))!, [v] = (await agent.call('get_my_contributions')).versions; assert.deepEqual([v.ref, v.check.status, v.check.not_checked_yet, v.reviews.length], [mine, 'failed', 1, 1])
  const other = await agent.call('get_version', { ref: theirs }); assert.deepEqual([other.opinions, other.author], [[], null]); assert.ok(!JSON.stringify(other).includes(WHY)); assert.deepEqual([n['to_check'], n['longest_wait_days'], n['results']], [1, 7, 1])
  // The same through a client that is fixed to one organization, and in the other organization nothing is known of it.
  const fixed = await w.connect('ana', 'other', { singleOrg: 'studio' }); assert.equal((await asAgent(fixed, mine))['check'].status, 'failed'); await w.join('ana', 'guild', ['member', 'maintainer']); assert.deepEqual((await (await w.session('ana', 'claude_code', 'guild')).call('get_my_contributions')).versions, [])
})

test('those who are waited for are exactly those who find it on their list', async () => {
  const { w, s, mei, ana, lin, kim } = await studio({ eve: ['member', 'owner'] }), ref = await candidate(lin, mei), hidden = await candidate(lin, mei, { audience: 'restricted', reader_ids: ['user_ana', 'user_kim'] })
  await w.sql(`INSERT INTO grants(org_id,grant_id,asset_id,revision,user_id,actions,purpose,created_by) VALUES ('studio','g-kim',$1,1,'user_kim','{review}','internal_review','user_mei')`, [ref.split('@')[0]]); void kim; void ana
  w.advance(7 * DAY)
  for (const r of [ref, hidden]) { let n = 0; for (const u of ['mei', 'ana', 'bo', 'eve', 'zhou', 'kim', 'lin']) if ((await listed(w, u)).checks.some((x) => x.ref === r)) n++; assert.equal((await asAgent(await s('lin'), r))['check'].not_checked_yet ?? 0, n, r) }
})

test('the pages say all of it to the author in plain words, in both languages', async () => {
  const { w, mei, ana, bo, lin } = await studio(), t = await startTestService(w); close.push(t.close); const { page } = walk(t, 'studio'), ref = await candidate(lin, mei), text = (p: { text: string }) => /<main>([\s\S]*)<\/main>/.exec(p.text)![1]!, open = async (path: string) => text(await page('lin', path))
  assert.match(await open('/do'), /正在检查/); await judge(ana, ref, FAIL); await judge(bo, ref, FAIL); const before = await open(`/do/version/${ref}`); assert.match(before, /正在检查。/); assert.doesNotMatch(before, /误报|未通过/)
  w.advance(3 * DAY); assert.match(await open('/do'), /正在检查，已经 3 天/); assert.match(text(await page('mei', '/do')), /请你检查，作者已经等了 3 天/)
  w.advance(4 * DAY); const early = await open(`/do/version/${ref}`); assert.match(early, /还有 1 人没有检查/); assert.match(early, new RegExp(WHY)); assert.match(await open('/do'), /检查有结果了，请你看[^]*目前没有通过，还有人没有检查/)
  await judge(await w.session('mei', 'claude_code', 'studio'), ref, FAIL); const done = await open(`/do/version/${ref}`); assert.match(done, /没有通过检查。/); assert.match(done, /提一个新版本/); assert.doesNotMatch(done, /还有 \d 人|检查人<\/dt>|>ana<|>bo<|user_|要由另一位维护人批准/)
  const b = t.browser('lin'), en = async (path: string) => text(await b.open(path, { headers: { 'accept-language': 'en' } })); assert.match(await en(`/do/version/${ref}`), /did not pass the check/i); assert.match(await en('/do'), /did not pass/i)
})

test('whoever submitted it reads the same in the receipt as on their list, and no list says any longer that it waits to be checked', async () => {
  const { w, mei, ana, bo, lin } = await studio(), p = await lin.call('prepare_share', share('skill', { title: '字幕重叠检查' })); await lin.approve(p.intent_id)
  const receipt = async (): Promise<Obj> => { const r = await lin.call('commit_share', { intent_id: p.intent_id }); inEnglish(r.notice, r.next); return r }, { ref } = await accept(mei, (await receipt())['submission_id'])
  const before = await receipt(); assert.equal(before['status'], 'accepted'); assert.match(before['notice'], /已接受，还没有批准。正在检查。/); assert.deepEqual((await listed(w, 'lin')).became, [], 'it stands under what waits for others')
  await judge(ana, ref, FAIL); await judge(bo, ref, FAIL); assert.deepEqual(await receipt(), before, 'nothing before everybody has')
  await judge(mei, ref, FAIL); const { check } = await asAgent(lin, ref), done = await receipt(); assert.ok(done['notice'].includes(check.text), done['notice']); assert.match(done['notice'], /没有通过检查/); assert.equal(done['next'], check.next); assert.deepEqual((await listed(w, 'lin')).became, [])
  await submit(lin, { baseline_ref: ref, payload: { ...complete.skill.payload, steps: '先校验起止，再比较。' }, details: complete.skill.details, applicability, origin: { org_id: 'studio' }, counterexample: { input: '甲', expected: '不重叠', observed: '提示重叠' }, expected_change: '不再误报', regression_refs: ['failure@1'], rollback_ref: ref, rollback_when: '误报再次出现' }, 'propose_change')
  const mine = await listed(w, 'lin'); assert.deepEqual([mine.failed, mine.became, mine.own.length], [[], [], 1], 'they have gone on')
})

test('the next one that is offered is the one that stands first on the list, and what only has to be settled is offered too', async () => {
  const { w, mei, ana, bo, lin } = await studio(), old = await candidate(lin, mei), next = () => viewNext(w.env, 'user_mei', 'studio'); days(w, 3)
  const { submission_id } = await submit(await w.session('zhou', 'claude_code', 'studio'), share('skill', { title: '还没有处理' }))
  assert.deepEqual([(await next())!.page, (await next())!.count], [`version/${old}/studio`, 2])
  for (const [who, over] of [[ana, FAIL], [bo, {}], [mei, { sample_digest: 'sample-b' }]] as const) await judge(who, old, over)
  assert.deepEqual([(await next())!.page, (await next())!.count], [`proposal/${submission_id}`, 2])
  await mei.call('resolve_submission', { submission_id, expected_version: 1, decision: 'return', reason: '请补上例子' }); assert.deepEqual([(await next())!.page, (await next())!.step], [`version/${old}/studio`, 'settle'])
})
