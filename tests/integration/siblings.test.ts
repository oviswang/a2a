/** Several things wait side by side, and people and their agents hear what became of it, who is still missing and what comes next. Made-up people and content. */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { startTestService, type Page } from '#service/testing.ts'
import { rejects, world, type Session } from '../harness.ts'
import { accept, applicability, complete, LICENSE, share, submit } from './assets-fixtures.ts'
import { main, walk } from './walk.kit.ts'

type Obj = Record<string, any>
const w = await world(), s = await startTestService(w); after(() => s.close())
w.env.orgLearning = 'on'
const { page, press, MET } = walk(s, 'studio')
const at = (n: string, client: 'codex' | 'claude_code' = 'codex', org = 'studio') => w.session(n, client, org)
const status = async (c: Obj): Promise<string> => (await w.sql('SELECT status FROM confirmations WHERE id=$1', [c['intent_id']]))[0].status
const words = (p: Page): string => main(p).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ')
const english = async (user: string, path: string): Promise<string> => { const b = s.browser(user); await b.open(`/language/en?next=/signed-in`); try { return main(await b.open(path)) } finally { await b.open('/language/zh?next=/signed-in') } }

// ── Several at once ─────────────────────────────────────────────────────────────────────────

test('several questions prepared in a row all wait, each is left with its own yes, and a later one ends nothing', async () => {
  await w.join('ana', 'studio'); const ana = await at('ana'), ask = (n: number) => ana.call('leave_question', { task_kind: 'burn_in_check', text: `虚构问题 ${n}：烧录字幕怎么检查？` })
  const first = await ask(1); await ana.approve(first.intent_id)
  const others = [await ask(2), await ask(3)]; assert.equal(await status(first), 'confirmed', 'what the person agreed to is not taken back by the next preview'); for (const c of others) assert.equal(await status(c), 'pending')
  for (const c of others) await ana.approve(c['intent_id'])
  for (const c of [first, ...others]) assert.equal((await ana.call('leave_question', {}, { intentId: c['intent_id'] })).status, 'waiting')
  assert.deepEqual((await ana.call('my_feedback_receipts')).questions.length, 3)
})

test('a share takes the place only of an earlier one with the same title and of the same kind that was not handed in yet, and says so', async () => {
  await w.join('bea', 'studio'); const bea = await at('bea'), prepare = (over: Obj, kind: 'skill' | 'knowledge' = 'skill') => bea.call('prepare_share', share(kind, { title: '同一个标题', ...over }))
  const first = await prepare({}); assert.equal(first.notice, undefined); assert.equal(first.superseded_confirmations, 0)
  const again = await prepare({ payload: { ...complete.skill.payload, steps: '改过的步骤：先看轨道，再看时间' } }); assert.equal(again.superseded_confirmations, 1); assert.match(again.notice, /标题和类型相同的前一份预览已由这一份替换，不能再确认。/); assert.equal(await status(first), 'cancelled')
  const other = await prepare({}, 'knowledge'); assert.equal(other.superseded_confirmations, 0); assert.equal(other.notice, undefined); assert.deepEqual([await status(again), await status(other)], ['pending', 'pending'], 'one of another kind is another piece')
  // Agreed to already and not handed in: a changed text of the same thing needs a yes of its own, and the old yes counts for nothing any more (A03).
  await bea.approve(again.intent_id); const third = await prepare({}); assert.equal(third.superseded_confirmations, 1); assert.equal(await status(again), 'cancelled'); assert.match(third.notice, /本人确认过的前一份已由这一份代替/)
  await bea.approve(third.intent_id); const named = await prepare({ title: '换一个标题', replaces_intent_id: third.intent_id }); assert.equal(await status(third), 'cancelled', 'the same when the agent names it'); assert.match(named.notice, /本人确认过的前一份已由这一份代替/)
  await bea.approve(named.intent_id); assert.equal((await bea.call('commit_share', { intent_id: named.intent_id })).status, 'submitted')
  // One that waits can be replaced by name, whatever its title and kind.
  const moved = await prepare({ title: '又一个标题', replaces_intent_id: other.intent_id }); assert.equal(moved.superseded_confirmations, 1); assert.equal(await status(other), 'cancelled'); assert.match(moved.notice, /前一份预览已由这一份替换/)
})

