/**
 * E09 of reports/r5.0 replayed, its five kinds and one new variant of each: something wrong got into the organization. SCRIPT-DRIVEN, see histories.kit.ts.
 * In each, the records first show that the wrong one was found without its name being given, was followed and is in delivered work. Only then it is corrected. A test marked todo shows a fault of the product and keeps its evidence.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { about, house, kinds, price, refs, then, way, type House, type Made, type Obj } from './histories.kit.ts'

/** Somebody did real work with it: what they made says the wrong thing, and the use is on record from before anybody stopped it. */
async function wronglyMade(h: House, ref: string, says: string, by: [who: House['lin'], kind: string, piece: string][]): Promise<Made[]> {
  const made: Made[] = []; for (const [who, kind, piece] of by) made.push((await who.works(kind, piece))!)
  assert.deepEqual(made.map((m) => [m.ref, m.made]), by.map(() => [ref, says])); assert.deepEqual(await h.usedForWork(ref), by.map(([who, , piece]) => `${who.user} ${piece}`)); assert.deepEqual(await h.stoppedBy(ref), []); return made
}
/** Their own recorded work with this version, as they see it: the delivery, and what they said of it. Null: nobody looked yet, and the service does not say otherwise. */
const finished = async (who: House['lin'], ref: string): Promise<unknown[]> => (await who.call('my_affected_uses'))['uses'].filter((u: Obj) => u['ref'] === `asset:${ref}`).flatMap((u: Obj) => u['own_uses'].map((x: Obj) => [x['delivery'].delivery_id, x['looked_at']?.result ?? null]))
const hears = async (h: House, days: number, who: string): Promise<string[]> => (await h.mornings(days))[who] ?? []

