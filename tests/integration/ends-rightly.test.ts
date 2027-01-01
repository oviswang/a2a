/** Whoever approves a correction reads what ends with it, and it ends only where the new one takes its place at once and for everybody. People and content are made up. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { world, type World } from '../harness.ts'
import { put, share, submit } from './assets-fixtures.ts'
import { house, price, refs, then, way, type Obj } from './histories.kit.ts'

const TASK = 'subtitle_check', about = { task_kinds: [TASK], languages: ['zh'], markets: ['demo'] }, WHY = '漏了结尾'
const PASS = { sample_digest: 'sample-one', rubric_ref: 'judgment@1', verdict: 'pass', hard_failure: false, blind: true, holdout: true, cases: [{ id: 'c1', result: 'pass' }], reasons: '逐条核对，内容可用。' }
const status = async (w: World, ref: string) => (await w.sql(`SELECT status FROM asset_versions WHERE org_id='studio' AND asset_id||'@'||revision=$1`, [ref]))[0]!['status']
const change = (more: Obj = {}): Obj => ({ capability_id: 'cut-check', task_scope: TASK, env_id: 'env-a', action: 'promote', to_revision: 1, expected_generation: 0, reason: '已经独立检查。', ...more })
/** cut@1 is approved for everybody and cut-check@1, which needs it, is recommended. Zhou, who may not stop it, sent cut@2, ana took it, and kim checked it. */
async function corrected(more: Obj = {}) {
  const w = await world(); for (const n of ['ana', 'kim']) await w.join(n, 'studio', ['member', 'maintainer'])
  await w.sql(`INSERT INTO environments(org_id,env_id,provider,model,model_revision,client,client_version,tools_digest,config_digest,confidence,fingerprint,reported_by) VALUES ('studio','env-a','p','m','r1','claude_code','1.0','t','c','reported','env-a','user_mei')`)
  await put(w, 'cut@1', { about, title: '剪辑检查', keeper: 'ana' }); const s = (u: string) => w.session(u, 'claude_code', 'studio'), [ana, kim, zhou] = [await s('ana'), await s('kim'), await s('zhou')]
  const checks = (target: string) => kim.confirmed('record_review', { target, ...(target.startsWith('cap') ? { env_id: 'env-a' } : {}), ...PASS })
  const needs = async (capability_id: string, rev: number, ref: string) => { await ana.call(rev > 1 ? 'publish_capability_version' : 'create_capability', { capability_id, title: `${capability_id} 能力`, scope: '单轨', applicability: about, required: [ref], ...(rev > 1 ? { base_revision: rev - 1 } : {}) }); await checks(`capability:${capability_id}@${rev}`) }
  await needs('cut-check', 1, 'cut@1'); await ana.confirmed('set_default', change())
  const sent = await submit(zhou, { ...share('skill', { title: '剪辑检查', applicability: about }), asset_id: 'cut', base_revision: 1, stops_base: { why: WHY }, ...more })
  await ana.call('resolve_submission', { submission_id: sent.submission_id, expected_version: 1, decision: 'accept', reason: '可以' })
  const recommended = async (id = 'cut-check') => (await zhou.call('get_capability', { capability_id: id, env_id: 'env-a' })).items[0].recommendation
  return { w, ana, kim, zhou, needs, checks, recommended, sent }
}