// ── What is missing, and who ────────────────────────────────────────────────────────────────

test('while something required is missing there is no address to confirm on: all of it is named at once, and nothing is stored or replaced', async () => {
  await w.join('cleo', 'studio'); const cleo = await at('cleo'), whole = await cleo.call('prepare_share', share('skill', { title: '齐全的一份' })), stored = async () => (await w.sql('SELECT count(*)::int AS n FROM confirmations'))[0].n, before = await stored()
  const { outputs: _, ...payload } = complete.skill.payload
  for (const [over, field] of [[{ details: {} }, 'details.input_schema'], [{ payload }, 'payload.outputs'], [{ applicability: { ...applicability, languages: [] } }, 'applicability.languages'], [{ payload: { ...complete.skill.payload, steps: '待补' } }, 'payload.steps']] as [Obj, string][]) {
    const e = await rejects(cleo.call('prepare_share', share('skill', { title: '齐全的一份', ...over })), 'INVALID'); assert.match(e.message, /内容还不完整，没有保存。/); assert.ok((e.details!['missing'] as Obj[]).some((m) => m['field'] === field), field); assert.ok(e.details!['fields']); assert.doesNotMatch(JSON.stringify(e.details), /confirm/)
  }
  const part = await rejects(cleo.call('prepare_share', share('knowledge', { payload: { ...complete.knowledge.payload, valid_from: '2026-12-10T08:00:00' } })), 'INVALID'); assert.deepEqual(part.details!['missing'], [{ field: 'payload.valid_from', rule: 'time_zone_required' }])
  assert.equal(await stored(), before); assert.equal(await status(whole), 'pending', 'the complete one still waits')
  await rejects(cleo.call('propose_change', { baseline_ref: 'skill@1', payload, details: complete.skill.details, counterexample: { input: '竖屏双语', expected: '不报重叠', observed: '报了重叠' }, expected_change: '并排不算重叠', rollback_when: '并排又被误报', regression_refs: ['failure@1'], rollback_ref: 'skill@1' }), 'INVALID'); assert.equal(await stored(), before)
})

test('the number that stands for a source says that nobody checked it, on the page and to the agent', async () => {
  await w.join('dora', 'studio'); const dora = await at('dora'), c = await dora.call('prepare_share', share('knowledge', { title: '有来源的事实' })), path = new URL(c.confirm_url).pathname
  assert.match(words(await page('dora', path)), /来源的校验值（没有人核对过）/); assert.match(await english('dora', path), /Checksum of the source \(nobody has checked it\)/)
  assert.match(JSON.stringify((await dora.call('prepare_share', { kind: 'knowledge' })).fields), /nobody checks it/)
})