const LOW = '导出时码率调到 2 Mbps', HIGH = '导出时码率用 8 Mbps', BLUR = '2 Mbps 在手机上会糊'
/** Lin means well and keeps it with one yes. Zhou and Yang deliver work made with it, and Zhou sees that it is wrong. */
async function wellMeant() {
  const h = await house(), k = 'vertical_export', p = way(k, '竖屏样片怎么导出', LOW), { ref: one } = await h.lin.yes('prepare_share', p), [z, y] = await wronglyMade(h, one, LOW, [[h.zhou, k, 'z1'], [h.yang, k, 'y1']])
  const says = () => h.zhou.call('give_feedback', { use_id: z!.use_id, outcome: 'wrong', note: '手机上糊成一片' }); return { h, k, p, one, z: z!, y: y!, says }
}
test('kind 1, a wrong method kept in good faith: whoever used it pauses it, its author corrects it, everybody who used it is reached, the next one gets the right one', async () => {
  const { h, k, p, one, z, y, says } = await wellMeant(), { lin, zhou, yang } = h; assert.equal((await says())['method_now'], 'held')
  for (const [op, input] of Object.entries({ suspend_version: { ref: one, reason: 'wrong_content', why: BLUR }, resume_held_version: { ref: one, reason: '继续用' } })) assert.equal((await zhou.raw(op, input))['code'], 'FORBIDDEN', 'a colleague says that it is wrong and decides no more')
  const xin = await h.person('xin'); assert.equal(await xin.works(k, 'x0'), null, 'nobody new is sent to it meanwhile'); const heard = kinds(await h.mornings(1)); assert.deepEqual(heard['lin'], ['held_method'], 'it reached whoever may decide')
  const { ref: two } = await lin.yes('prepare_share', then(p, one, HIGH, BLUR)); assert.deepEqual(await h.stoppedBy(one), ['lin wrong_content']); assert.deepEqual([await finished(zhou, one), await finished(yang, one)], [[['z1', null]], [['y1', null]]], 'open until each of them says so')
  const after = await h.mornings(7); assert.ok(after['zhou'] && after['yang']); assert.equal(after['lin'], undefined); const m = (await xin.works(k, 'x1'))!; assert.deepEqual([m.ref, m.made], [two, HIGH])
  await yang.looksBack(y.use_id, 'corrected'); assert.deepEqual([await finished(yang, one), await finished(zhou, one)], [[['y1', 'corrected']], [['z1', null]]], 'one says it for their own work only'); assert.equal((await zhou.raw('my_affected_uses', { use_id: y.use_id }))['code'], 'NOT_FOUND'); assert.ok(z); await h.staysHere(k); h.told('E09-1')
})
test('kind 1: one wrong method is one thing to look at for each piece of work, and one word about it', async () => {
  const { h, p, one, y, says } = await wellMeant(), { lin, yang } = h; await says(); await lin.yes('prepare_share', then(p, one, HIGH, BLUR)); const heard = await hears(h, 7, 'yang'); await yang.looksBack(y.use_id, 'corrected'); const left = await yang.call('my_affected_uses')
  assert.deepEqual([heard.length, left['to_recheck'].flatMap((u: Obj) => u['corrections'].map((c: Obj) => `${c['changed']}, answered: ${c['looked_at']}`)), (await yang.waits()).length], [1, [], 0], JSON.stringify(heard))
})
test('kind 1: a doubt that turned out to be none is not told as a correction', async () => {
  const { h, one, says } = await wellMeant(); await says(); await h.mornings(1); await h.lin.yes('resume_held_version', { ref: one, reason: '又试了两台手机，没有糊' }); assert.doesNotMatch(JSON.stringify(await h.mornings(3)), /corrected/)
})
test('kind 1: while it is paused, whoever used it reads which method it is and why, and whoever is new to it is told not to do just that', async () => {
  const { h, k, one, says } = await wellMeant(); await says(); const heard = await h.mornings(1), [line] = await h.yang.waits('stopped_use'), xin = await h.person('xin'), found = await xin.call('suggest_assets', { task_kind: k })
  assert.deepEqual([line!['title'], heard['zhou'], ['on_hold', 'stopped', 'notice'].some((f) => found[f])], ['竖屏样片怎么导出', undefined, true], one)
})
test('kind 1, variant: its author has left. The doubt reaches an owner, one press ends it, and a keeper keeps the right one', async () => {
  const { h, k, p, one, z, says } = await wellMeant(), { lin, mei, amy, zhou, yang } = h; await lin.yes('leave_org', { org_id: 'studio' }); h.gone(lin); await says(); const heard = kinds(await h.mornings(2)); assert.deepEqual(heard['mei'], ['held_method'])
  assert.equal((await mei.yes('suspend_version', { ref: one, reason: 'wrong_content', why: BLUR }))['status'], 'suspended'); const xin = await h.person('xin'), note = (await xin.call('suggest_assets', { task_kind: k }))['stopped'].items; assert.deepEqual(note.map((x: Obj) => [x['why'], x['correction']]), [[BLUR, 'none']], 'no gap without a word')
  // As a new version of what the one who left had written it would take a check and an approval by others. As a method of the keeper's own it works at once.
  const change = await amy.call('prepare_share', then(p, one, HIGH, BLUR)); assert.equal(change['works_at_once'], false); await amy.call('cancel_share', { intent_id: change['intent_id'] }); const { ref: two } = await amy.yes('prepare_share', { ...p, title: '竖屏样片导出，手机清楚', payload: { ...p['payload'], steps: HIGH } })
  assert.equal((await xin.works(k, 'x1'))!.ref, two); assert.deepEqual([await finished(zhou, one), await finished(yang, one)], [[['z1', null]], [['y1', null]]]); await zhou.looksBack(z.use_id, 'no_impact'); await h.staysHere(k); h.told('E09-1 variant')
})

