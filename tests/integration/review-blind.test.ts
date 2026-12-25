/** Two reviewers, each on their own: what somebody can learn from every interface before their own judgment is locked, and that it is all there afterwards. */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { rejects, world, type Session } from '../harness.ts'
import { AppError } from '#core/errors.ts'
import { startTestService } from '#service/testing.ts'
import { issueTicket, redeemDownload } from '#domain/downloads.ts'
import { drainOutbox } from '#domain/worker.ts'
import { verifyExport } from '../../tools/verify-export.mjs'
import { accept, applicability, share, submit } from './assets-fixtures.ts'

const CAP = 'subtitle-check', TASK = 'subtitle_check', KEY = { cases: [{ id: 'c1', result: 'pass', must_pass: true }] }
const opinion = (over: Record<string, unknown> = {}) => ({ target: `capability:${CAP}@3`, env_id: 'env-a', sample_digest: 'sample-one', rubric_ref: 'judgment@1', verdict: 'pass', hard_failure: false, blind: true, holdout: true, reasons: '首尾相接不再误报。', ...KEY, ...over })
const review = (s: Session, over: Record<string, unknown> = {}) => s.confirmed('record_review', opinion(over))
const change = (over: Record<string, unknown> = {}) => ({ capability_id: CAP, task_scope: TASK, env_id: 'env-a', action: 'promote', to_revision: 3, expected_generation: 0, reason: '新版减少误报。', ...over })
const idOf = (ref: string) => ref.split('@')[0]!