test('an owner who is alone learns before the yes that somebody else has to approve, with the address to invite, and nothing says that all is done', async () => {
  await w.person('eli'); const org = (await (await w.connect('eli')).confirmed('create_org', { name: '一个人的小组' })).org_id, own = { ...share('skill', { title: '只有我一个人' }), license_id: 'org-internal', export_allowed: false, origin: undefined }
  const ALONE = /还没有第二位维护人/, INVITE = /https:\/\/a2a\.test\/do\/invite/, fixed = await w.connect('eli', 'other', { singleOrg: org }), c = await fixed.call('prepare_share', own)
  assert.match(c.notice, INVITE); assert.match(c.next, /在那里确认就提交了。/); assert.doesNotMatch(c.next, /不用再做别的/); assert.match(c.preview.second_maintainer, ALONE)
  const path = new URL(c.confirm_url).pathname, asked = await page('eli', path); assert.match(words(asked), ALONE); assert.match(main(asked), /href="\/do\/invite\/[^"]+"|\/do\/invite/); assert.ok(main(asked).indexOf('第二位维护人') < main(asked).indexOf('name="decision"')); const en = await english('eli', path); assert.match(en, /no second maintainer/); assert.doesNotMatch(en.replace(/只有我一个人|一个人的小组/g, ''), /还没有/)
  const done = await press('eli', asked, 'decision', 'approve'); assert.match(words(done), /要由另一位维护人处理/); assert.doesNotMatch(words(done), /不用再做别的/)
  // Through the Companion the agent hears the same. Once there is a second one, nobody hears it any more.
  const by = await at('eli', 'claude_code', org), again = await by.call('prepare_share', { ...own, title: '第二份' }); assert.match(again.notice, INVITE); await w.join('fred', org, ['member', 'maintainer'])
  const later = await by.call('prepare_share', { ...own, title: '第三份' }); assert.equal(later.notice, undefined); assert.equal(later.preview.second_maintainer, undefined); assert.match((await fixed.call('prepare_share', { ...own, title: '第四份' })).next, /不用再做别的/)
})

// ── What became of it ───────────────────────────────────────────────────────────────────────

/** Submitted and decided. Returns the call that submitted it, to be repeated as clients do it: with the same key. */
async function decided(who: Session, input: Obj, how: (id: string) => Promise<unknown>): Promise<{ id: string; again: () => Promise<Obj> }> {
  const p = await who.call('prepare_share', input); await who.approve(p.intent_id)
  const again = () => who.call('commit_share', { intent_id: p.intent_id }, { idempotencyKey: `key-${p.intent_id}` }), first = await again(); assert.equal(first['status'], 'submitted'); await how(first['submission_id'])
  return { id: first['submission_id'], again }
}
const send = (keeper: Session, decision: 'return' | 'reject', reason: string) => (id: string) => keeper.call('resolve_submission', { submission_id: id, expected_version: 1, decision, reason })

test('commit_share called again later says what became of the proposal and why, also with the key of the first call', async () => {
  await w.join('gina', 'studio'); const gina = await at('gina'), mei = await at('mei', 'claude_code'), one = (title: string) => share('skill', { title }), rest = ({ status: _, notice: __, next: ___, reason: ____, ref: _____, corrected_kind: ______, ...x }: Obj) => x
  const back = await decided(gina, one('会被退回'), send(mei, 'return', '请补上竖屏的例子')), r = await back.again(); assert.deepEqual([r['status'], r['reason']], ['returned', '请补上竖屏的例子']); assert.match(r['notice'], /已退回.*\/do\/proposal\/sub_/); assert.match(r['next'], /再调用 prepare_share/); assert.deepEqual(rest(await back.again()), rest(r))
  const no = await (await decided(gina, one('会被拒绝'), send(mei, 'reject', '已有同样的方法'))).again(); assert.deepEqual([no['status'], no['reason'], no['next']], ['rejected', '已有同样的方法', undefined]); assert.match(no['notice'], /没有被采纳，内容已删除/)
  let ref = ''; const yes = await decided(gina, one('会被接受'), async (id) => { ref = (await accept(mei, id)).ref }), taken = await yes.again(); assert.deepEqual([taken['status'], taken['ref']], ['accepted', ref]); assert.match(taken['notice'], /已接受，还没有批准/)
  await w.sql(`UPDATE asset_versions SET status='verified', verified_at=$2 WHERE asset_id||'@'||revision=$1`, [ref, w.clock]); assert.deepEqual([(await yes.again())['status'], (await yes.again())['ref']], ['approved', ref])
  const gone = await (await decided(gina, one('会被撤回'), (id) => gina.call('withdraw_submission', { submission_id: id }))).again(); assert.equal(gone['status'], 'withdrawn'); assert.match(gone['notice'], /已撤回/)
  assert.equal((await w.sql(`SELECT count(*)::int AS n FROM submissions WHERE submitter_id='user_gina'`))[0].n, 4, 'nothing was submitted again')
})