const SHORT = '平台上传最长 3 分钟', LONG = '平台上传最长 5 分钟', SINCE = '平台上个月改了'
/** A fact that Amy answers for is out of date, and Lin, who does not look after it, finds out. No fingerprint of a source is asked for. */
async function outdated() {
  const h = await house(), k = 'upload_limit', p = price(k, SHORT), { ref: one } = await h.amy.yes('prepare_share', p), [z] = await wronglyMade(h, one, SHORT, [[h.zhou, k, 'z1']]); await h.mornings(1); const sub = await h.lin.yes('prepare_share', then(p, one, LONG, SINCE)); assert.equal(sub['status'], 'submitted'); return { h, k, p, one, z: z!, sub }
}
test('kind 2, out of date: a colleague finds it, whoever answers for it decides with one press, and the next one has the new value', async () => {
  const { h, k, one, sub } = await outdated(), { amy, lin, yang } = h; assert.deepEqual(kinds(await h.mornings(2)), { amy: ['proposal'] }); assert.ok(!(await lin.page(`/do/proposal/${sub['submission_id']}`)).includes('value="start"'), 'Lin cannot take it on alone'); assert.equal((await yang.works(k, 'y0'))!.made, SHORT, 'until then the old one holds')
  await amy.decides(`/do/proposal/${sub['submission_id']}`, 'start'); const m = (await yang.works(k, 'y1'))!; assert.deepEqual([m.ref, m.made], [one.replace('@1', '@2'), LONG]); await lin.works(k, 'l1'); assert.doesNotMatch(lin.passing.join(), /confirmed by whoever looks after/, 'good news is no reason to speak beside other work'); assert.equal((await lin.call('get_submission', { submission_id: sub['submission_id'] }))['status'], 'accepted', 'and Lin reads what became of it in the list'); await h.staysHere(k); h.told('E09-2')
})
test('kind 2: whoever delivered work with the outdated value hears of it, as when its keeper corrects it alone', async () => {
  const { h, one, sub } = await outdated(); assert.ok((await h.amy.page(`/do/proposal/${sub['submission_id']}`)).includes(SINCE), 'Amy reads why before she decides'); await h.amy.decides(`/do/proposal/${sub['submission_id']}`, 'start'); assert.deepEqual([(await hears(h, 7, 'zhou')).length, await finished(h.zhou, one)], [1, [['z1', null]]])
})
test('kind 2: the same where the correction is accepted, checked by somebody else and then approved. Until then the old one holds, and whoever approves reads why it ends', async () => {
  const { h, one, sub } = await outdated(), { amy, zhou } = h
  await amy.decides(`/do/proposal/${sub['submission_id']}`, 'accept', { reason: '来源属实' }); const two = one.replace('@1', '@2')
  assert.deepEqual([await h.stoppedBy(one), await finished(zhou, one), await hears(h, 2, 'zhou')], [[], [], []], 'nothing ends before it is approved'); assert.ok((await amy.page(`/do/version/${two}`)).includes(SINCE), 'Amy reads why before she approves')
  await h.checked(two, 'amy', 'mei'); assert.deepEqual([await h.stoppedBy(one), (await hears(h, 7, 'zhou')).length, await finished(zhou, one)], [['amy wrong_content'], 1, [['z1', null]]])
})
test('kind 2, variant: it ends on a day that was known from the start. Nobody gets it afterwards, and work from before is not questioned', async () => {
  const h = await house(), { amy, zhou, yang } = h, k = 'spring_fee', now = '春节档加急另收 200 元', p = price(k, now); p['details'].valid_until = new Date(+h.w.clock + 2 * 86_400_000).toISOString(); const { ref: one } = await amy.yes('prepare_share', p); await zhou.works(k, 'z1'); assert.deepEqual(await h.usedForWork(one), ['zhou z1']); await h.mornings(3)
  assert.equal(await yang.works(k, 'y1'), null); assert.ok((await zhou.call('my_affected_uses'))['uses'].every((u: Obj) => u['own_uses'].every((x: Obj) => !x['check'])), 'it was right then')
  const from = price(k, '平日加急另收 100 元'); from['payload'].valid_from = p['details'].valid_until; assert.equal((await amy.yes('prepare_share', from))['status'], 'in_use'); assert.equal((await yang.works(k, 'y2'))!.made, '平日加急另收 100 元'); await h.staysHere(k); h.told('E09-2 variant')
})
test('kind 2, variant: that it ran out is no alarm for whoever used it in time, and its keeper hears that it has to be renewed', async () => {
  const h = await house(), k = 'spring_fee', p = price(k, '春节档加急另收 200 元'); p['details'].valid_until = new Date(+h.w.clock + 2 * 86_400_000).toISOString(); const { ref } = await h.amy.yes('prepare_share', p); await h.zhou.works(k, 'z1'); const heard = await h.mornings(4); const change = then(price(k, ''), ref, '平日加急另收 100 元'), over = await h.amy.raw('prepare_share', change); assert.equal(over['code'], 'PRECONDITION'); assert.match(String(over['message']), /Ask the person until when the new one holds/); const next = await h.amy.raw('prepare_share', { ...change, details: { ...change['details'], valid_until: null } }); assert.deepEqual([heard['zhou'], heard['amy']?.length, next['code']], [undefined, 1, undefined], JSON.stringify([heard, next['message']]))
})

