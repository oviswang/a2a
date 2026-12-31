/**
 * The ten kinds lived through, not only read: a member says no, then yes; a colleague who never heard of it meets it in ordinary work, uses it, gets the changed one, and no longer gets it once it is stopped.
 * Next to each the case that is typical for the kind and has to go wrong for whoever ignores it. What the product cannot say about a kind stands as such in the test of that kind. Made-up content, no model.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { KINDS, type Kind } from '#contracts/kinds.ts'
import { accept, approve, arrangeRecords, complete, share, traces, world } from './assets-fixtures.ts'
import { rejects, type Session } from '../harness.ts'

type Obj = Record<string, any>
const w = await world({ useFirst: true }); await w.sql(`UPDATE orgs SET auto_suggest=true`); await arrangeRecords(w); await w.join('kim', 'studio', ['member', 'maintainer'])
/** Lin writes, Mei looks after it, Kim checks it, and Zhou is the colleague: with automatic lookup on, as most have it. */
const [lin, mei, kim] = [await w.session('lin', 'codex', 'studio'), await w.session('mei', 'claude_code', 'studio'), await w.session('kim', 'codex', 'studio')], zhou = await w.connect('zhou', 'claude_code', { singleOrg: 'studio', autoLookup: true })
await w.sql(`DO $$ BEGIN SET LOCAL session_replication_role=replica; UPDATE asset_versions SET applicability='{}' WHERE org_id='studio' AND asset_id='judgment'; END $$`)      // the standard they review by holds for this work too

/** What each is called, for which work, and what is changed in it later. */
const ABOUT: Record<Kind, { title: string; more?: Obj; then: Obj }> = {
  knowledge: { title: '竖屏样片用哪个帧率', then: { details: { statement: '帧率固定为三十' } } }, skill: { title: '两段字幕有没有重叠', then: { payload: { steps: '先校验起止，再比较最大起点和最小终点。只差一毫秒也算重叠' } } },
  workflow: { title: '样片交付顺序', then: { payload: { recovery: '帧率不符时回到核对母版，并通知剪辑师' } } }, judgment: { title: '人名什么时候可以出现', more: { details: { open_questions: ['预告片里的人名还没有定'] } }, then: { payload: { rubric: '关键字幕和人名都不得提前泄露情节' } } },
  success: { title: '中文样片一次通过', then: { details: { limits: ['只在中文样片上验证过', '不超过三分钟'] } } }, failure: { title: '首尾相接的字幕被报成重叠', then: { payload: { repro: '[0,1000) 与 [1000,1800)，两段都没有空格' } } },
  decision: { title: '交付前保留人工终审', then: { details: { rationale: '审美判断还不能交给程序，上个月又漏了一次' } } }, outcome: { title: '样片每条合格成本', then: { details: { unit: 'CNY 分/条，含返工' } } },
  resource: { title: '复核用的样音', then: { payload: { allowed_use: '仅供内部复核，不得剪进成片' } } }, learning: { title: '重叠误报的改进', then: { payload: { verification: '等待二十条独立盲测' } } },
}
const task = (kind: Kind) => ({ task_kind: `life_${kind}`, language: 'zh' }), holds = (kind: Kind, more: Obj = {}) => ({ task_kinds: [`life_${kind}`], languages: ['zh'], markets: ['demo'], ...more })
const written = (kind: Kind, more: Obj = {}, own: Obj = ABOUT[kind].more ?? {}): Obj => share(kind, { title: ABOUT[kind].title, export_allowed: false, applicability: holds(kind), payload: { ...complete[kind].payload, ...own['payload'], ...more['payload'] }, details: { ...complete[kind].details, ...own['details'], ...more['details'] } })
/** A failure that names a version here speaks against what others rely on, so it is not among these. */
const ONE_YES: readonly Kind[] = ['skill', 'workflow', 'success']
/** The person says yes on the page, and everything that this kind still needs from others happens. Gives the version, and how many people had to do something. */
async function comeIntoUse(by: Session, input: Obj): Promise<{ ref: string; submission: string; people: number }> {
  const p = await by.call('prepare_share', input); await by.approve(p.intent_id); const r = await by.call('commit_share', { intent_id: p.intent_id })
  if (r.status === 'in_use') return { ref: r.ref, submission: r.submission_id, people: 1 }
  const { ref } = await accept(mei, r.submission_id); await approve(mei, kim, ref); return { ref, submission: r.submission_id, people: 3 }
}
const meets = async (s: Session, kind: Kind, more: Obj = {}): Promise<string[]> => { const a = await s.call('suggest_assets', { ...task(kind), ...more }); return [...a.cards, ...a.omitted ?? []].map((c: Obj) => c['ref']) }
const finds = async (s: Session, kind: Kind): Promise<string[]> => (await s.call('search_assets', { query: ABOUT[kind].title })).items.filter((x: Obj) => x['usable']).map((x: Obj) => x['ref'])