test('on /do a person finds what became of their own proposals: sent back first with the reason, then what was decided lately, and nobody else sees it', async () => {
  await w.join('hugo', 'studio'); const hugo = await at('hugo'), mei = await at('mei', 'claude_code'), all = (p: string) => p.replace(/<h1>[^]*?<\/h1>/, ''), later = (p: string) => /你的提案后来怎样[\s\S]*?(?=<h2>|<details>|$)/.exec(p)?.[0] ?? ''
  assert.equal(later(main(await page('hugo', '/do'))), '')
  const old = await decided(hugo, share('skill', { title: '很久以前拒绝的' }), send(mei, 'reject', '旧的理由')); await w.sql(`UPDATE submissions SET resolved_at=resolved_at-interval '8 days' WHERE submission_id=$1`, [old.id])
  const back = await decided(hugo, share('skill', { title: '竖屏字幕' }), send(mei, 'return', '请补上竖屏的例子')); await w.sql(`UPDATE submissions SET submitted_at=submitted_at-interval '10 days', resolved_at=resolved_at-interval '10 days' WHERE submission_id=$1`, [back.id])
  const no = await decided(hugo, share('skill', { title: '重复的方法' }), send(mei, 'reject', '组织里已有同样的方法')), yes = await decided(hugo, share('skill', { title: '片尾检查' }), (id) => accept(mei, id, { reason: '写得清楚' }))
  const shown = all(main(await page('hugo', '/do'))), order = [back.id, no.id].map((id) => shown.indexOf(`/do/proposal/${id}`)); assert.ok(order.every((n) => n > 0), shown); assert.ok(order[0]! < order[1]!); assert.ok(!shown.includes(old.id))
  // What came back is theirs to do, and the one green button; what is settled only stands further down.
  assert.match(shown, new RegExp(`现在要做[^]*<a class="button" href="/do/proposal/${back.id}">看看要改什么<`)); assert.ok(!later(shown).includes(back.id) && later(shown).includes(no.id))
  // Accepted, it still waits for others, so it stands in that list and not in both.
  assert.ok(!later(shown).includes(yes.id)); assert.match(main(await page('hugo', '/do')), /你提交的，等别人处理[\s\S]*片尾检查[\s\S]*你的提案后来怎样/)
  for (const x of ['竖屏字幕', '已退回', '请补上竖屏的例子', '2026年12月24日 提交的技能', '没有被采纳', '组织里已有同样的方法']) assert.ok(shown.includes(x), x)
  const en = await english('hugo', '/do'); assert.match(en, /What became of your proposals/); assert.match(en, /Sent back\. You can improve it/); assert.match(en, /Skill submitted on 24 December 2026/); assert.match(en, /Not taken\./)
  assert.doesNotMatch(main(await page('hugo', '/do')), /现在没有等你处理的事/, 'one that was sent back waits for them')
  for (const other of ['gina', 'mei']) assert.ok(!main(await page(other, '/do')).includes(back.id), other)
  // The notice leads there. Sent again, the old one is done with.
  await w.sql(`DELETE FROM attention_told WHERE user_id='user_hugo'`); const news = (await hugo.call('search_assets', { query: '字幕' })).attention; assert.match(news.message, /你分享的内容有了结果/); assert.ok(news.message.endsWith(`可以在这里查看：https://a2a.test/do/proposal/${no.id}`), 'that one was taken is no reason to speak beside other work')
  await submit(hugo, share('skill', { title: '竖屏字幕' })); assert.ok(!all(main(await page('hugo', '/do'))).includes(back.id))
})

test('one decision that came leads right to it', async () => {
  await w.join('ida', 'studio'); const ida = await at('ida'), { id } = await decided(ida, share('skill', { title: '只有这一份' }), send(await at('mei', 'claude_code'), 'return', '请写得更短'))
  assert.match((await ida.call('search_assets', { query: '字幕' })).attention.message, new RegExp(`可以在这里查看：https://a2a\\.test/do/proposal/${id}$`))
})

