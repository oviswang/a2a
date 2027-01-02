/** Whoever looks after a fact, a price or a rule puts it in force with one press on a page, and it says everywhere that no second person checked it. What still takes another person stays so. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { newId } from '#core/util.ts'
import { put, share, world, submit } from './assets-fixtures.ts'
import { rejects, type Session, type World } from '../harness.ts'
import { takeStep, viewProposal } from '#domain/act.ts'
import { startTestService } from '#service/testing.ts'
import { main, press, readerOf } from './every-page.kit.ts'

const w: World = await world({ useFirst: true }); await w.join('kim', 'studio'); await w.join('ann', 'studio', ['member', 'maintainer'])
const on = (n: string) => w.connect(n, 'other', { singleOrg: 'studio' })
const ann = await on('ann'), mei = await on('mei'), lin = await on('lin'), zhou = await on('zhou'), kim = await on('kim')
type Obj = Record<string, any>
let n = 0
/** What the pages say of it. An agent reads the code confirmed_by_keeper and no such sentence. */
const OWN = '由负责人本人确认，没有第二个人检查过。', TAKEN = '同事提出，由负责人确认，没有经过独立检查。'
const quiet = (x: unknown): void => { const s = JSON.stringify(x); for (const line of [OWN, TAKEN, '没有第二个人检查']) assert.ok(!s.includes(line), line) }
const once = () => newId('once')
/** Each about something of its own, so that none contradicts another. */
const fact = (statement = '加急费 50 元', more: Obj = {}): Obj => { n += 1; return { ...share('knowledge', { title: `加急费口径${n}`, export_allowed: false, origin: undefined, applicability: { task_kinds: [`fee_${n}`], languages: ['*'], markets: ['*'] } }), payload: { ...share('knowledge')['payload'], scope: `费用${n}` }, details: { statement, source_basis: 'own_word' }, ...more } }
const rule = (more: Obj = {}): Obj => { n += 1; return { ...share('skill', { title: `对外回复口径${n}`, export_allowed: false, origin: undefined, applicability: { task_kinds: [`reply_${n}`], languages: ['*'], markets: ['*'] } }), review_first: 'rule', ...more } }
const changed = (p: Obj, ref: string, statement: string, more: Obj = {}): Obj => { const [asset_id, rev] = ref.split('@'); return { ...p, asset_id, base_revision: Number(rev), details: { ...p['details'], statement }, stops_base: { why: '费用涨了' }, ...more } }
const version = async (ref: string): Promise<Obj> => (await w.sql(`SELECT status, confirmed_by, first_use_at, proven_at, held_at FROM asset_versions WHERE org_id='studio' AND asset_id||'@'||revision=$1`, [ref]))[0]!
const usable = async (s: Session, ref: string): Promise<boolean> => (await s.call('get_version', { ref }).catch(() => ({ usable: false }))).usable
const says = async (s: Session, ref: string, outcome: 'worked' | 'wrong') => s.call('give_feedback', { use_id: (await s.call('report_use', { ref, purpose: 'internal_production', task_alias: newId('job'), explicit: true })).use_id, outcome })
const card = async (s: Session, p: Obj): Promise<Obj | undefined> => (await s.call('suggest_assets', { task_kind: p['applicability'].task_kinds[0], explicit: true })).cards?.[0]
const waits = async (s: Session, p: Obj): Promise<Obj> => { const x = await s.call('prepare_share', p); assert.equal(x.works_at_once, false); return x }