test('approving a correction says before that the old version stops and which recommendation stands still with it', async () => {
  const { w, ana, checks, recommended } = await corrected(), ahead = await ana.call('approve_version', { ref: 'cut@2', reason: '通过' }).catch(() => null); assert.equal(ahead, null, 'nobody has checked it')
  await checks('asset:cut@2'); const p = await ana.call('approve_version', { ref: 'cut@2', reason: '通过' })
  assert.equal(p.preview['旧版本哪里不对'], WHY); assert.equal(p.preview['批准后立即停用'], 'cut@1'); assert.deepEqual(p.preview['因此也不能用的推荐'], [{ title: 'cut-check 能力', ref: 'cut-check@1' }]); assert.doesNotMatch(p.preview['说明'], /不会改变任何推荐/)
  await ana.approve(p.intent_id); const done = await ana.call('approve_version', {}, { intentId: p.intent_id })
  assert.equal(await status(w, 'cut@1'), 'suspended'); assert.equal((await recommended()).recommended, false); assert.doesNotMatch(done.message, /推荐没有变化/); assert.match(done.message, /旧版本已经停用/); assert.equal(done.stopped, 'cut@1')
})
test('the same where it is approved together with what is recommended', async () => {
  const { w, ana, needs } = await corrected(); await needs('other', 1, 'cut@1'); await ana.confirmed('set_default', change({ capability_id: 'other' })); await needs('cut-check', 2, 'cut@2')
  const p = await ana.call('set_default', change({ to_revision: 2, expected_generation: 1 })), [part] = p.preview['同时批准的资料']
  assert.equal(part['批准后立即停用'], 'cut@1'); assert.deepEqual(part['因此也不能用的推荐'], [{ title: 'other 能力', ref: 'other@1' }], 'the one that moves on is not among them')
  await ana.approve(p.intent_id); const done = await ana.call('set_default', {}, { intentId: p.intent_id }); assert.deepEqual([done.status, done.stopped, await status(w, 'cut@1')], ['active', ['cut@1'], 'suspended'])
})
test('a correction that fewer people may read leaves the version of everybody in use, and the approval says so', async () => {
  const { w, ana, checks, recommended } = await corrected({ audience: 'restricted', reader_ids: ['user_lin'], export_allowed: false })
  await w.sql(`INSERT INTO grants(org_id,grant_id,asset_id,revision,user_id,actions,purpose,created_by) VALUES ('studio','g-kim','cut',2,'user_kim','{read,review}','internal_review','user_ana') ON CONFLICT DO NOTHING`)
  await checks('asset:cut@2'); const p = await ana.call('approve_version', { ref: 'cut@2', reason: '通过' })
  assert.equal(p.preview['旧版本哪里不对'], WHY); assert.equal(p.preview['批准后立即停用'], undefined); assert.match(p.preview['旧版本还在用'], /看得到的人比旧版本少/); await ana.approve(p.intent_id)
  const done = await ana.call('approve_version', {}, { intentId: p.intent_id }); assert.match(done.message, /推荐没有变化/); assert.equal(await status(w, 'cut@1'), 'verified'); assert.equal((await recommended()).recommended, true); await w.join('dora', 'studio'); const found = await (await w.session('dora', 'codex', 'studio')).call('search_assets', { query: '剪辑检查' }); assert.ok(found.items.some((x: Obj) => x['ref'] === 'cut@1'), JSON.stringify(found))
})