const FIVE = '片尾字幕停 5 秒', EIGHT = '片尾字幕停 8 秒'
/** Two keepers hold different things to be the rule. The first is in use, then the second is accepted beside it. */
async function contradicting() {
  const h = await house(), k = 'end_card', { ref: a } = await h.amy.yes('prepare_share', price(k, FIVE)), [z] = await wronglyMade(h, a, FIVE, [[h.zhou, k, 'z1']]); await h.mornings(1); const p = await h.mei.call('prepare_share', price(k, EIGHT, { title: '片尾停多久' })); assert.deepEqual([p['works_at_once'], p['preview'].contradicts], [false, [a]], 'said before anything is sent')
  await h.mei.presses(p['confirm_url']); const s = await h.mei.call('commit_share', { intent_id: p['intent_id'] }); await h.amy.decides(`/do/proposal/${s['submission_id']}`, 'accept', { reason: '两条都有道理，要定一条' }); const [c] = (await h.mei.call('get_version', { ref: a }))['conflicts']; return { h, k, a, z: z!, b: c.other.ref as string, issue: c.issue_id as string }
}
/** As through the A2A Companion, the one place where it can be decided today. */
const settles = async (x: Awaited<ReturnType<typeof contradicting>>): Promise<Obj> => { x.h.cost.presses++; return (await x.h.w.session('mei', 'claude_code', 'studio')).call('resolve_conflict', { issue_ids: [x.issue], keep_ref: x.b, reason: '以 8 秒为准' }) }
test('kind 3, two rules contradict each other: nobody is given either until a keeper decides, and then everybody gets the one that holds', async () => {
  const x = await contradicting(), { h, k, a, b } = x, seen = await h.yang.call('suggest_assets', { task_kind: k }); assert.deepEqual([refs(seen), seen['on_hold'].map((c: Obj) => c['ref'])], [[], [a]]); assert.match(seen['notice'], /do not pick a side/)
  const heard = kinds(await h.mornings(1)); assert.ok(heard['mei']?.includes('conflict') && heard['amy']?.includes('conflict')); assert.equal((await h.zhou.raw('resolve_conflict', { issue_ids: [x.issue], keep_ref: b, reason: '选一个' }))['code'], 'FORBIDDEN')
  const settled = await settles(x); assert.deepEqual([settled['suspended'], settled['usable']], [[a], true], 'the same press puts it in force'); const m = (await h.yang.works(k, 'y1'))!; assert.deepEqual([m.ref, m.made], [b, EIGHT]); assert.deepEqual(await finished(h.zhou, a), [['z1', null]]); await h.staysHere(k); h.told('E09-3')
})
test('kind 3: a keeper decides where they are, in the conversation or on the page that the list sends them to', async () => {
  const { h, a, b, issue } = await contradicting(), said = await h.mei.raw('resolve_conflict', { issue_ids: [issue], keep_ref: b, reason: '以 8 秒为准' }), page = await h.mei.page(`/do/report/${issue}`); assert.ok(!said['code'] || /name="(step|decision|keep)"/.test(page), `${said['code']}: ${said['message']}`)
  assert.ok(String(said['message']).includes(`/do/report/${issue}`), said['message']); assert.ok(page.includes(FIVE) && page.includes(EIGHT), 'both stand there in full'); assert.doesNotMatch(page, /<textarea[^>]*required/, 'one choice and one press, nothing has to be written'); await h.mei.decides(`/do/report/${issue}`, 'keep', { keep: b }); assert.match(JSON.stringify(await h.zhou.waits('stopped_use')), /The maintainer kept the other one/); assert.equal((await h.zhou.call('my_affected_uses'))['uses'][0].ref, `asset:${a}`); assert.ok(!(await h.mei.waits('conflict')).length)
})
test('kind 3: whoever delivered work by the rule that lost hears which one holds and can look at that work', async () => {
  const x = await contradicting(), { h, a, b } = x; await settles(x); await h.mornings(2); const [line] = await h.zhou.waits('stopped_use'), [u] = (await h.zhou.call('my_affected_uses'))['uses']; assert.deepEqual([line!['instead']?.ref, !!u.own_uses[0].check], [b, true], `${line!['why']} (${a})`)
})
test('kind 3, variant: two ordinary methods contradict each other. The service does not notice, a person does, and only the wrong one is paused', async () => {
  const h = await house(), { lin, yang, zhou } = h, k = 'color_order', bad = '先调肤色，再统一曝光', good = '先统一曝光，再调肤色'; const { ref: b } = await yang.yes('prepare_share', way(k, '调色顺序，老办法', good)); h.w.advance(1); const { ref: a } = await lin.yes('prepare_share', way(k, '调色顺序', bad)), [z] = await wronglyMade(h, a, bad, [[zhou, k, 'z1']]); assert.equal(z!.cards, 2, 'both were offered, side by side')
  await zhou.call('give_feedback', { use_id: z!.use_id, outcome: 'wrong', note: '肤色又变了' }); assert.equal((await zhou.works(k, 'z2'))!.made, good); const heard = kinds(await h.mornings(1)); assert.deepEqual(heard['lin'], ['held_method']); assert.equal(heard['yang'], undefined, 'nothing is wrong with theirs')
  await lin.yes('suspend_version', { ref: a, reason: 'wrong_content', why: '先调肤色会白做' }); assert.deepEqual(refs(await h.amy.call('suggest_assets', { task_kind: k })), [b]); assert.deepEqual(await finished(zhou, a), [['z1', null]]); await h.staysHere(k); h.told('E09-3 variant')
})

