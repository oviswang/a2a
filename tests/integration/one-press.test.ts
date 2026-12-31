/** What an agent filled in waits for one press and does nothing before it. And an ordinary method that still waits is put in use by one press. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkAndApprove, checkSaid, takeStep, viewPrepared, viewProposal, viewVersion } from '#domain/act.ts'
import { decideConfirmation, viewConfirmation } from '#core/trusted.ts'
import { share, submit, world } from './assets-fixtures.ts'
import { rejects } from '../harness.ts'
import { startTestService } from '#service/testing.ts'
import { main, press, readerOf } from './every-page.kit.ts'

const w = await world({ useFirst: true }), org = 'studio'
const on = (n: string) => w.connect(n, 'other', { singleOrg: 'studio' }), mei = await on('mei'), lin = await on('lin'), zhou = await on('zhou')
const piece = (title: string, more = {}) => share('skill', { title, export_allowed: false, details: { ...share('skill')['details'], goal: `做好 ${title}` }, origin: undefined, ...more })
const setFirst = (yes: boolean) => w.admin.query('UPDATE orgs SET use_first=$2 WHERE id=$1', [org, yes])
const once = () => `once_${Math.random().toString(36).slice(2, 14)}x`
/** As it was before methods were used first: accepted by a maintainer and waiting for a check. */
const old = async (title: string, more = {}): Promise<string> => {
  await setFirst(false); const p = await submit(lin, piece(title, more)); await setFirst(true)
  const v = await viewProposal(w.env, 'user_mei', p.submission_id)
  return (await takeStep(w.env, 'user_mei', org, 'resolve_submission', { submission_id: p.submission_id, expected_version: v.proposal['version'], decision: 'accept', reason: '可以' }, { seen: v.digest, once: once() }))['ref']
}
const said = { tried: '改价格页那一次', saw: '照着做了，没问题', verdict: 'pass' as const }
// The demo organization has a standard of its own. Most organizations at the start have none.
await w.sql(`UPDATE asset_versions SET verified_at=NULL, status='candidate' WHERE org_id='studio' AND kind='judgment'`)
const status = async (ref: string) => (await w.admin.query('SELECT status, first_use_at FROM asset_versions WHERE org_id=$1 AND asset_id=$2 AND revision=$3', [org, ...ref.split('@')])).rows[0]