const lived = {} as Record<Kind, { first: string; second: string }>, cardOf = {} as Record<Kind, Obj>
for (const kind of KINDS) test(`${kind}: refused, agreed, met by a colleague in ordinary work, used and changed`, async () => {
  // No: nothing of it is anywhere.
  const secret = `只有本人知道-${kind}`, no = await lin.call('prepare_share', { ...written(kind), title: secret }); await lin.call('cancel_share', { intent_id: no.intent_id }); assert.deepEqual(await traces(w, secret), []); assert.deepEqual(await meets(zhou, kind), [])
  // Yes. Of what the organization holds to, one yes is not enough.
  const one = await comeIntoUse(lin, written(kind)); assert.equal(one.people, ONE_YES.includes(kind) ? 1 : 3)
  // A colleague who does this work, and names it by its category only.
  assert.deepEqual(await meets(zhou, kind), [one.ref]); assert.ok((await finds(zhou, kind)).includes(one.ref))
  const v = await zhou.call('get_version', { ref: one.ref }); assert.equal(v.usable, true, v.notice); assert.equal(v.kind, kind); for (const [k, x] of Object.entries(written(kind)['payload'])) assert.equal(v.payload[k], x)
  assert.ok((await zhou.call('report_use', { ref: one.ref, purpose: kind === 'resource' ? 'internal_review' : 'internal_production', task_alias: 'e7' })).use_id)
  // Changed: the new one is met, the old one no more. Whoever is in the middle of it is told that there is a newer one.
  const [asset_id] = one.ref.split('@'), two = await comeIntoUse(lin, { ...written(kind, ABOUT[kind].then), asset_id, base_revision: 1 }); assert.equal(two.ref, `${asset_id}@2`)
  assert.deepEqual(await meets(zhou, kind), [two.ref]); assert.equal((await zhou.call('suggest_assets', { ...task(kind), in_progress_ref: one.ref })).in_progress.newer_version.ref, two.ref)
  cardOf[kind] = (await zhou.call('suggest_assets', { task_kind: `life_${kind}` })).cards[0]; lived[kind] = { first: one.ref, second: two.ref }
})

const read = (s: Session, kind: Kind): Promise<Obj> => s.call('get_version', { ref: lived[kind].second })
/** What the preview says still stands in the way, for something new of this kind. It is taken back at once. */
const lacks = async (input: Obj): Promise<string[]> => { const p = await lin.call('prepare_share', input); await lin.call('cancel_share', { intent_id: p.intent_id }); assert.equal(p.works_at_once, false); return [...p.preview.not_ready.map((x: Obj) => `${x['field']} ${x['rule']}`), ...p.preview.flags] }