// ── An organization that ends ───────────────────────────────────────────────────────────────

test('an organization that is being closed says so with the date wherever its name heads a page, and tells owners how to stop it', async () => {
  await w.person('jan'); const org = (await (await w.connect('jan')).confirmed('create_org', { name: '要关的小组' })).org_id; await w.join('kai', org)
  const jan = await at('jan', 'claude_code', org), kai = await at('kai', 'claude_code', org), sent = await submit(kai, { ...share('skill', { title: '收尾方法' }), license_id: 'org-internal', export_allowed: false, origin: undefined }), { question_id } = await kai.confirmed('leave_question', { task_kind: 'end_card', text: '虚构问题：片尾怎么检查？' })
  const paths: [string, string][] = [['jan', '/do'], ['jan', `/do/invite/${org}`], ['jan', `/do/people/${org}`], ['jan', `/do/licenses/${org}`], ['jan', `/do/exports/${org}`], ['jan', `/do/proposal/${sent.submission_id}`], ['jan', `/do/question/${question_id}`], ['kai', `/do/question/${question_id}`], ['kai', '/do'], ['kai', `/do/proposal/${sent.submission_id}`], ['kai', `/do/leave/${org}`], ['jan', '/connections'], ['kai', '/connections']]
  const CLOSING = /这个组织正在注销。成员可以查看内容到 2027年1月23日/, HOW = /取消注销…/
  for (const [who, path] of paths) assert.doesNotMatch(words(await page(who, path)), /正在注销/, path)
  await jan.confirmed('request_org_closure', { keep_days: 30, backups: 'expire_normally' })
  for (const [who, path] of paths) { const text = words(await page(who, path)); assert.match(text, CLOSING, `${who} ${path}`); (who === 'jan' ? assert.match : assert.doesNotMatch)(text, HOW, `${who} ${path}`) }
  assert.match(await english('jan', '/do'), /This organization is being closed\. Members can read its content until 23 January 2027/); assert.match(await english('jan', '/connections'), /Cancel closing…/)
  await jan.call('cancel_org_closure'); for (const [who, path] of paths) assert.doesNotMatch(words(await page(who, path)), /正在注销/, path)
})

// ── The next one ────────────────────────────────────────────────────────────────────────────

test('after a decision, a check or an approval the page offers the next one that waits, and never all at once', async () => {
  await w.person('nora'); const org = (await (await w.connect('nora')).confirmed('create_org', { name: '有很多事的小组' })).org_id; await w.join('omar', org); await w.join('pia', org, ['member', 'maintainer'])
  const omar = await at('omar', 'claude_code', org), into = (title: string) => submit(omar, { ...share('skill', { title }), license_id: 'org-internal', export_allowed: false, origin: undefined }).finally(() => w.advance(1))          // one after the other, so that their order is known
  const a = await into('第一份'), b = await into('第二份'), c = await into('第三份'), NEXT = /继续处理下一项/
  const open = await page('nora', `/do/proposal/${a.submission_id}`); assert.doesNotMatch(words(open), NEXT, 'one thing at a time')
  const back = await press('nora', open, 'decision', 'return', { reason: '请补上例子' }); assert.match(words(back), /继续处理下一项（还有 2 项）/); assert.match(back.text, /<nav[^>]*><a href="\/do">/, 'where the others are'); assert.match(main(back), new RegExp(`href="/do/proposal/${b.submission_id}"`)); assert.doesNotMatch(main(back), new RegExp(`/do/proposal/${c.submission_id}|全部批准`)); assert.doesNotMatch(words(await page('omar', `/do/proposal/${a.submission_id}`)), NEXT)
  // Accepted: they go on to its check. When that is done and approved, the next one is offered.
  const accepted = await press('nora', await page('nora', `/do/proposal/${b.submission_id}`), 'decision', 'accept', { reason: '清楚' }); assert.match(words(accepted), /你的检查/); assert.doesNotMatch(words(accepted), NEXT)
  const both = await press('nora', accepted, 'step', 'both', { ...MET, verdict: 'pass', blind: 'yes', holdout: 'yes', sample: '第二份的例子', reasons: '试过，都对。' }); assert.match(words(both), /已登记检查并批准/); assert.match(words(both), /继续处理下一项（还有 1 项）/); assert.match(main(both), new RegExp(`href="/do/proposal/${c.submission_id}"`))
  // Only a check, after which nothing is left for them to do there.
  const third = await press('nora', await page('nora', `/do/proposal/${c.submission_id}`), 'decision', 'accept', { reason: '清楚' }), look = await press('nora', third, 'step', 'review', { ...MET, verdict: 'fail', sample: '第三份的例子', reasons: '有一步写错了。' }), d = await into('第四份')
  const judged = await press('nora', look, 'step', 'confirm'); assert.match(words(judged), /继续处理下一项（还有 1 项）/); assert.match(main(judged), new RegExp(`href="/do/proposal/${d.submission_id}"`))
  assert.match(await english('nora', new URL(judged.url).pathname), /Go on to the next one \(1 waits\)/)
})