/** One new method, the capability built on it and a form of that, all by eve and kept by mei. cat and dan are to judge them; both keep the organization too, and cat owns it, so they may ask for everything. */
async function studio() {
  const w = await world()
  for (const [u, p] of [['cat', ['member', 'maintainer', 'owner']], ['dan', ['member', 'maintainer']], ['kay', ['member', 'maintainer']], ['eve', ['member', 'maintainer']]] as const) await w.join(u, 'studio', [...p])
  await w.sql(`INSERT INTO environments(org_id,env_id,provider,model,model_revision,client,client_version,tools_digest,config_digest,confidence,fingerprint,reported_by) VALUES ('studio','env-a','p','m','r1','claude_code','1.0','t','c','reported','env-a','user_kay')`)
  const s = (u: string) => w.session(u, 'claude_code', 'studio'), mei = await s('mei'), eve = await s('eve'), cat = await s('cat'), dan = await s('dan'), kay = await s('kay')
  const sent = await submit(eve, share('skill', { title: '新的检查方法', reviewer_id: 'user_cat' })), waiting = await cat.call('get_submission', { submission_id: sent.submission_id })
  const part = (await accept(mei, sent.submission_id)).ref as string
  await w.sql(`UPDATE capabilities SET maintainer_id='user_eve' WHERE org_id='studio' AND capability_id=$1`, [CAP])
  await eve.call('publish_capability_version', { capability_id: CAP, base_revision: 2, title: '字幕边界检查', scope: '单轨字幕', applicability, required: [part, 'judgment@1'] })
  const forms = []; for (const [form, template] of [['full', '先校验起止时间，再比较最大起点和最小终点，最后逐条核对。'], ['compact', '校验起止，再比较。']]) forms.push((await eve.call('publish_delivery', { capability: `${CAP}@3`, form, template, required_checks: ['反转镜头人工复审'] })).delivery)
  await w.sql(`UPDATE capabilities SET maintainer_id='user_cat' WHERE org_id='studio' AND capability_id=$1`, [CAP]); await w.sql(`UPDATE assets SET maintainer_id='user_cat' WHERE org_id='studio' AND asset_id=$1`, [idOf(part)])
  return { w, mei, eve, cat, dan, kay, part, form: forms[1] as string, full: forms[0] as string, submission: sent.submission_id as string, waiting }
}
type Studio = Awaited<ReturnType<typeof studio>>
/** Everything this person can ask about the three, by name: answers, refusals, confirmation previews and the package they can take away. */
async function everything({ w, part, form, submission }: Studio, s: Session): Promise<Record<string, any>> {
  const out: Record<string, any> = {}, ask = async (name: string, op: string, input: object) => { try { out[name] = await s.call(op, input) } catch (e) { if (!(e instanceof AppError)) throw e; out[name] = { code: e.code, message: e.message, details: e.details } } }
  for (const [name, target, env] of [['part', `asset:${part}`, undefined], ['whole', `capability:${CAP}@3`, 'env-a'], ['form', `delivery:${form}`, 'env-a']] as const) {
    await ask(`${name}: review`, 'record_review', opinion({ target, env_id: env, sample_digest: 'another' })); await ask(`${name}: settle`, 'adjudicate', { target, sample_digest: 'sample-one', env_id: env, verdict: 'pass', reasons: '依据充分。' })
    await ask(`${name}: issues`, 'list_issues', { target })
  }
  await ask('version', 'get_version', { ref: part }); await ask('search', 'search_assets', { ref: part, include_candidates: true, env_id: 'env-a' }); await ask('list', 'search_assets', { query: '检查', include_candidates: true })
  await ask('capability', 'get_capability', { capability_id: CAP, revision: 3, env_id: 'env-a' }); await ask('capability anywhere', 'get_capability', { capability_id: CAP, revision: 3 }); await ask('capabilities', 'get_capability', { task_kind: TASK, env_id: 'env-a' })
  await ask('delivery', 'get_delivery', { delivery: form }); await ask('submission', 'get_submission', { submission_id: submission }); await ask('submissions', 'list_submissions', {}); await ask('affected', 'list_affected', { ref: `asset:${part}` })
  await ask('suggest', 'suggest_assets', { task_kind: TASK, env_id: 'env-a', explicit: true }); await ask('due', 'list_due_reviews', {}); await ask('mine', 'get_my_contributions', {})
  if (s.user === 'user_cat') {
    await ask('approve', 'approve_version', { ref: part, reason: '通过' }); await ask('promote', 'set_default', change()); await ask('promote form', 'set_default', change({ delivery: form }))
    await ask('roll back', 'set_default', change({ action: 'rollback', delivery: form }))
    await ask('decide', 'record_adaptation_decision', { capability: `${CAP}@3`, task_scope: TASK, env_id: 'env-a', disposition: 'keep', reason: '先保留这个版本。' })
    const c = await s.call('request_export', { scope: 'all' }); out['export'] = c.preview; await s.approve(c.intent_id)
    const { export_id } = await s.call('request_export', {}, { intentId: c.intent_id }); await drainOutbox(w.env); const { files } = verifyExport((await redeemDownload(w.env, 'user_cat', (await issueTicket(w.env, 'user_cat', export_id)).ticket)).body, 'studio')
    for (const f of ['manifest.json', 'feedback.jsonl', 'excluded.jsonl', `assets/${idOf(part)}/1.json`]) out[`package ${f.replace(idOf(part), 'part')}`] = Buffer.from(files.get(f)!).toString().split('\n').filter((l) => f !== 'manifest.json' || l).map((l) => l && JSON.parse(l))
  }
  return out
}
/** Ids and times differ between two worlds, and between two calls. What is left must not. */
const plain = (x: unknown, { part, form, full, submission }: Studio): string => JSON.stringify(x, null, 1).replaceAll(idOf(part), 'PART').replaceAll(idOf(form), 'FORM').replaceAll(idOf(full), 'FULL').replaceAll(submission, 'SUB')
  .replace(/\b[a-z]+_[0-9a-f]{12,}\b/g, 'ID').replace(/\b[0-9a-f]{64}\b/g, 'DIGEST').replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, 'TIME').replace(/"(size_bytes|request_id|intent_id|confirm_url|expires_at)": .*/g, '')