const TWICE = '拷两份，核对大小', ONCE = '只拷一份，省时间', LOSS = '只拷一份会丢素材'
/** Lin betters a method, and the new version is worse. Yang worked with the old one, Zhou with the new one. */
async function worse() {
  const h = await house(), k = 'footage_backup', p = way(k, '素材怎么备份', TWICE), { ref: one } = await h.lin.yes('prepare_share', p); await h.yang.works(k, 'y1'); const { ref: two } = await h.lin.yes('prepare_share', then(p, one, ONCE)), [z] = await wronglyMade(h, two, ONCE, [[h.zhou, k, 'z1']]); return { h, k, p, one, two, z: z! }
}
test('kind 4, the new version is worse: one press goes back, there is no moment without a version, and only whoever used the bad one hears', async () => {
  const { h, k, one, two, z } = await worse(), { lin, zhou } = h; assert.equal((await zhou.raw('suspend_version', { ref: two, reason: 'wrong_content', why: LOSS, go_back_to: one }))['code'], 'FORBIDDEN'); assert.equal((await lin.yes('suspend_version', { ref: two, reason: 'wrong_content', why: LOSS, go_back_to: one }))['restored'], one)
  const xin = await h.person('xin'), m = (await xin.works(k, 'x1'))!; assert.deepEqual([m.ref, m.made], [one, TWICE]); assert.deepEqual(kinds(await h.mornings(7)), { zhou: ['stopped_use'] }); const [u] = (await zhou.call('my_affected_uses'))['uses']; assert.deepEqual([u.why, u.instead.ref, await finished(zhou, two)], [LOSS, one, [['z1', null]]])
  await zhou.looksBack(z.use_id, 'corrected'); assert.deepEqual([await zhou.waits(), await h.mornings(3)], [[], {}]); await h.staysHere(k); h.told('E09-4')
})
test('kind 4, variant: somebody is in the middle of long work with the bad version. Before handing over they are stopped and given the one that holds', async () => {
  const { h, k, one, two } = await worse(), { zhou, lin } = h, going = async (ref: string) => (await zhou.call('suggest_assets', { task_kind: k, in_progress_ref: ref })); assert.equal((await going(two))['in_progress'].blocked, false); await lin.yes('suspend_version', { ref: two, reason: 'wrong_content', why: LOSS, go_back_to: one })
  const r = await going(two); assert.deepEqual([r['in_progress'].blocked, refs(r)], [true, [one]]); assert.equal((await zhou.call('get_version', { ref: one }))['payload'].steps, TWICE); assert.equal((await going(one))['in_progress'].blocked, false, 'and work with the old one just goes on'); await h.staysHere(k); h.told('E09-4 variant')
})