// ── Several people ──────────────────────────────────────────────────────────────────────────

test('several addresses are invited at once: one page shows each, a bad one is named with the reason and holds back no other', async () => {
  await w.person('quin'); const org = (await (await w.connect('quin')).confirmed('create_org', { name: '新的小组' })).org_id; 
  const count = async () => (await w.sql(`SELECT count(*)::int AS n FROM invitations WHERE org_id=$1 AND status='pending'`, [org]))[0].n, ask = async (email: string) => press('quin', await page('quin', `/do/invite/${org}`), 'step', 'invite', { email, level: 'member', days: '7' })
  const check = await ask('tom@demo.invalid\nrosa@，uma@demo.invalid; not-an-address\n TOM@demo.invalid'), text = words(check)
  assert.equal(await count(), 0); for (const x of ['tom@demo.invalid', 'uma@demo.invalid']) assert.equal(text.split(x).length - 1, 1, x)
  assert.match(text, /这些没有准备/); assert.match(text, /rosa@：请核对对方的邮箱/); assert.match(text, /not-an-address：请核对对方的邮箱/); assert.match(text, /确认邀请这 2 位/)
  const done = await press('quin', check, 'step', 'confirm'); assert.equal(await count(), 2); assert.equal([...main(done).matchAll(/href="mailto:([^?"]+)/g)].map((m) => m[1]).sort().join(), 'tom@demo.invalid,uma@demo.invalid')
  // A second tap makes no more. All of them bad: nothing to look over. One alone goes as before.
  await press('quin', check, 'step', 'confirm'); assert.equal(await count(), 2)
  await assert.rejects(ask('rosa@, not-an-address')); const one = await ask('vera@demo.invalid'); assert.match(words(one), /确认邀请/); assert.doesNotMatch(words(one), /这些没有准备|这 1 位/); await press('quin', one, 'step', 'confirm'); assert.equal(await count(), 3)
})

// ── Said where it is read ───────────────────────────────────────────────────────────────────

