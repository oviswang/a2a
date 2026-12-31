/** Something wrong is stopped and what is right takes its place in one step; whoever used it or looks for it is told what was wrong. What one person may not do alone stays so. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { newId } from '#core/util.ts'
import { put, share, traces, world, submit } from './assets-fixtures.ts'
import { rejects, type Session, type World } from '../harness.ts'
import { decideConfirmation, viewConfirmation } from '#core/trusted.ts'
import { startTestService } from '#service/testing.ts'
import { main, press, readerOf } from './every-page.kit.ts'

const w: World = await world({ useFirst: true }); await w.join('kim', 'studio')
const on = (n: string) => w.connect(n, 'other', { singleOrg: 'studio' })
const mei = await on('mei'), lin = await on('lin'), zhou = await on('zhou'), kim = await on('kim')
type Obj = Record<string, any>
let n = 0
/** Each has a task category of its own, so that what one test stops does not show in another. */
const piece = (title: string, steps = '用冷水冲洗，再晾干', more: Obj = {}): Obj => { const kind = `care_${++n}`; return { ...share('skill', { title, export_allowed: false, origin: undefined, payload: { ...share('skill')['payload'], steps }, applicability: { task_kinds: [kind], languages: ['*'], markets: ['*'] } }), ...more } }
const used = async (s: Session, ref: string): Promise<string> => (await s.call('report_use', { ref, purpose: 'internal_production', task_alias: newId('job'), explicit: true })).use_id
const says = async (s: Session, ref: string, outcome: 'worked' | 'wrong') => s.call('give_feedback', { use_id: await used(s, ref), outcome })
const usable = async (s: Session, ref: string): Promise<boolean> => (await s.call('get_version', { ref }).catch(() => ({ usable: false }))).usable
const seeks = (s: Session, p: Obj): Promise<Obj> => s.call('suggest_assets', { task_kind: p['applicability'].task_kinds[0], explicit: true })
const mended = (p: Obj, ref: string, more: Obj = {}): Obj => { const [asset_id, rev] = ref.split('@'); return { ...p, asset_id, base_revision: Number(rev), payload: { ...p['payload'], steps: '送去干洗，不要下水' }, stops_base: { why: '丝绸沾水会掉色' }, ...more } }
const noted = (a: Obj, p: Obj): Obj | undefined => a['stopped']?.items.find((x: Obj) => x['title'] === p['title'])
const refs = (a: Obj): string[] => (a['cards'] ?? []).map((c: Obj) => c['ref'])
const status = async (ref: string): Promise<Obj> => (await w.sql(`SELECT status, proven_at, first_use_at FROM asset_versions WHERE org_id='studio' AND asset_id||'@'||revision=$1`, [ref]))[0]!

