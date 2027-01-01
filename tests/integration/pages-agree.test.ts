/**
 * The pages under /do say the same as the conversation: what a person decides themselves, from which day something holds, and what a report is about.
 * Each of these failed before it was repaired.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Browser } from '#service/testing.ts'
import { startTestService } from '#service/testing.ts'
import { submit } from './assets-fixtures.ts'
import { main, press, read, readerOf } from './every-page.kit.ts'
import { agreed, ann, changed, DAY, fact, fresh, keep, kim, lin, mei, not, row, usable, use, w, type Obj } from './yes.kit.ts'

w.env.orgLearning = 'on'
type Lang = 'zh' | 'en'
const BOTH: Lang[] = ['zh', 'en']
const clean = async (): Promise<void> => { await fresh(); await w.sql(`DELETE FROM submissions WHERE status='submitted'`) }
const text = (html: string): string => read(html.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ')
/** What stands on a page without opening anything, and what is folded. */
const inView = (html: string): string => text(html.replace(/<details[\s\S]*?<\/details>/g, ' ')), folded = (html: string): string => text([...html.matchAll(/<details[\s\S]*?<\/details>/g)].join(' '))
const green = (html: string): number => [...html.replace(/<details[\s\S]*?<\/details>/g, '').matchAll(/<button(?![^>]*(?:plain|hidden))[^>]*>|class="button"/g)].length
const as = async (who: string, lang: Lang, run: (b: Browser) => Promise<void>): Promise<void> => { const s = await startTestService(w); try { await run(await readerOf(s, lang)(who as never)) } finally { await s.close() } }
const open = async (b: Browser, url: string): Promise<string> => { const p = await b.open(url); assert.equal(p.status, 200, url); return main(p) }
const from = (p: Obj, d: number): Obj => ({ ...p, payload: { ...p['payload'], valid_from: `${new Date(w.env.now().getTime() + d * DAY * 60_000).toISOString().slice(0, 10)}T00:00:00+08:00` } })
const plan = (q: Obj, ref: string, says: string): Obj => { const { stops_base: _, ...p } = changed(q, ref, says); return from(p, 5) }
const section = (html: string, heading: RegExp): string => html.split('<h2>').find((x) => heading.test(x)) ?? ''
const OTHERS = /^(你提交的，等别人处理|Yours, waiting for somebody else)/
/** A rule of one's own, and another one against it that was handed in on a page. */
const against = async (s: typeof ann, more: Obj = {}): Promise<{ id: string; old: string; title: string }> => {
  await agreed(); const q = { ...fact(), ...more }, old = (await keep(s, q))['ref']; await not()
  const title = `${q['title']} 新`, x = await s.call('prepare_share', { ...q, title, details: { ...q['details'], statement: '加急费 80 元' } }); await s.approve(x.intent_id)
  const r = await s.call('commit_share', { intent_id: x.intent_id }); return { id: r.submission_id, old: q['title'], title }
}