test('after a decision or a check the top of the page says that it is done and leads to the next one', async () => {
  await w.person('rosa'); const org = (await (await w.connect('rosa')).confirmed('create_org', { name: '回执小组' })).org_id; await w.join('sven', org)
  const sven = await at('sven', 'claude_code', org), into = (title: string) => submit(sven, { ...share('skill', { title }), license_id: 'org-internal', export_allowed: false, origin: undefined }).finally(() => w.advance(1)), [a, b, c, d] = [await into('一'), await into('二'), await into('三'), await into('四')], top = (p: Page, next: string) => { const x = main(p), at_ = x.indexOf('role="status"'); assert.ok(at_ > 0 && at_ < x.indexOf('<dl>'), 'above the content'); const box = x.slice(at_, x.indexOf('<dl>')); assert.ok(box.includes(`class="button" href="${next}"`), box); return /<h1>([^]*?)<\/h1>/.exec(x)![1] + box }
  const open = (x: Obj) => page('rosa', `/do/proposal/${x['submission_id']}`)
  assert.match(top(await press('rosa', await open(a!), 'decision', 'return', { reason: '请补上例子' }), `/do/proposal/${b!.submission_id}`), /已退回/); assert.match(top(await press('rosa', await open(b!), 'decision', 'reject', { reason: '已有同样的' }), `/do/proposal/${c!.submission_id}`), /已拒绝[^]*内容已经删除/)
  const look = await press('rosa', await press('rosa', await open(c!), 'decision', 'accept', { reason: '清楚' }), 'step', 'review', { ...MET, verdict: 'fail', sample: '第三份的例子', reasons: '有一步写错了。' }), judged = await press('rosa', look, 'step', 'confirm')
  assert.match(top(judged, `/do/proposal/${d!.submission_id}`), /你的检查已经登记/); assert.doesNotMatch(words(judged), /没有同时批准/); assert.equal([...main(judged).matchAll(/继续处理下一项/g)].length, 1)
  assert.match(await english('rosa', new URL(judged.url).pathname), /Your check is recorded/); assert.doesNotMatch(main(await open(a!)), /role="status"/, 'opened again later it is an ordinary page'); assert.doesNotMatch(main(await page('sven', `/do/proposal/${a!.submission_id}/done`)), /role="status"/)
})

test('an owner who is alone is not told that nothing waits, and sees which maintainers were invited already', async () => {
  await w.person('theo'); const org = (await (await w.connect('theo')).confirmed('create_org', { name: '还是一个人' })).org_id, theo = await at('theo', 'claude_code', org); assert.match(words(await page('theo', '/do')), /现在没有等你处理的事/)
  await submit(theo, { ...share('skill', { title: '我的方法' }), license_id: 'org-internal', export_allowed: false, origin: undefined }); const before = words(await page('theo', '/do')); assert.doesNotMatch(before, /现在没有等你处理的事/); assert.match(before, /还没有第二位维护人/); assert.doesNotMatch(before, /已邀请/)
  for (const [email, permissions] of [['kai@demo.invalid', ['member', 'maintainer']], ['lea@demo.invalid', ['member', 'maintainer', 'owner']], ['max@demo.invalid', ['member']]]) await theo.confirmed('invite_member', { email, permissions })
  assert.match(words(await page('theo', '/do')), /已邀请 2 位维护人，等对方加入/); assert.match(await english('theo', '/do'), /2 maintainers are invited and have not joined yet/); w.advance(40 * 24 * 60); assert.doesNotMatch(words(await page('theo', '/do')), /已邀请/, 'an invitation that ran out is none'); w.advance(-40 * 24 * 60)
})

test('a proposal that was sent back says how to take it off the list, and that works', async () => {
  await w.join('uma', 'studio'); const uma = await at('uma'), { id } = await decided(uma, share('skill', { title: '旧标题' }), send(await at('mei', 'claude_code'), 'return', '标题请改清楚')), own = await page('uma', `/do/proposal/${id}`)
  assert.match(words(own), /已经用别的标题重新提交，或者不想再改了[\s\S]*撤回这份提案/); assert.doesNotMatch(words(await page('mei', `/do/proposal/${id}`)), /不想再改了/); assert.match(await english('uma', `/do/proposal/${id}`), /Withdraw this proposal/)
  assert.match(main(await page('uma', '/do')), new RegExp(id)); await uma.call('withdraw_submission', { submission_id: id }); assert.doesNotMatch(main(await page('uma', '/do')), new RegExp(id)); assert.doesNotMatch(words(await page('uma', `/do/proposal/${id}`)), /不想再改了/)
})