const TEN = 10 * 24 * 60, day = (w: World, minutes: number): string => new Date(+w.clock + minutes * 60_000).toISOString()
test('a new price from a later day leaves the one before in force until then, whoever sends it, and needs no word about the old one', async () => {
  const h = await house(), { amy, lin, yang, w } = h
  for (const [k, by] of [['hire', amy], ['hire2', lin]] as const) {
    const p = price(k, '80 元'), { ref } = await amy.yes('prepare_share', p); await h.mornings(1); const next = then(p, ref, '100 元', '下月起涨价'), ask = await by.call('prepare_share', { ...next, payload: { ...next['payload'], valid_from: day(w, TEN) }, stops_base: { why: '下月起涨价', past_work: 'not_affected' } })
    assert.deepEqual([ask['preview'].stops_now, ask['preview'].why_stopped], [undefined, undefined]); assert.match(ask['notice'], /until then/)
    await by.presses(ask['confirm_url']); const s = await by.call('commit_share', { intent_id: ask['intent_id'] }); if (by === lin) { const at = `/do/proposal/${s['submission_id']}`; assert.match(await amy.page(at), /一直用到新的生效那天/); await amy.decides(at, 'start') }
    assert.deepEqual(refs(await yang.call('suggest_assets', { task_kind: k })), [ref], 'the price of today is there'); assert.equal(await status(w, ref), 'verified')
    w.advance(TEN + 24 * 60); const now = refs(await yang.call('suggest_assets', { task_kind: k })); assert.deepEqual(now, [ref.replace('@1', '@2')])
  }
})
test('one of these that was sent before stops nothing either when its keeper takes it', async () => {
  const h = await house(), { amy, lin, yang, w } = h, p = price('hire', '80 元'), { ref } = await amy.yes('prepare_share', p), next = then(p, ref, '100 元', '下月起涨价'), s = await lin.yes('prepare_share', next)
  await w.sql(`UPDATE submissions SET content=jsonb_set(content,'{payload,valid_from}',to_jsonb($2::text)) WHERE submission_id=$1`, [s['submission_id'], day(w, TEN)]); assert.doesNotMatch(await amy.page(`/do/proposal/${s['submission_id']}`), /马上换成新的|会提醒用过旧版本的同事/); await amy.decides(`/do/proposal/${s['submission_id']}`, 'start')
  assert.equal(await status(w, ref), 'verified'); assert.deepEqual(refs(await yang.call('suggest_assets', { task_kind: 'hire' })), [ref])
})
test('whoever corrects what they may not stop reads on the page that the old one stays in use until then, and for whom the reason is', async () => {
  const h = await house(), p = price('ship', '8 元'), { ref } = await h.amy.yes('prepare_share', p), ask = await h.lin.call('prepare_share', then(p, ref, '12 元', '平台上个月改了'))
  assert.equal(ask['preview'].why_stopped, undefined); assert.equal(ask['preview'].why_wrong, '平台上个月改了'); assert.match(ask['preview'].until_then, /stays in use/)
  const page = await h.lin.page(ask['confirm_url'].replace(h.s.origin, '')); assert.doesNotMatch(page, /为什么停用旧的|Why the old one stops/); assert.match(page, /为什么旧的不对/); assert.ok(page.indexOf('为什么旧的不对') < page.indexOf('12 元'), 'before the text'); void way
})
test('why the old one is wrong is kept with the proposal only until it is used, and no title of one that changes nothing else', async () => {
  const { w, ana, zhou, checks, sent } = await corrected(), mine = () => zhou.call('get_submission', { submission_id: sent.submission_id }); assert.equal((await mine()).content, null); assert.equal((await mine()).title, null)
  await checks('asset:cut@2'); assert.equal((await ana.call('approve_version', { ref: 'cut@2', reason: '通过' })).preview['旧版本哪里不对'], WHY, 'whoever approves still reads it')
  await ana.confirmed('approve_version', { ref: 'cut@2', reason: '通过' }); const b = await corrected(); await b.ana.confirmed('suspend_version', { ref: 'cut@2', reason: 'leaked_content' })
  for (const one of [w, b.w]) assert.deepEqual(await one.sql(`SELECT content FROM submissions WHERE asset_id='cut' AND result_revision=2`), [{ content: null }])
})
test('whoever used an ordinary method and sends a correction because it is wrong pauses it, and its author hears of it; who never used it pauses nothing', async () => {
  for (const used of [true, false]) {
    const h = await house(), { lin, yang, zhou, mei, w } = h, k = 'complaint', p = way(k, '差评怎么回', '直接赔券'), { ref } = await lin.yes('prepare_share', p); if (used) await yang.works(k, 'y1'); await h.mornings(1)
    const ask = await yang.call('prepare_share', then(p, ref, '先道歉再核实', '直接赔券会被恶意利用')); assert.match(ask['preview'].until_then, used ? /paused/ : /stays in use/); assert.match(ask['notice'], used ? /paused/ : /still in use/)
    await yang.presses(ask['confirm_url']); await yang.call('commit_share', { intent_id: ask['intent_id'] }); assert.equal(refs(await zhou.call('suggest_assets', { task_kind: k })).length, used ? 0 : 1)
    const heard = await h.mornings(2), held = (await lin.waits('held_method')).length; assert.equal(held, used ? 1 : 0); assert.equal(!!heard['lin'], used, JSON.stringify(heard)); assert.equal(heard['yang'], undefined)
    assert.equal(heard['mei']?.length, 1, `one matter, one line: ${JSON.stringify(heard['mei'])}`); const s = (await mei.waits('proposal')).find((x) => x['title'] === '差评怎么回')!
    if (used) { await mei.decides(`/do/proposal/${s['ref']}`, 'accept', { reason: '确实会被利用' }); assert.doesNotMatch(((await h.mornings(1))['mei'] ?? []).join(), /held_method/); await h.checked(ref.replace('@1', '@2'), 'mei', 'amy'); assert.equal(refs(await zhou.call('suggest_assets', { task_kind: k })).length, 1); assert.deepEqual(await lin.waits('held_method'), []); assert.equal(await status(w, ref), 'suspended') }
  }
})