for (const [said, first] of [
  ['passed it', {}], ['passed it for good, all but the second opinion', { cases: [{ id: 'c1', result: 'pass' }] }], ['failed it', { verdict: 'fail', cases: [{ id: 'c1', result: 'fail', must_pass: false }] }], ['vetoed it', { verdict: 'fail', hard_failure: true, cases: [{ id: 'c1', result: 'fail', must_pass: true }] }],
] as [string, Record<string, unknown>][]) {
  const enough = said.startsWith('passed it for good'), told = (k: string) => enough && /^(approve|promote|decide|capability|capabilities)/.test(k)
  test(`until their own judgment is locked, nobody can tell from any interface that somebody else ${said}`, async () => {
    // The same organization twice: in one of them dan has judged all three already, in the other nobody has.
    const quiet = await studio(), judged = await studio()
    const on = ({ part, form }: Studio) => [{ target: `asset:${part}`, env_id: undefined }, {}, { target: `delivery:${form}` }]
    for (const t of on(judged)) await review(judged.dan, { ...t, ...first, reasons: 'FIRST-OPINION 逐条看过。' })
    for (const k of ['form', 'full'] as const) assert.notEqual(idOf(quiet[k]), idOf(judged[k]), 'the name of a form cannot be worked out')
    let blind: Record<string, any> = {}
    for (const u of ['kay', 'cat'] as const) {
      const a = await everything(quiet, quiet[u]), b = blind = await everything(judged, judged[u])
      assert.deepEqual(Object.keys(a), Object.keys(b))
      // One pass without a case that must pass is all it takes. That it is ready to be approved is said, because then no opinion is missing.
      for (const k of Object.keys(a)) if (!told(k)) assert.equal(plain(b[k], judged), plain(a[k], quiet), `${u}: ${k}`)
      const named = Object.entries(b).flatMap(([k, v]) => told(k) ? [] : (JSON.stringify(v, null, 1).match(/.*(FIRST-OPINION|user_dan|"dan"|user_eve|"eve").*/g) ?? []).map((l) => `${k}: ${l.trim()}`)); assert.deepEqual(named, [], u)
      assert.deepEqual([b['delivery'].form, b['delivery'].digest, b['form: review'].preview['交付内容']['形式'], b['capability'].items[0].opinions, b['version'].author, b['submission'].submitter], [null, null, undefined, [], null, null])
    }
    assert.equal(judged.waiting.submitter, null, 'nor who proposed it, while it waits to be accepted')
    // An opinion on something else opens nothing about a case that must pass. Which one it is has to be said, so that they can run it. What it came to is not.
    const vital = (first['cases'] as { must_pass?: boolean }[] ?? KEY.cases)[0]!.must_pass
    if (vital) {
      for (const t of on(judged)) await review(judged.cat, { ...t, sample_digest: 'sample-two', cases: [{ id: 'other', result: 'pass' }] })
      for (const [k, v] of Object.entries(await everything(judged, judged.cat))) assert.doesNotMatch(JSON.stringify(v), /FIRST-OPINION|user_dan|"dan"|user_eve|"eve"|"code":"(hard_failure|sample_failed|dispute)"/, `${k} after a throwaway opinion`)
      assert.match(JSON.stringify((await rejects(judged.cat.call('approve_version', { ref: judged.part, reason: '通过' }), 'NOT_READY')).details), /case_open.*sample-one \/ c1/)
    }
    // Once their own judgment is locked, all of it is there.
    for (const t of on(judged)) await review(judged.cat, { ...t, sample_digest: vital ? 'sample-one' : 'sample-two' })
    const after = await everything(judged, judged.cat), seen = after['capability'].items[0]
    assert.deepEqual([seen.opinions.length - Number(vital ?? false), seen.opinions.some((o: any) => o.reviewer === 'dan'), after['version'].author, after['delivery'].form, after['submission'].submitter], [2, true, 'eve', 'compact', 'eve'])
    assert.equal(after['package feedback.jsonl'].filter((r: any) => r.type === 'review').length, vital ? 6 : 4, 'both opinions on the part and on the whole; reviews of a form are never in the package'); assert.deepEqual([blind['export'].excluded.judge_first, after['export'].excluded.judge_first], [6, 3], 'what is left waits for a judgment on other versions')
    if (said === 'passed it') assert.deepEqual([after['approve'].status, after['promote'].status, after['promote form'].status], ['confirmation_required', 'confirmation_required', 'confirmation_required'], 'two locked passes are enough')
    else if (!enough) for (const k of ['approve', 'promote', 'promote form']) assert.match(JSON.stringify(after[k].details), said === 'vetoed it' ? /hard_failure/ : /sample_failed/)
  })
}

test('a review that ran nothing locks no judgment and opens nothing', async () => {
  const s = await studio(), { cat, dan, part } = s, target = { target: `asset:${part}`, env_id: undefined }
  await review(dan, target); await review(cat, { ...target, verdict: 'not_run', cases: [{ id: 'c1', result: 'not_run' }] }); await review(cat, { verdict: 'not_run', cases: [{ id: 'c1', result: 'not_run' }] })
  assert.deepEqual([(await cat.call('get_version', { ref: part })).author, (await cat.call('get_capability', { capability_id: CAP, revision: 3, env_id: 'env-a' })).items[0].opinions], [null, []])
  assert.deepEqual(((await rejects(cat.call('approve_version', { ref: part, reason: '通过' }), 'NOT_READY')).details!['reasons'] as { code: string }[]).map((r) => r.code), ['no_independent_pass'])
  await review(cat, target); assert.equal((await cat.call('get_version', { ref: part })).author, 'eve')
})