test('a rule of one\'s own against another one of theirs is theirs to decide on the page as well, for the reason that the list gives', async () => {
  await clean(); const { id, old, title } = await against(ann), item = (await ann.call('list_waiting', { limit: 50 })).items.find((x: Obj) => x['ref'] === id)
  assert.deepEqual([item.group, item.duty, item.why], ['decide', 'yours', `和你维护的“${old}”说法不同，只能留一份`])
  for (const lang of BOTH) await as('ann', lang, async (b) => {
    const page = await open(b, '/do'), top = section(page, /^(现在要做|Do this now)/); assert.match(top, new RegExp(`href="/do/proposal/${id}"`)); assert.match(text(top), new RegExp(title)); assert.equal(green(page), 1)
    assert.ok(text(top).includes(lang === 'zh' ? item.why : `It does not agree with “${old}”, which you look after. Only one of the two can stay`), text(top)); assert.ok(!section(page, OTHERS).includes(id))
    assert.match(await open(b, '/do/all/studio'), new RegExp(`class="go" href="/do/proposal/${id}"`)); assert.match(await open(b, `/do/proposal/${id}`), /value="start"/)
  })
  await agreed()
})
test('after one thing was decided the next one is that rule, and it is not called a proposal to accept or send back', async () => {
  await clean(); await w.sql(`UPDATE asset_versions SET status='suspended' WHERE status='candidate'`); const { id, old } = await against(ann); await agreed(); const sent = await submit(lin, { ...fact(), review_first: true })
  await as('ann', 'zh', async (b) => {
    const p = await b.open(`/do/proposal/${sent['submission_id']}`), done = text(main(await press(b, p, 'return', { reason: '请写清楚来源' }))); assert.match(done, /还有 1 项/); assert.ok(done.includes(`和你维护的“${old}”说法不同，只能留一份`), done); assert.doesNotMatch(done, /接受或退回/)
    assert.match((await b.open(`/do/proposal/${sent['submission_id']}/done`)).text, new RegExp(`/do/proposal/${id}`))
  })
})
test('whoever owns an organization alone is not sent to find a second maintainer for what they decide themselves, and still is for the rest', async () => {
  await clean(); await w.sql(`UPDATE orgs SET use_first=true WHERE id='guild'`); const own = await w.connect('lin', 'other', { singleOrg: 'guild' }), license_id = (await w.sql(`SELECT license_id FROM licenses WHERE org_id='guild' LIMIT 1`))[0]!['license_id']
  const { id } = await against(own, { license_id }); await w.sql(`DELETE FROM attention_told`)
  for (const lang of BOTH) await as('lin', lang, async (b) => { const page = await open(b, '/do/all/guild'); assert.doesNotMatch(page, /\/do\/invite\/guild|第二位维护人|no second maintainer/); assert.match(page, new RegExp(`/do/proposal/${id}`)) })
  const news = (await w.connect('lin', 'other', { singleOrg: 'guild' }).then((s) => s.call('whoami', {}))).attention; assert.equal(news?.own_waiting, undefined, JSON.stringify(news))
  await agreed(); const again = await w.connect('lin', 'other', { singleOrg: 'guild' }), x = await again.call('prepare_share', { ...fact(), license_id, review_first: true }); if (x.status === 'yes_in_chat') await again.call('commit_share', { intent_id: x.intent_id, digest: x.digest, person_said_yes: true }); else { await again.approve(x.intent_id); await again.call('commit_share', { intent_id: x.intent_id }) }
  await as('lin', 'zh', async (b) => { const page = await open(b, '/do/all/guild'), rest = section(page, OTHERS); assert.match(rest, /第二位维护人/); assert.ok(!rest.includes(id)) })
  await agreed()
})
test('the page of a version that starts later says from which day, and what holds until then, and never that it can be used now', async () => {
  await clean(); const q = fact(), a = await keep(ann, q), b = await keep(ann, plan(q, a['ref'], '加急费 60 元')), c = await keep(ann, from(fact(), 5))
  const SAYS = { zh: [/从 \S+ 00:00（北京时间）\s*起生效。在那以前，继续用旧的。/, /从 \S+ 00:00（北京时间）\s*起生效。在那以前，还不能用。/], en: [/In force from \S+ 00:00 \(UTC\+8\)\. Until then the old one goes on\./, /In force from \S+ 00:00 \(UTC\+8\)\. Until then it cannot be used\./] }
  for (const lang of BOTH) for (const who of ['ann', 'mei', 'kim']) await as(who, lang, async (r) => {
    for (const [n, v] of [b, c].entries()) { const page = await open(r, `/do/version/${v['ref']}`); assert.match(inView(page), SAYS[lang][n]!); assert.doesNotMatch(text(page), /现在就能用它|can use it now/); assert.equal(green(page), 0) }
    assert.match(inView(await open(r, `/do/version/${a['ref']}`)), /同事现在就能用它|Colleagues can use it now/)
  })
  // The one before is held: then there is none to go on with.
  await w.sql(`UPDATE asset_versions SET held_at=$2 WHERE asset_id||'@'||revision=$1`, [a['ref'], w.env.now()]); await as('kim', 'zh', async (r) => assert.match(inView(await open(r, `/do/version/${b['ref']}`)), SAYS.zh[1]!))
  w.advance(6 * DAY); try { await agreed(); await as('ann', 'zh', async (r) => { const page = await open(r, `/do/version/${b['ref']}`); assert.match(inView(page), /同事现在就能用它/); assert.match(folded(page), /撤回这个方法/) }) } finally { w.advance(-6 * DAY) }
})
test('a plan is called off with one button, and what holds today goes on', async () => {
  await clean(); const q = fact(), a = await keep(ann, q), b = await keep(ann, plan(q, a['ref'], '加急费 60 元')), c = await keep(ann, from(fact(), 5))
  for (const lang of BOTH) await as('ann', lang, async (r) => { for (const v of [b, c]) { const page = await open(r, `/do/version/${v['ref']}`), f = folded(page); assert.match(f, /取消这次安排|Call off this plan/); assert.doesNotMatch(text(page), /恢复旧版|用回上一个版本|撤回这个方法|所有人都不能再用|bring the earlier one back|use the version before it again|Take this method back|nobody can use it/); assert.equal(f.match(/确定取消|Yes, call it off/g)?.length, 1) } })
  await as('ann', 'zh', async (r) => {
    const page = await r.open(`/do/version/${b['ref']}`), done = text(main(await press(r, page, 'call_off'))); assert.match(done, /现在用的继续用/); assert.doesNotMatch(done, /旧版本|不会再用到它/)
    const none = text(main(await press(r, await r.open(`/do/version/${c['ref']}`), 'call_off'))); assert.doesNotMatch(none, /现在用的继续用|不会再用到它/)
  })
  assert.deepEqual([(await row(a['ref']))['status'], (await row(b['ref']))['status'], (await row(c['ref']))['status'], await usable(kim, a['ref'])], ['verified', 'suspended', 'suspended', true])
  w.advance(6 * DAY); try { await agreed(); assert.equal(await usable(kim, a['ref']), true) } finally { w.advance(-6 * DAY) }
})
test('a plan whose day has come since the page was opened is not stopped by calling it off', async () => {
  await clean(); const soon = fact(), c = await keep(ann, { ...soon, payload: { ...soon['payload'], valid_from: new Date(w.env.now().getTime() + 10 * 60_000).toISOString() } }); await as('ann', 'zh', async (r) => {
    const page = await r.open(`/do/version/${c['ref']}`); w.advance(20); try { assert.equal((await press(r, page, 'call_off')).status, 409); assert.equal((await row(c['ref']))['status'], 'verified') } finally { w.advance(-20) }
  })
})
test('an approved plan says so too, also right after the approval and after a choice between two', async () => {
  await clean(); const c = await keep(ann, from(fact(), 5)); await w.sql(`UPDATE asset_versions SET first_use_at=NULL, confirmed_by=NULL WHERE asset_id||'@'||revision=$1`, [c['ref']])
  for (const lang of BOTH) await as('ann', lang, async (r) => { const page = inView(await open(r, `/do/version/${c['ref']}`)); assert.match(page, /在那以前，还不能用|Until then it cannot be used/); assert.doesNotMatch(page, /可以怎么做|What helps/) })
  const q = fact(), a = await keep(ann, q); await agreed(); const other = await keep(lin, from({ ...q, title: '另一种口径', details: { ...q['details'], statement: '加急费 90 元' } }, 5)), done = await (await w.session('ann', 'claude_code', 'studio')).call('resolve_submission', { submission_id: other['submission_id'], expected_version: 1, decision: 'accept', reason: '先收下' }) as Obj
  await as('ann', 'zh', async (r) => { const p = await r.open(`/do/report/${done['conflicts'][0].issue_ids[0]}`), said = text(main(await press(r, p, 'keep', { keep: done['ref'] }))); assert.match(said, /在那以前，还不能用/); assert.doesNotMatch(said, /还差什么/) }); void a
})
test('a contradiction stands on the list in words, and so does every other report that the service makes itself', async () => {
  await clean(); const q = fact(); await keep(ann, q); const s = await keep(lin, { ...q, title: '另一种口径', details: { ...q['details'], statement: '加急费 90 元' } }), done = await (await w.session('ann', 'claude_code', 'studio')).call('resolve_submission', { submission_id: s['submission_id'], expected_version: 1, decision: 'accept', reason: '先收下' }) as Obj
  const used = await keep(ann, fact()); for (const code of ['said_to_be_wrong', 'key_regression']) await w.sql(`INSERT INTO issues(org_id,issue_id,target_type,target_id,target_rev,issue_type,trait,severity,occurrences,created_at,updated_at) VALUES ('studio',$1,'asset',$2,1,$1,'','normal',1,$3,$3)`, [code, used['ref'].split('@')[0], w.env.now()])
  for (const lang of BOTH) await as('ann', lang, async (b) => {
    const page = text(await open(b, '/do/all/studio')); assert.match(page, lang === 'zh' ? /两份说法不一样，留哪一份？/ : /Two of them disagree\. Which one stays\?/); assert.match(page, lang === 'zh' ? /有同事说这条不对/ : /A colleague says that this is wrong/); assert.doesNotMatch(page, /conflict|said_to_be_wrong|key_regression/)
  }); void [done, use, mei]
})
test('the page where one of two is chosen says of one that starts later from which day it holds, and never that it takes effect at once', async () => {
  await clean(); const q = fact(); await keep(ann, q); const sent = await keep(lin, from({ ...q, title: '另一种口径', details: { ...q['details'], statement: '加急费 90 元' } }, 5)), done = await (await w.session('ann', 'claude_code', 'studio')).call('resolve_submission', { submission_id: sent['submission_id'], expected_version: 1, decision: 'accept', reason: '先收下' }) as Obj
  for (const lang of BOTH) await as('ann', lang, async (r) => { const page = inView(await open(r, `/do/report/${done['conflicts'][0].issue_ids[0]}`)); assert.match(page, lang === 'zh' ? /从 \S+ 00:00（北京时间）\s*起生效。在那以前，还不能用。/ : /In force from \S+ 00:00 \(UTC\+8\)\. Until then it cannot be used\./); assert.doesNotMatch(page, /选它，它就马上生效|If you choose it, it takes effect at once/) })
})
test('a report whose code is a word that the program itself uses opens the list all the same, with the code as it was written', async () => {
  await clean(); const ref = (await keep(ann, fact()))['ref']
  await w.sql(`INSERT INTO issues(org_id,issue_id,target_type,target_id,target_rev,issue_type,trait,severity,occurrences,created_at,updated_at) VALUES ('studio','constructor','asset',$1,1,'constructor','','normal',1,$2,$2)`, [ref.split('@')[0], w.env.now()])
  await as('ann', 'zh', async (b) => assert.match(text(await open(b, '/do/all/studio')), /constructor/))
})
test('pressing twice calls a plan off once, and the second answer says so as well', async () => {
  await clean(); const q = fact(), b = await keep(ann, plan(q, (await keep(ann, q))['ref'], '加急费 60 元')); await as('ann', 'zh', async (r) => {
    const page = await r.open(`/do/version/${b['ref']}`); for (const _ of [1, 2]) { const p = await press(r, page, 'call_off'); assert.equal(p.status, 200); assert.match(text(main(p)), /已经取消/) }
  })
})