test('an author stops what is wrong and puts what is right in its place with one yes', async () => {
  const p = piece('戏服沾了血浆怎么洗'), { ref } = await submit(lin, p); await used(kim, ref)
  const next = await lin.call('prepare_share', mended(p, ref))
  assert.equal(next.works_at_once, true); assert.equal(next.preview.stops_now, ref); assert.equal(next.preview.why_stopped, '丝绸沾水会掉色')
  assert.equal(await usable(zhou, ref), true, 'nothing ends before the yes')
  await lin.approve(next.intent_id); const r = await lin.call('commit_share', { intent_id: next.intent_id })
  assert.equal(r.status, 'in_use'); assert.equal(r.stopped, ref)
  assert.deepEqual(refs(await seeks(zhou, p)), [r.ref]); assert.equal(noted(await seeks(zhou, p), p), undefined, 'there is a right one, so no note')
  assert.equal(await usable(zhou, ref), false)
  const told = (await kim.call('list_waiting')).items.find((x: Obj) => x['ref'] === `asset:${ref}` || x['ref'] === ref)
  assert.equal(told.title, p['title']); assert.equal(told.wrong, '丝绸沾水会掉色'); assert.equal(told.instead.ref, r.ref)
  const use = (await kim.call('my_affected_uses')).uses.find((x: Obj) => x['ref'] === `asset:${ref}`); assert.equal(use.why, '丝绸沾水会掉色'); assert.equal(use.instead.ref, r.ref)
})
test('stopped first and corrected later by the same person works at once as well', async () => {
  const p = piece('绸布去污'), one = await submit(lin, p)
  await lin.call('withdraw_submission', { submission_id: one.submission_id, why: '丝绸沾水会掉色' })
  const note = (await seeks(zhou, p))['stopped']; assert.deepEqual(note.items, [{ ref: one.ref, title: p['title'], why: '丝绸沾水会掉色', correction: 'none' }])
  assert.equal((await submit(lin, mended(p, one.ref))).status, 'in_use')
})
test('a proven method is replaced at once only after a yes on the page', async () => {
  const p = piece('打光三步'), { ref } = await submit(lin, p); await says(zhou, ref, 'worked'); await says(kim, ref, 'worked'); assert.ok((await status(ref)).proven_at)
  await w.sql(`UPDATE connections SET chat_yes_at=now() WHERE id=$1`, [(lin as unknown as Obj)['connection']?.id ?? (lin as unknown as Obj)['connectionId']])
  const next = await lin.call('prepare_share', mended(p, ref)); assert.equal(next.status, 'confirmation_required'); assert.equal(next.works_at_once, true)
  const plain = await lin.call('prepare_share', { ...mended(p, ref), stops_base: undefined }); assert.equal(plain.works_at_once, false, 'a mere improvement waits')
  assert.equal((await submit(lin, mended(p, ref))).status, 'in_use')
  await w.sql(`UPDATE connections SET chat_yes_at=NULL`)
})
test('what somebody else stopped does not come back by a new version, and says that it waits', async () => {
  const p = piece('道具做旧'), { ref } = await submit(lin, p)
  await mei.confirmed('suspend_version', { ref, reason: 'wrong_content', why: '会腐蚀布料' })
  const next = await lin.call('prepare_share', mended(p, ref)); assert.equal(next.works_at_once, false); assert.match(next.notice, /别人停用/); assert.equal(next.preview.stops_now, undefined)
  await lin.approve(next.intent_id); assert.equal((await lin.call('commit_share', { intent_id: next.intent_id })).status, 'submitted')
  const note = (await seeks(zhou, p))['stopped']; assert.equal(note.items[0].why, '会腐蚀布料'); assert.equal(note.items[0].correction, 'waiting')
  assert.ok(!JSON.stringify(note).includes('mei') && !JSON.stringify(note).includes('冷水'), 'neither who nor what it said')
  await rejects(lin.call('suspend_version', { ref, reason: 'other', go_back_to: ref }), 'INVALID')
})
test('only its author and maintainers stop a version, and a colleague who tries only proposes', async () => {
  const p = piece('收音检查'), { ref } = await submit(lin, p)
  await rejects(zhou.call('suspend_version', { ref, reason: 'wrong_content' }), 'FORBIDDEN'); await rejects(zhou.call('suspend_version', { ref, reason: 'wrong_content', why: '不对的内容' }), 'FORBIDDEN')
  const next = await zhou.call('prepare_share', mended(p, ref)); assert.equal(next.works_at_once, false); assert.equal(next.preview.stops_now, undefined); assert.match(next.notice, /不能停用旧版本/)
  await zhou.approve(next.intent_id); await zhou.call('commit_share', { intent_id: next.intent_id }); assert.equal(await usable(kim, ref), true)
})
test('approved content and facts still wait for approval, and a maintainer who corrects them stops the wrong one', async () => {
  const fact = share('knowledge', { title: '报价口径', export_allowed: false, origin: undefined, applicability: { task_kinds: ['quote_rule'], languages: ['*'], markets: ['*'] } })
  const ref = await put(w, 'quote@1', { kind: 'knowledge', title: fact['title'], payload: fact['payload'], details: fact['details'], about: fact['applicability'] })
  const [asset_id, rev] = ref.split('@'), change = { ...fact, asset_id, base_revision: Number(rev), details: { statement: '含税价，另加运费' }, stops_base: { why: '漏了运费' } }
  const byAuthor = await lin.call('prepare_share', change); assert.equal(byAuthor.works_at_once, false); assert.equal(byAuthor.preview.stops_now, undefined)
  const r = await submit(mei, change); assert.equal(r.status, 'submitted'); assert.equal(r.stopped, ref); assert.equal((await status(ref)).status, 'suspended')
  const found = await kim.call('search_assets', { query: '报价口径' }); assert.equal(found.stopped.items[0].why, '漏了运费'); assert.equal(found.stopped.items[0].correction, 'waiting')
})
test('stopped for a leak or for its rights, nothing is told and nothing takes its place at once', async () => {
  const p = piece('内部联系方式'), { ref } = await submit(lin, p); await used(kim, ref)
  await mei.confirmed('suspend_version', { ref, reason: 'leaked_content', why: '写了客户的名字' })
  assert.equal(noted(await seeks(zhou, p), p), undefined)
  const told = (await kim.call('list_waiting')).items.find((x: Obj) => String(x['ref']).includes(ref)); assert.ok(told); assert.ok(!JSON.stringify(told).includes('内部联系') && !told.wrong)
  const q = piece('误发的内容'), own = await submit(lin, q); await lin.call('withdraw_submission', { submission_id: own.submission_id, reason: 'shared_by_mistake', why: '不该发出来' })
  assert.equal(noted(await seeks(zhou, q), q), undefined); assert.equal((await lin.call('prepare_share', mended(q, own.ref))).works_at_once, false)
  const late = piece('后来才发现'), old = await submit(lin, late); await lin.call('suspend_version', { ref: old.ref, reason: 'wrong_content', why: '步骤不对' }); assert.ok(noted(await seeks(zhou, late), late))
  await mei.call('suspend_version', { ref: old.ref, reason: 'leaked_content' }); assert.equal(noted(await seeks(zhou, late), late), undefined)
})
test('the author goes back to the version before in one step, and no moment has none', async () => {
  const p = piece('素材备份'), one = await submit(lin, p), two = await submit(lin, { ...mended(p, one.ref), stops_base: undefined }); assert.equal(two.status, 'in_use')
  const r = await lin.call('suspend_version', { ref: two.ref, reason: 'wrong_content', why: '只拷一份会丢', go_back_to: one.ref }); assert.equal(r.restored, one.ref)
  assert.deepEqual(refs(await seeks(zhou, p)), [one.ref]); assert.equal(noted(await seeks(zhou, p), p), undefined)
  const b = piece('素材备份二'), old = await submit(lin, b), next = await submit(lin, mended(b, old.ref)); assert.equal((await status(old.ref)).status, 'suspended')
  await lin.call('suspend_version', { ref: next.ref, reason: 'wrong_content', why: '还是旧的对', go_back_to: old.ref }); assert.deepEqual(refs(await seeks(zhou, b)), [old.ref])
})
test('an author cannot go back past what a maintainer stopped', async () => {
  const p = piece('调色顺序'), one = await submit(lin, p), two = await submit(lin, { ...mended(p, one.ref), stops_base: undefined })
  await mei.confirmed('suspend_version', { ref: two.ref, reason: 'wrong_content', why: '颜色会偏' })
  await rejects(lin.call('suspend_version', { ref: two.ref, reason: 'wrong_content', go_back_to: one.ref }), 'FORBIDDEN'); assert.equal(await usable(zhou, one.ref), false)
  await rejects(lin.call('suspend_version', { ref: one.ref, reason: 'wrong_content', go_back_to: 'nothing@1' }), 'INVALID')
})
test('while writing is paused one can stop, and nothing comes back', async () => {
  const p = piece('暂停期间'), one = await submit(lin, p), two = await submit(lin, { ...mended(p, one.ref), stops_base: undefined })
  await w.sql(`UPDATE orgs SET writes_paused=true WHERE id='studio'`)
  await rejects(lin.call('suspend_version', { ref: two.ref, reason: 'wrong_content', go_back_to: one.ref }), 'UNAVAILABLE'); assert.equal((await status(two.ref)).status, 'verified', 'nothing was done by half')
  assert.equal((await mei.call('suspend_version', { ref: two.ref, reason: 'wrong_content' })).preview['恢复版本'], undefined)
  await lin.call('suspend_version', { ref: two.ref, reason: 'wrong_content' }); await w.sql(`UPDATE orgs SET writes_paused=false WHERE id='studio'`)
})
test('a maintainer chooses on the page: back to the old one, or only stop it', async () => {
  for (const back of [true, false]) {
    const p = piece(`灯位 ${back}`), one = await submit(lin, p), two = await submit(lin, { ...mended(p, one.ref), stops_base: undefined })
    const ask = await mei.call('suspend_version', { ref: two.ref, reason: 'wrong_content', why: '灯会过热', ...(back ? {} : { go_back_to: one.ref }) }); assert.equal(ask.preview['恢复版本'], one.ref)
    const { digest } = await viewConfirmation(w.env, 'user_mei', ask.intent_id); await decideConfirmation(w.env, 'user_mei', ask.intent_id, 'approve', digest, back)
    const r = await mei.call('suspend_version', {}, { intentId: ask.intent_id }); assert.equal(r.restored, back ? one.ref : undefined)
    assert.equal(await usable(zhou, one.ref), back)
  }
})
test('a fact on the word of a person needs no digest and says so; evidence is never claimed for them', async () => {
  const fact = { ...share('knowledge', { title: '棚里几点关灯', export_allowed: false, origin: undefined }), details: { statement: '晚上十点关灯', source_basis: 'own_word' } }
  const p = await lin.call('prepare_share', fact); assert.equal(p.ready_for_review, true); assert.equal(p.preview.details.source_basis, 'own_word')
  const with_ = await lin.call('prepare_share', { ...fact, details: { ...fact.details, source_digest: 'a'.repeat(64) } }); assert.equal(with_.preview.details.source_basis, undefined)
})
test('approval first for an ordinary method is taken, and the agent is told to drop it unless the person asked', async () => {
  const p = await lin.call('prepare_share', { ...piece('先审后用'), review_first: true }); assert.equal(p.works_at_once, false); assert.match(p.notice, /review_first/)
})
test('the reason stands in one table only, and never in the log', async () => {
  const p = piece('留痕'), { ref } = await submit(lin, p); await lin.call('suspend_version', { ref, reason: 'wrong_content', why: '独一无二的原因句' })
  assert.deepEqual((await traces(w, '独一无二的原因句')).filter((t) => t !== 'idempotency'), ['version_stops'])
})
test('the pages ask one question with one filled button, in both languages, and the press works', async () => {
  const s = await startTestService(w), filled = (html: string) => [...html.matchAll(/<button(?![^>]*class="[^"]*(?:plain|link))[^>]*>/g)].length
  try {
    for (const [lang, swap, back, stop, held] of [['zh', '停用旧的，换成新的吗？', '停用新版，恢复旧版吗？', '停用这个版本吗？', '停用新版，恢复旧版'], ['en', 'Stop the old one and use the new one?', 'Stop this one and bring the earlier one back?', 'Stop this version?', 'Stop this one and bring the earlier one back']] as const) {
      const author = await readerOf(s, lang)('lin'), owner = await readerOf(s, lang)('mei')
      const p = piece(`Page ${lang}`), one = await submit(lin, p), next = await lin.call('prepare_share', mended(p, one.ref))
      let page = await author.open(`/confirm/${next.intent_id}`); assert.ok(main(page).includes(`<h1>${swap}</h1>`)); assert.equal(filled(main(page)), 1); assert.ok(main(page).includes('丝绸沾水会掉色'))
      const two = (await author.submit(page, { decision: 'approve' }), (await lin.call('commit_share', { intent_id: next.intent_id })).ref as string); assert.equal(await usable(zhou, two), true); assert.equal(await usable(zhou, one.ref), false)
      const three = await submit(lin, { ...mended(p, two), payload: { ...p['payload'], steps: '蒸汽熨一遍' }, stops_base: undefined }), ask = await mei.call('suspend_version', { ref: three.ref, reason: 'wrong_content', why: '会缩水' })
      page = await owner.open(`/confirm/${ask.intent_id}`); assert.ok(main(page).includes(`<h1>${back}</h1>`)); assert.equal(filled(main(page)), 1); assert.ok(main(page).includes('会缩水'))
      await owner.submit(page, { decision: 'approve' }); assert.equal(await usable(zhou, two), true); assert.equal(await usable(zhou, three.ref), false)
      const alone = await submit(lin, piece(`Alone ${lang}`)), end = await mei.call('suspend_version', { ref: alone.ref, reason: 'wrong_content' })
      page = await owner.open(`/confirm/${end.intent_id}`); assert.ok(main(page).includes(`<h1>${stop}</h1>`)); assert.equal(filled(main(page)), 0, 'it only takes something away')
      await owner.submit(page, { decision: 'approve' }); assert.equal(await usable(zhou, alone.ref), false)
      const q = piece(`Held ${lang}`), first = await submit(lin, q), second = await submit(lin, { ...mended(q, first.ref), stops_base: undefined }); await says(zhou, second.ref, 'wrong')
      page = await author.open(`/do/version/${second.ref}/studio`); assert.ok(main(page).includes(held)); assert.equal(filled(main(page)), 1)
      await press(author, page, 'go_back'); assert.equal(await usable(kim, first.ref), true); assert.equal(await usable(kim, second.ref), false)
    }
  } finally { await s.close() }
})