test('the pages a reviewer opens in the browser say no more than the tools do, in either language', async () => {
  const s = await studio(), { w, cat, dan, part, form } = s, service = await startTestService(w); after(() => service.close())
  for (const t of [{ target: `asset:${part}`, env_id: undefined }, {}, { target: `delivery:${form}` }]) await review(dan, { ...t, reasons: 'FIRST-OPINION 逐条看过。' })
  const b = service.browser('cat'), pages: string[] = []
  for (const t of [{ target: `asset:${part}`, env_id: undefined }, {}, { target: `delivery:${form}` }]) {
    const { intent_id } = await cat.call('record_review', opinion({ ...t, reasons: '我自己的理由。', sample_digest: 'sample-two' })), path = `/confirm/${intent_id}`
    pages.push((await b.signedIn(await b.open(path), 'cat')).text); await b.open('/language/en'); pages.push((await b.open(path)).text); await b.open('/language/zh')
  }
  const { intent_id } = await cat.call('request_export', { scope: 'all' }); for (const lang of ['zh', 'en']) { await b.open(`/language/${lang}`); pages.push((await b.open(`/confirm/${intent_id}`)).text) }
  for (const p of ['/signed-in', '/connections']) pages.push((await b.open(p)).text)
  assert.equal(pages.filter((p) => p.includes('我自己的理由')).length, 6, 'these are the confirmation pages')
  for (const p of pages) assert.doesNotMatch(p, /FIRST-OPINION|user_dan|>dan<|user_eve|>eve<|精简|>Compact</)
  assert.match(pages[6]!, /等你先独立评审/); assert.match(pages[7]!, /Waits for your own independent review/)
})

test('what a reviewer may not be told still stands in the way: a veto on a part they have yet to judge lets nothing through', async () => {
  const s = await studio(), { w, cat, dan, kay, part } = s, on = { target: `asset:${part}`, env_id: undefined }
  await review(dan, { ...on, cases: [{ id: 'c1', result: 'pass' }] }); await review(dan, { cases: [{ id: 'c1', result: 'pass' }] }); await review(cat, { cases: [{ id: 'c1', result: 'pass' }] }); assert.equal((await cat.call('set_default', change())).status, 'confirmation_required')
  await review(kay, { ...on, sample_digest: 'sample-two', verdict: 'fail', hard_failure: true, reasons: 'SECOND-OPINION 会漏掉。', cases: [{ id: 'c1', result: 'fail', must_pass: true }] })
  const e = await rejects(cat.call('set_default', change()), 'NOT_READY'); assert.doesNotMatch(JSON.stringify(e.details), /SECOND-OPINION|hard_failure|一票否决/); assert.match(JSON.stringify(e.details), new RegExp(`${part}：独立复验还没有完成`))
  await review(cat, { ...on, sample_digest: 'sample-two' }); assert.match(JSON.stringify((await rejects(cat.call('set_default', change()), 'NOT_READY')).details), /hard_failure/); assert.equal((await w.sql('SELECT count(*)::int AS n FROM defaults'))[0].n, 0)
})

test('a disagreement between two locked judgments is shown to whoever may settle it, and only then', async () => {
  const s = await studio(), { cat, dan, kay } = s
  await review(dan, { reasons: 'FIRST-OPINION 逐条看过。' }); const before = await rejects(cat.call('set_default', change()), 'NOT_READY')
  await review(kay, { verdict: 'fail', reasons: 'SECOND-OPINION 反转镜头误报。', cases: [{ id: 'c1', result: 'fail' }] })
  const e = await rejects(cat.call('set_default', change()), 'NOT_READY'), codes = (x: AppError) => (x.details!['reasons'] as { code: string }[]).map((r) => r.code)
  assert.deepEqual([codes(before).includes('dispute'), codes(e).includes('dispute')], [false, true])
  const { preview } = await cat.call('adjudicate', { target: `capability:${CAP}@3`, sample_digest: 'sample-one', env_id: 'env-a', verdict: 'pass', reasons: '第一位的依据充分。' })
  assert.match(JSON.stringify(preview), /FIRST-OPINION.*SECOND-OPINION/); assert.doesNotMatch(JSON.stringify(preview), /user_|"dan"|"kay"/)
})