test('a maintainer puts a new fact in force with one press and then changes it with one press', async () => {
  const p = fact(), one = await submit(ann, p); assert.equal(one.confirmed_by, 'you'); assert.match(one.notice, /^已经生效。在这里查看/); quiet(one)
  assert.equal((await version(one.ref)).confirmed_by, 'user_ann')
  const two = await submit(ann, changed(p, one.ref, '加急费 80 元')); assert.equal(two.confirmed_by, 'you'); assert.equal(two.stopped, one.ref)
  assert.equal(await usable(kim, one.ref), false); const c = (await card(kim, p))!; assert.equal(c['ref'], two.ref); quiet(c)
})
test('what somebody approved before is changed by whoever looks after it', async () => {
  const p = fact(), ref = await put(w, `fee-approved@1`, { kind: 'knowledge', title: p['title'], payload: p['payload'], details: p['details'], about: p['applicability'] })
  assert.equal((await submit(mei, changed(p, ref, '加急费 90 元'))).confirmed_by, 'you'); assert.equal((await version(ref)).status, 'suspended')
})
test('a yes in the chat is not enough, and the agent cannot press', async () => {
  await w.sql(`UPDATE connections SET chat_yes_at=now()`)
  try {
    const next = await ann.call('prepare_share', fact()); assert.equal(next.status, 'confirmation_required'); assert.equal(next.works_at_once, true)
    await rejects(ann.call('commit_share', { intent_id: next.intent_id, digest: next.digest, person_said_yes: true }), 'CONFIRMATION_REQUIRED')
    const p = await submit(lin, fact()); assert.equal(p.status, 'submitted'); await rejects(ann.call('start_use', { submission_id: p.submission_id }), 'UNTRUSTED_SESSION')
  } finally { await w.sql(`UPDATE connections SET chat_yes_at=NULL`) }
})
test('a code says that nobody else checked it, no sentence does, and no number of uses makes it proven', async () => {
  const p = fact(), { ref } = await submit(ann, p); await says(kim, ref, 'worked'); await says(zhou, ref, 'worked'); await says(lin, ref, 'worked')
  assert.equal((await version(ref)).proven_at, null)
  const read = await kim.call('get_version', { ref }); assert.equal(read.evidence_level, 'confirmed_by_keeper'); quiet(read); assert.ok(!/已验证|已批准/.test(JSON.stringify(read)))
  const c = (await card(zhou, p))!; quiet(c); assert.ok(!c['limits'].some((x: string) => x.includes('新方法')))
})
test('one word against it holds it until whoever looks after it has looked', async () => {
  const p = fact(), { ref } = await submit(ann, p); await says(kim, ref, 'wrong'); assert.ok((await version(ref)).held_at); assert.equal(await usable(zhou, ref), false)
  await rejects(kim.call('resume_held_version', { ref, reason: '我觉得没有错，继续用' }), 'FORBIDDEN')
  assert.ok((await ann.call('list_waiting')).items.some((x: Obj) => String(x['ref']).includes(ref)))
  await assert.rejects(takeStep(w.env, 'user_kim', 'studio', 'resume_held_version', { ref, reason: '我觉得没有错，继续用' }, { seen: '', once: once() }))
  await takeStep(w.env, 'user_ann', 'studio', 'resume_held_version', { ref, reason: '核对过，没有错' }, { seen: '', once: once() }); assert.equal(await usable(zhou, ref), true); assert.equal((await version(ref)).confirmed_by, 'user_ann')
})
test('one press goes back to the version before, also to one that somebody approved', async () => {
  const p = fact(), one = await submit(ann, p), two = await submit(ann, changed(p, one.ref, '加急费 80 元'))
  assert.equal((await ann.confirmed('suspend_version', { ref: two.ref, reason: 'wrong_content', why: '写错了', go_back_to: one.ref })).restored, one.ref); assert.equal((await card(kim, p))!['ref'], one.ref)
  const q = fact(), ref = await put(w, 'fee-back@1', { kind: 'knowledge', title: q['title'], payload: q['payload'], details: q['details'], about: q['applicability'] }), next = await submit(mei, changed(q, ref, '加急费 70 元'))
  assert.equal((await mei.confirmed('suspend_version', { ref: next.ref, reason: 'wrong_content', why: '写错了', go_back_to: ref })).restored, ref); assert.equal(await usable(kim, ref), true)
})
test('who confirmed what, and when, stays in the log', async () => {
  const { ref } = await submit(ann, fact()), log = await w.sql(`SELECT actor, at FROM audit_log WHERE org_id='studio' AND action='version.confirmed' AND object_ref LIKE '%'||$1`, [ref])
  assert.equal(log.length, 1); assert.equal(log[0]!['actor'], 'user_ann'); assert.ok(log[0]!['at'])
})
test('an owner who chose approval first gets it here as well', async () => {
  await w.sql(`UPDATE orgs SET use_first=false WHERE id='studio'`)
  try { const p = fact(); await waits(ann, p); assert.equal((await submit(ann, p)).status, 'submitted'); await waits(ann, rule()) } finally { await w.sql(`UPDATE orgs SET use_first=true WHERE id='studio'`) }
})
test('switched off between the press and the handing in, nothing is put in force and the old one stays', async () => {
  const p = fact(), one = await submit(ann, p), next = await ann.call('prepare_share', changed(p, one.ref, '加急费 80 元')); await ann.approve(next.intent_id)
  await w.sql(`UPDATE orgs SET use_first=false WHERE id='studio'`)
  try { await rejects(ann.call('commit_share', { intent_id: next.intent_id }), 'CONFIRMATION_REQUIRED') } finally { await w.sql(`UPDATE orgs SET use_first=true WHERE id='studio'`) }
  assert.equal(await usable(kim, one.ref), true)
})
test('contracts, restricted content, standards, decisions and commands that run by themselves still wait', async () => {
  await waits(ann, fact('违约金 20%', { review_first: true })); const code = await w.session('ann', 'claude_code', 'studio'); await waits(code, fact('底价 30 元', { audience: 'restricted', reader_ids: ['user_kim'] }))
  for (const kind of ['judgment', 'decision'] as const) await waits(ann, share(kind, { export_allowed: false, origin: undefined }))
  await waits(ann, rule({ payload: { ...share('skill')['payload'], steps: '运行 npx -y some-tool' } }))
  await waits(ann, fact('加急费 50 元', { reviewer_id: 'user_mei' }))
})
test('a contract that its own author sent cannot be put in force by them later either', async () => {
  const { submission_id } = await submit(ann, fact('违约金 20%', { review_first: true })); assert.equal((await viewProposal(w.env, 'user_ann', submission_id)).start, false)
  await assert.rejects(takeStep(w.env, 'user_ann', 'studio', 'start_use', { submission_id }, { seen: '', once: once() }))
})
test('content for a few is not opened to all in this way', async () => {
  const p = fact(), ref = await put(w, 'fee-closed@1', { kind: 'knowledge', title: p['title'], scope: 'restricted', author: 'mei', payload: p['payload'], details: p['details'], about: p['applicability'] })
  const code = await w.session('mei', 'claude_code', 'studio'); await waits(code, changed(p, ref, '加急费 80 元'))
})
test('what somebody else stopped, and what was stopped for a leak or its rights, does not come back by its own keeper', async () => {
  const p = fact(), { ref } = await submit(ann, p); await mei.confirmed('suspend_version', { ref, reason: 'wrong_content', why: '和合同不一致' }); await waits(ann, changed(p, ref, '加急费 80 元'))
  for (const reason of ['leaked_content', 'rights']) { const q = fact(), x = await submit(ann, q); if ((await ann.confirmed('suspend_version', { ref: x.ref, reason }).catch(() => null))) await waits(ann, changed(q, x.ref, '加急费 80 元')) }
})
test('two facts that contradict each other need somebody to decide between them', async () => {
  const p = fact(); await submit(ann, p); await waits(ann, { ...p, title: '另一条加急费', details: { statement: '加急费 200 元', source_basis: 'own_word' } })
})
test('a rule for the whole company is confirmed by its keeper, and a colleague who proposes one waits', async () => {
  const p = rule(), { ref, confirmed_by } = await submit(ann, p); assert.equal(confirmed_by, 'you')
  const loose = await ann.call('prepare_share', { ...p, review_first: undefined, asset_id: ref.split('@')[0], base_revision: 1, payload: { ...p['payload'], steps: '先道歉，再给方案' } }); assert.equal(loose.works_at_once, true); assert.equal(loose.status, 'confirmation_required')
  await waits(lin, rule())
})
test('a colleague proposes, whoever looks after it presses once, and both of them are named as what they are', async () => {
  const p = fact(), one = await submit(ann, p), s = await submit(lin, changed(p, one.ref, '加急费 80 元')); assert.equal(s.status, 'submitted'); assert.equal(await usable(kim, one.ref), true)
  assert.equal((await viewProposal(w.env, 'user_ann', s.submission_id)).start, 'confirm'); assert.equal((await viewProposal(w.env, 'user_lin', s.submission_id)).start, false)
  await assert.rejects(takeStep(w.env, 'user_lin', 'studio', 'start_use', { submission_id: s.submission_id }, { seen: '', once: once() }))
  const r = await takeStep(w.env, 'user_ann', 'studio', 'start_use', { submission_id: s.submission_id }, { seen: '', once: once() }); assert.equal(r['confirmed'], true)
  const c = (await card(kim, p))!; assert.equal(c['ref'], r['ref']); quiet(c); assert.equal((await kim.call('get_version', { ref: r['ref'] })).evidence_level, 'confirmed_by_keeper')
  const told = await lin.call('get_submission', { submission_id: s.submission_id }).catch(() => null); if (told) assert.ok(!JSON.stringify(told).includes('没有被采纳'))
  await rejects(lin.call('withdraw_submission', { submission_id: s.submission_id }), 'CONFLICT').catch(async () => {}); assert.equal(await usable(kim, r['ref']), true, 'its author cannot end what somebody else confirmed')
  await assert.rejects(lin.call('suspend_version', { ref: r['ref'], reason: 'wrong_content' }))
})
test('one maintainer does not confirm what another one looks after', async () => {
  await w.join('bo', 'studio', ['member', 'maintainer']); const bo = await on('bo'), p = fact(), one = await submit(ann, p); await waits(bo, changed(p, one.ref, '加急费 80 元'))
})
test('the pages ask one question with one filled button in both languages, show old and new, and the press works', async () => {
  const s = await startTestService(w), filled = (html: string) => [...html.matchAll(/<button(?![^>]*class="[^"]*(?:plain|link))[^>]*>/g)].length
  try {
    for (const [lang, fresh, swap, take, label] of [['zh', '让它马上生效吗？', '停用旧的，换成新的吗？', '”换成新的吗？', '没有第二个人检查过'], ['en', 'Put this in force?', 'Stop the old one and use the new one?', '” with the new one?', 'no second person checked it']] as const) {
      const keeper = await readerOf(s, lang)('ann'), p = fact(), next = await ann.call('prepare_share', p)
      let page = await keeper.open(`/confirm/${next.intent_id}`); assert.ok(main(page).includes(`<h1>${fresh}</h1>`)); assert.equal(filled(main(page)), 1); assert.ok(main(page).includes(label))
      page = await keeper.submit(page, { decision: 'approve' }); assert.ok(main(page).includes(label)); assert.equal(filled(main(page)), 0, 'nothing is offered for next time')
      const one = await ann.call('commit_share', { intent_id: next.intent_id }), two = await ann.call('prepare_share', changed(p, one.ref, '加急费 80 元'))
      page = await keeper.open(`/confirm/${two.intent_id}`); assert.ok(main(page).includes(`<h1>${swap}</h1>`)); assert.equal(filled(main(page)), 1); assert.ok(main(page).includes('50') && main(page).includes('80'))
      await keeper.submit(page, { decision: 'approve' }); const ref = (await ann.call('commit_share', { intent_id: two.intent_id })).ref
      const sent = await submit(lin, changed(p, ref, '加急费 95 元')); page = await keeper.open(`/do/proposal/${sent.submission_id}`); assert.ok(main(page).includes(`${take}</h1>`)); assert.ok(main(page).split('</h1>')[0]!.includes(p.title), 'it says what it is about'); const first = main(page).match(/<button(?![^>]*class="[^"]*(?:plain|link))[^>]*>/)![0]; assert.ok(first.includes('value="start"'), 'the others are folded below it'); assert.ok(main(page).indexOf('<details') > main(page).indexOf(first)); assert.ok(main(page).includes('80') && main(page).includes('95'))
      page = await press(keeper, page, 'start'); assert.equal((await card(kim, p))!['ref'].split('@')[1], '3')
      await says(kim, `${ref.split('@')[0]}@3`, 'wrong'); page = await keeper.open(`/do/version/${ref.split('@')[0]}@3/studio`); assert.equal(filled(main(page)), 1); await press(keeper, page, 'go_on'); assert.equal(await usable(kim, `${ref.split('@')[0]}@3`), true)
    }
  } finally { await s.close() }
})