test('what an agent filled in tells it nothing, does nothing, and only one press by the person approves', async () => {
  const ref = await old('标题写法')
  await rejects(mei.call('approve_version', { ref, reason: '可以' }), 'UNTRUSTED_SESSION')
  await rejects(mei.call('prepare_approval', { ref }), 'INVALID')                       // never without what the person said
  await rejects(lin.call('prepare_approval', { ref, ...said }), 'FORBIDDEN')           // nobody approves their own
  const first = await mei.call('prepare_approval', { ref, ...said, saw: '不太清楚' }), p = await mei.call('prepare_approval', { ref, ...said, mentioned: ['steps_clear'] })
  assert.deepEqual(p.preview, { ref }); assert.equal(await viewPrepared(w.env, 'user_mei', first.intent_id), null)
  await rejects(mei.call('prepare_approval', {}, { intentId: p.intent_id }), 'CONFIRMATION_REQUIRED')
  const c = await viewConfirmation(w.env, 'user_mei', p.intent_id)
  await assert.rejects(decideConfirmation(w.env, 'user_mei', p.intent_id, 'approve', c.digest))
  assert.equal(await viewPrepared(w.env, 'user_zhou', p.intent_id), null)
  assert.equal((await status(ref)).status, 'candidate')
  const v = await viewVersion(w.env, 'user_mei', ref, org); assert.ok('both' in v && v.both)
  const got = (await viewPrepared(w.env, 'user_mei', p.intent_id))!, press = () => checkAndApprove(w.env, 'user_mei', org, { check: checkSaid(got.said, 'a2a:general-review@1', (n) => `text:${n.length}`), reason: '我试过' }, { seen: v.both!.digest, once: p.intent_id, prepared: p.intent_id })
  assert.deepEqual(await press(), { approved: true }); assert.deepEqual(await press(), { approved: true })
  assert.equal((await status(ref)).status, 'verified'); assert.equal((await status(ref)).first_use_at, null)
  const r = (await w.admin.query('SELECT cases, blind, holdout, independent FROM reviews WHERE target_id=$1', [ref.split('@')[0]])).rows
  assert.equal(r.length, 1); assert.deepEqual([r[0].blind, r[0].holdout, r[0].independent], [false, false, true])
  assert.deepEqual(r[0].cases.filter((x: any) => x.id.includes('#')).map((x: any) => [x.id.slice(-1), x.result]).sort(), [['1', 'not_run'], ['2', 'pass'], ['3', 'pass'], ['4', 'pass'], ['5', 'not_run']])
  await rejects(mei.call('prepare_approval', {}, { intentId: p.intent_id }), 'CONFLICT')
})
test('a refused one cannot be pressed any more', async () => {
  const ref = await old('封面写法'), p = await mei.call('prepare_approval', { ref, ...said }), v = await viewVersion(w.env, 'user_mei', ref, org), got = (await viewPrepared(w.env, 'user_mei', p.intent_id))!
  await decideConfirmation(w.env, 'user_mei', p.intent_id, 'deny', got.digest)
  await assert.rejects(checkAndApprove(w.env, 'user_mei', org, { check: checkSaid(got.said, 'a2a:general-review@1', (n) => `text:${n.length}`), reason: 'x' }, { seen: 'both' in v ? v.both!.digest : '', once: p.intent_id, prepared: p.intent_id }))
  assert.equal((await status(ref)).status, 'candidate')
})
test('an ordinary method that waits is in use after one press by its author or a maintainer, and by nobody else', async () => {
  const a = await old('旧方法一'), b = await old('旧方法二')
  await rejects(lin.call('start_use', { ref: a }), 'UNTRUSTED_SESSION')
  const see = async (who: string, ref: string) => { const v = await viewVersion(w.env, `user_${who}`, ref, org); return 'start' in v && !!v.start }
  assert.equal(await see('lin', a), true); assert.equal(await see('mei', b), true)
  await assert.rejects(takeStep(w.env, 'user_zhou', org, 'start_use', { ref: a }, { seen: '', once: once() }))
  for (const [who, ref] of [['lin', a], ['mei', b]] as const) { assert.equal((await takeStep(w.env, `user_${who}`, org, 'start_use', { ref }, { seen: '', once: once() }))['status'], 'in_use'); assert.ok((await status(ref)).first_use_at) }
  assert.equal((await zhou.call('get_version', { ref: a })).usable, true)
  await setFirst(false); const p = await submit(lin, piece('旧提案')); await setFirst(true)
  assert.equal((await viewProposal(w.env, 'user_lin', p.submission_id)).start, 'first')
  assert.equal((await takeStep(w.env, 'user_lin', org, 'start_use', { submission_id: p.submission_id }, { seen: '', once: once() }))['status'], 'in_use')
})
test('what somebody found wrong, a standard for review first and other kinds do not start so', async () => {
  const ref = await old('有问题的')
  const v = await viewVersion(w.env, 'user_mei', ref, org), k = checkSaid({ ref, ...said, verdict: 'fail', saw: '第二步走不通' }, 'a2a:general-review@1', () => 'text:abc'); void v
  const { previewStep } = await import('#domain/act.ts'), { digest } = await previewStep(w.env, 'user_mei', org, 'record_review', k)
  await takeStep(w.env, 'user_mei', org, 'record_review', k, { seen: digest, once: once() })
  await assert.rejects(takeStep(w.env, 'user_lin', org, 'start_use', { ref }, { seen: '', once: once() }))
  const other = await old('先审核的'); await setFirst(false)
  await assert.rejects(takeStep(w.env, 'user_lin', org, 'start_use', { ref: other }, { seen: '', once: once() })); await setFirst(true)
  const fact = await submit(lin, share('knowledge', { title: '价格', export_allowed: false }))
  assert.equal((await viewProposal(w.env, 'user_lin', fact.submission_id)).start, false)
})
test('the pages ask one question with one filled button, in both languages, and the press works', async () => {
  const s = await startTestService(w), filled = (html: string) => [...html.matchAll(/<button(?![^>]*class="[^"]*(?:plain|link))[^>]*>/g)].length
  try {
    for (const [lang, title, can, start, now] of [['en', 'Approve it for everybody?', 'Approved for everybody', 'Let colleagues use it now?', 'Colleagues can use it now'], ['zh', '批准给大家用吗？', '已批准，大家都能用', '让同事先用起来吗？', '同事现在就能用了']] as const) {
      const b = await readerOf(s, lang)('mei'), ref = await old(`Piece one ${lang}`), p = await mei.call('prepare_approval', { ref, tried: 'Price page', saw: 'It worked', verdict: 'pass', mentioned: ['steps_clear'] })
      const page = await b.open(`/confirm/${p.intent_id}`); assert.match(page.url, /\/do\/ready\//); assert.ok(main(page).includes(`<h1>${title}</h1>`)); assert.equal(filled(main(page)), 1); assert.ok(main(page).includes('Price page'))
      assert.ok(main(await press(b, page, 'yes')).includes(can)); assert.equal((await status(ref)).status, 'verified')
      const failing = await old(`Piece two ${lang}`), f = await mei.call('prepare_approval', { ref: failing, tried: 'Price page', saw: 'Step two fails', verdict: 'fail' }); await press(b, await b.open(`/do/ready/${f.intent_id}`), 'yes'); assert.equal((await status(failing)).status, 'candidate')
      const waits = await old(`Piece three ${lang}`), at = await b.open(`/do/version/${waits}/studio`); assert.ok(main(at).includes(`<h1>${start}</h1>`)); assert.equal(filled(main(at)), 1)
      assert.ok(main(await press(b, at, 'start')).includes(now)); assert.ok((await status(waits)).first_use_at)
      await setFirst(false); const q = await submit(lin, piece(`Piece four ${lang}`)); await setFirst(true); assert.ok(main(await press(b, await b.open(`/do/proposal/${q.submission_id}`), 'start')).includes(now))
    }
  } finally { await s.close() }
})