test('knowledge: what no longer holds, or not yet, is not handed out as a fact', async () => {
  const kind = 'knowledge', about = { task_kinds: ['life_price'], languages: ['zh'], markets: ['demo'] }, of = (title: string, more: Obj) => ({ ...written(kind, more), title, applicability: about })
  const now = await comeIntoUse(lin, of('快递费', { details: { statement: '每单八元', valid_until: '2026-12-26T00:00:00+08:00' } })), next = await comeIntoUse(lin, of('明年的快递费', { payload: { valid_from: '2027-01-01T00:00:00+08:00' }, details: { statement: '每单九元' } })), asks = async () => { const a = await zhou.call('suggest_assets', { task_kind: 'life_price' }); return a.cards.map((c: Obj) => c['ref']) }
  const was = w.clock; assert.deepEqual(await asks(), [now.ref]); assert.match((await zhou.call('suggest_assets', { task_kind: 'life_price' })).cards[0].limits.join(), /有效期至 2026-12-26/)
  w.clock = new Date('2026-12-28T00:00:00Z'); assert.deepEqual(await asks(), []); w.clock = new Date('2027-01-02T00:00:00Z'); assert.deepEqual(await asks(), [next.ref]); w.clock = was
})
test('skill: outside its conditions it does not come up, and the agent hears which condition it was', async () => {
  const other = await zhou.call('suggest_assets', { task_kind: 'life_skill', language: 'en' }); assert.deepEqual(other.cards, []); assert.deepEqual(other.not_matched, { language: ['zh'] })
  assert.ok(['仅限语言：zh', '仅限市场：demo'].every((x) => cardOf.skill.limits.includes(x)), 'and where nothing was named the card says it')
})
test('workflow: the step before is missing, so it does not go on, and says who has to look', async () => {
  const at = await zhou.call('check_workflow', { ref: lived.workflow.second, next_step: 'deliver' }); assert.deepEqual([at.can_continue, at.pending, at.resume_point], [false, [{ check: 'deliver', confirm: '成片帧率与母版一致', by: '剪辑师' }], 'master'])
  assert.equal((await zhou.call('check_workflow', { ref: lived.workflow.second, next_step: 'deliver', confirmed: ['deliver'] })).can_continue, true)
})
test('judgment: what it leaves open is read with it, and one without an example that fails is not complete', async () => {
  assert.deepEqual((await read(zhou, 'judgment'))['details'].open_questions, ['预告片里的人名还没有定'])
  const half = written('judgment'); delete half['payload'].fail_example; await rejects(lin.call('prepare_share', { ...half, title: '只有好例子' }), 'INVALID')
  // Not on the card: whoever goes by the card alone does not learn that there is an open question.
  assert.doesNotMatch(JSON.stringify(cardOf.judgment), /预告片/)
})
test('success: one case may not claim everything, and its limits stand on the card', async () => {
  assert.ok((await lacks({ ...written('success'), title: '哪里都行', applicability: holds('success', { languages: ['*'] }) })).some((x) => /applicability/.test(x)))
  assert.ok(cardOf.success.limits.includes('作者说明：不超过三分钟'))
})
test('failure: the card says stop, not follow; one that nobody can repeat stays marked', async () => {
  assert.match(cardOf.failure.limits[0], /^这是已知失败：.*遇到同样情况请停下。$/); const x = written('failure'); delete x['details'].reproducer_ref; assert.deepEqual(await lacks({ ...x, title: '只见过一次' }), ['unverified'])
})
test('outcome: another way of counting than the batch has does not pass as its result, and the card says what it does not prove', async () => {
  assert.deepEqual(await lacks({ ...written('outcome', { details: { definition_rev: 'cost-v2' } }), title: '另一种口径' }), ['details.batch_ref ref_unavailable', 'incomplete']); assert.match(cardOf.outcome.limits.join(), /不能证明由某个版本导致/)
})
test('resource: only for the use that it allows, and only for the people it is for', async () => {
  await rejects(zhou.call('report_use', { ref: lived.resource.second, purpose: 'internal_production', task_alias: 'e7' }), 'PRECONDITION'); assert.deepEqual(await meets(zhou, 'resource', { purpose: 'internal_production' }), [])
  const few = { ...written('resource'), title: '只给两个人的样音', audience: 'restricted', reader_ids: ['user_kim'], applicability: { task_kinds: ['life_closed'], languages: ['zh'], markets: ['demo'] } }, r = await comeIntoUse(lin, few)
  assert.deepEqual((await kim.call('suggest_assets', { task_kind: 'life_closed', explicit: true })).cards.map((c: Obj) => c['ref']), [r.ref]); assert.deepEqual((await zhou.call('suggest_assets', { task_kind: 'life_closed' })).cards, []); await rejects(zhou.call('get_version', { ref: r.ref }), 'NOT_FOUND')
})
test('learning: that it got better may not be claimed without evidence. Whether fewer mistakes follow, the product does not measure for this kind, and the card does not say so', async () => {
  assert.deepEqual(await lacks({ ...written('learning', { details: { claim: 'improved' } }), title: '已经好了' }), ['details.evidence_refs claim_without_evidence', 'incomplete'])
  assert.doesNotMatch(cardOf.learning.limits.join(), /改进|证明|证据/)
})
test('decision: until when stands on the card, and after that day it no longer settles anything. Whose promise it is stands in the text only', async () => {
  assert.ok(cardOf.decision.limits.some((x: string) => x.startsWith('复验日期 2027-03-01'))); const v = await read(zhou, 'decision'); assert.equal(v['details'].owner, 'mei'); assert.match(v['settled'], /within its limits/); assert.doesNotMatch(JSON.stringify(cardOf.decision), /mei/)
  // Nobody outside can be named as the one who decided. That a member who is named agreed to it, nobody asks them.
  const by = (owner: string) => lacks({ ...written('decision', { details: { owner } }), title: '替别人答应' }); assert.deepEqual(await by('一位客户'), ['details.owner not_a_member', 'incomplete']); assert.deepEqual(await by('zhou'), [])
  const was = w.clock; w.clock = new Date('2027-03-02T00:00:00Z'); assert.deepEqual(await meets(zhou, 'decision'), []); const late = await read(zhou, 'decision'); assert.deepEqual([late['usable'], late['settled']], [false, undefined]); w.clock = was
})
for (const kind of KINDS) test(`${kind}: once it is stopped nobody meets it any more, not in its earlier version either, and work under way with it is held`, async () => {
  const { second } = lived[kind]; if (ONE_YES.includes(kind)) assert.equal((await lin.call('suspend_version', { ref: second, reason: 'wrong_content', why: '不对了' })).status, 'suspended'); else assert.equal((await mei.confirmed('suspend_version', { ref: second, reason: 'wrong_content', why: '不对了' })).status, 'suspended')
  assert.deepEqual(await meets(zhou, kind), []); assert.ok(!(await finds(zhou, kind)).some((ref) => ref.split('@')[0] === second.split('@')[0])); const now = (await zhou.call('suggest_assets', { ...task(kind), in_progress_ref: second })).in_progress; assert.equal(now.blocked, true)
})