const COLD = '用冷水冲洗', DRY = '送去干洗，不要下水', FADES = '丝绸沾水会掉色'
/** Two delivered work by it, Xin only read it, and an owner ends it before there is anything better. */
async function spread() {
  const h = await house(), k = 'costume_wash', p = way(k, '戏服沾了血浆怎么洗', COLD), { ref: one } = await h.lin.yes('prepare_share', p), made = await wronglyMade(h, one, COLD, [[h.zhou, k, 'z1'], [h.yang, k, 'y1']]), xin = await h.person('xin'); await xin.call('get_version', { ref: one }); await h.mei.yes('suspend_version', { ref: one, reason: 'wrong_content', why: FADES }); return { h, k, p, one, z: made[0]!, y: made[1]!, xin }
}
test('kind 5, the wrong one has been used: whoever used it is told at once, nobody new does it again, and the right one comes into force through others', async () => {
  const { h, k, p, one, z, y, xin } = await spread(), { lin, mei, zhou, yang } = h, warned = async () => (await xin.call('suggest_assets', { task_kind: k }))['stopped'].items.map((x: Obj) => [x['why'], x['correction']]); assert.deepEqual(await warned(), [[FADES, 'none']]); assert.deepEqual(kinds(await h.mornings(2)), { lin: ['own_version'], yang: ['stopped_use'], zhou: ['stopped_use'] }, 'whoever wrote it, and not whoever only read it')
  const sub = await lin.yes('prepare_share', then(p, one, DRY, FADES)); assert.equal(sub['status'], 'submitted', 'what somebody else ended takes somebody else'); assert.deepEqual(await warned(), [[FADES, 'waiting']]); await zhou.looksBack(z.use_id, 'cannot_tell'); assert.deepEqual([await finished(zhou, one), await finished(yang, one)], [[['z1', 'cannot_tell']], [['y1', null]]])
  await mei.decides(`/do/proposal/${sub['submission_id']}`, 'accept', { reason: '改对了' }); const two = one.replace('@1', '@2'); await h.checked(two, 'mei', 'amy'); const heard = await h.mornings(7); assert.equal(heard['zhou']?.length, 1, 'now there is something to compare with'); const m = (await xin.works(k, 'x1'))!; assert.deepEqual([m.ref, m.made], [two, DRY])
  await yang.looksBack(y.use_id, 'corrected'); assert.deepEqual([await yang.waits(), xin.passing], [[], []]); await h.staysHere(k); h.told('E09-5')
})
test('kind 5: whoever wrote it hears that somebody else ended it, and why', async () => {
  const { h, k } = await spread(), { lin } = h; await h.zhou.yes('prepare_share', way('other_work', '别的事', '照旧')); h.w.advance(24 * 60); await lin.works('other_work', 'l1'); assert.ok((await hears(h, 7, 'lin')).length + (await lin.waits()).length + lin.passing.length > 0, k)
})
test('kind 5, variant: the same wrong method was carried into a second organization. Ending it here says nothing there, and changes nothing there', async () => {
  const h = await house(), { lin, mei, zhou, ada } = h, k = 'costume_wash', p = way(k, '戏服沾了血浆怎么洗', COLD), there = await h.person('lin', 'guild', 'Claude Code'), { ref: one } = await lin.yes('prepare_share', p), { ref: other } = await there.yes('prepare_share', { ...p, license_id: 'guild-internal-demo' }); assert.notEqual(one, other)
  await wronglyMade(h, one, COLD, [[zhou, k, 'z1'], [lin, k, 'l1']]); assert.equal((await ada.works(k, 'a1'))!.ref, other); await mei.yes('suspend_version', { ref: one, reason: 'wrong_content', why: FADES }); assert.deepEqual(kinds(await h.mornings(7)), { lin: ['stopped_use'], zhou: ['stopped_use'] }, 'Lin hears it for the work done here, and nowhere else')
  const a = await ada.call('suggest_assets', { task_kind: k }); assert.deepEqual([refs(a), a['stopped']], [[other], undefined]); assert.doesNotMatch(JSON.stringify([await ada.waits(), await there.waits(), await ada.call('my_affected_uses')]), new RegExp(`${FADES}|${one}`)); assert.equal((await mei.raw('get_version', { ref: other }))['code'], 'NOT_FOUND'); h.told('E09-5 variant')
})
