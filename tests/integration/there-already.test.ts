/** Keeping something that the organization already has: the agent hears it with the preview, so that one method grows instead of a second one standing beside it. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { accept, markVerified, put, share, submit, world } from './assets-fixtures.ts'
import { changeConnection } from '#domain/connect.ts'
import type { Session } from '../harness.ts'

const w = await world({ useFirst: true }), on = (n: string) => w.connect(n, 'other', { singleOrg: 'studio' }), [lin, zhou] = [await on('lin'), await on('zhou')]
const about = { task_kinds: ['invoice_check'], languages: ['zh'], markets: ['demo'] }, BODY = { inputs: '供应商发来的发票和我们的订单', steps: '先核对订单号，再逐行核对数量和单价，最后核对税额。有一处不同就先退回供应商', outputs: '可以付款，或者写明哪一行不同' }
const piece = (title: string, payload: object = BODY, more: object = {}) => share('skill', { title, payload, applicability: about, export_allowed: false, origin: undefined, ...more })
const { ref: THERE, asset_id: ASSET } = await submit(lin, piece('发票核对'))
await put(w, 'secret@1', { title: '印章借用登记', payload: { inputs: '借用申请', steps: '登记借用人和归还时间，当天收回', outputs: '登记表' }, about: { task_kinds: ['seal_loan'], languages: ['zh'], markets: ['demo'] }, scope: 'restricted' })
const asks = (s: Session, x: object) => s.call('prepare_share', x), OTHER = { inputs: '一批照片', steps: '按拍摄日期分到文件夹，再删掉模糊的', outputs: '整理好的文件夹' }

test('what is already there word for word needs no second copy, and the agent is told to say so', async () => {
  const { title, payload, details, applicability } = await zhou.call('get_version', { ref: THERE }), p = await asks(zhou, piece(title, payload, { details, applicability }))
  assert.equal(p.preview.duplicate_of, THERE); assert.deepEqual(p.already_there, { ref: THERE, title: '发票核对', base_revision: 1, same: true })
  assert.match(p.next, /^组织里已经有完全相同的一条，见 already_there。不用再留一份：请调用 cancel_share，并用一句话告诉本人。/)
})
test('something close is named before the person is sent anywhere: nothing new, an addition to it, or really another thing', async () => {
  for (const x of [piece('发票核对方法', { ...BODY, steps: `${BODY.steps}。金额超过一万的，再打电话确认收款账号` }), piece('付款前怎么看账单', { ...BODY, outputs: '可以付款' }), piece('发票核对', { inputs: '发票', steps: '看抬头和税号', outputs: '对或不对' })]) {
    const p = await asks(zhou, x); assert.deepEqual(p.already_there, { ref: THERE, title: '发票核对', base_revision: 1 }, x['title'])
    assert.match(p.next, /^组织里可能已经有这一条，见 already_there。先用 get_version 读它。[^]*cancel_share[^]*asset_id 和 base_revision[^]*replaces_intent_id[^]*确实是另一件事，才照下面继续。/)
  }
  // Said once: with the preview that takes the place of this one the agent has decided.
  const p = await asks(zhou, piece('发票核对流程')), again = await asks(zhou, piece('发票核对流程，付款前', BODY, { replaces_intent_id: p.intent_id })); assert.equal(again.already_there, undefined)
  // The addition itself is a revision of that one thing, not a second one.
  const more = await asks(zhou, piece('发票核对', { ...BODY, steps: `${BODY.steps}。金额超过一万的，再打电话确认收款账号` }, { asset_id: ASSET, base_revision: 1, replaces_intent_id: again.intent_id })); assert.equal(more.already_there, undefined); assert.equal(more.asset_id, ASSET); assert.equal(more.preview.base_ref, THERE)
})
test('other work, another market, another kind and a record of another occasion are left alone', async () => {
  for (const [why, x] of Object.entries({
    'the same kind of work, another thing': piece('发票归档', { inputs: '付过款的发票', steps: '按月份装订，写上付款日期', outputs: '一册' }), 'nothing in common': piece('照片整理', OTHER), 'another market': piece('发票核对', BODY, { applicability: { ...about, markets: ['SG'] } }),
    'another kind of work': piece('发票核对', BODY, { applicability: { ...about, task_kinds: ['photo_sorting'] } }),
  })) { const p = await asks(zhou, x); assert.equal(p.already_there, undefined, why); assert.doesNotMatch(p.next, /already_there/, why) }
  await put(w, 'cost@1', { kind: 'outcome', title: '每条成本', about })
  assert.equal((await asks(zhou, share('outcome', { title: '每条成本', applicability: about, export_allowed: false }))).already_there, undefined, 'the next result of the same measure is its own record')
})
test('what this person may not read is not hinted at: the answer is the same as if it were not there', async () => {
  const p = await asks(zhou, piece('印章借用登记', { inputs: '借用申请', steps: '登记借用人和归还时间，当天收回', outputs: '登记表' }, { applicability: { ...about, task_kinds: ['seal_loan'] } }))
  assert.equal(p.already_there, undefined); assert.deepEqual([p.preview.duplicate_of, p.preview.similar], [null, []]); assert.doesNotMatch(p.next, /already_there/)
})
test('what is there but may not be used now is no reason to stop: paused, due for another check, or left behind by a newer version that was stopped', async () => {
  const mei = await on('mei'), kiln = { task_kinds: ['kiln_firing'], languages: ['zh'], markets: ['demo'] }, TEXT = { inputs: '晾干的坯体', steps: '先低温烘两小时，再升到一千二百度，最后自然冷却', outputs: '烧好的器皿' }
  const kept = (title: string) => piece(title, TEXT, { applicability: kiln })
  const says = async (s: Session, title: string, ref: string, base: number, why: RegExp) => {
    const v = await s.call('get_version', { ref }); assert.equal(v.usable, false); assert.match(v.notice, why)
    for (const [x, same] of [[piece(v.title, v.payload, { details: v.details, applicability: v.applicability }), true], [kept(`${title}方法`), undefined]] as const) {
      const p = await asks(s, x); assert.deepEqual([p.already_there.ref, p.already_there.same, p.already_there.base_revision], [ref, same, base], title); assert.equal(p.already_there.not_now, v.notice)
      assert.doesNotMatch(p.next, /不用再留一份|告诉本人已经有了/); assert.match(p.next, /它现在不能照着做，原因见 not_now。[^]*already_there 里的 base_revision[^]*维护人/)
      // What it advises can be done: a correction that builds on the version it names.
      const fixed = await asks(s, piece(title, { ...TEXT, steps: `${TEXT.steps}，一百度以下才开窑` }, { applicability: kiln, asset_id: ref.split('@')[0], base_revision: p.already_there.base_revision, replaces_intent_id: p.intent_id })); assert.equal(fixed.base_revision, base)
      await s.call('cancel_share', { intent_id: fixed.intent_id })
    }
  }
  const { ref: held } = await submit(lin, kept('素烧')), use = await zhou.call('report_use', { ref: held, purpose: 'internal_production', task_alias: 'k1', explicit: true })
  assert.equal((await zhou.call('give_feedback', { use_id: use.use_id, outcome: 'wrong', note: '一千二百度太高，坯体裂了' })).method_now, 'held'); await says(mei, '素烧', held, 1, /有同事说这个方法不对/)
  await w.sql(`UPDATE asset_versions SET status='retired', held_at=NULL WHERE asset_id||'@'||revision=$1`, [held])
  const { ref: due } = await submit(lin, kept('釉烧')); await w.sql(`UPDATE asset_versions SET revalidate_at=$2 WHERE asset_id||'@'||revision=$1`, [due, new Date(+w.clock - 1000)]); await says(mei, '釉烧', due, 1, /目前不建议使用/)
  await w.sql(`UPDATE asset_versions SET status='retired' WHERE asset_id||'@'||revision=$1`, [due])
  const { ref: raku, asset_id } = await submit(lin, kept('乐烧')); await submit(lin, piece('乐烧', { ...TEXT, outputs: '有裂纹的器皿' }, { applicability: kiln, asset_id, base_revision: 1 }))
  await w.sql(`UPDATE asset_versions SET status='suspended' WHERE asset_id=$1 AND revision=2`, [asset_id]); await says(mei, '乐烧', raku, 2, /较新的版本已停用/)
})
test('what only some people can read does not count as something that everybody has', async () => {
  const own = await w.session('lin', 'codex', 'studio'), mei = await w.session('mei', 'codex', 'studio')
  const quote = { task_kinds: ['quote_check'], languages: ['zh'], markets: ['demo'] }, TEXT = { inputs: '供应商报价单', steps: '和上一次的价格逐项比较，差一成以上就问原因', outputs: '有出入的项目' }, only = piece('报价核对', TEXT, { applicability: quote, audience: 'restricted', reader_ids: ['user_mei'], reviewer_id: 'user_mei' })
  const { ref } = await accept(mei, (await submit(own, only)).submission_id); await markVerified(w, ref); assert.deepEqual((await zhou.call('suggest_assets', { task_kind: 'quote_check', explicit: true })).cards, [])
  const v = await own.call('get_version', { ref }), all = piece(v.title, v.payload, { details: v.details, applicability: v.applicability }), p = await asks(own, all)
  assert.deepEqual(p.already_there, { ref, title: '报价核对', base_revision: 1, same: true, for_some: true }); assert.doesNotMatch(p.next, /不用再留一份/); assert.match(p.next, /不是每位同事都能看到它的内容。[^]*用 audience 写明给谁看/)
  const wider = await asks(own, { ...all, asset_id: ref.split('@')[0], base_revision: 1, replaces_intent_id: p.intent_id }); assert.equal(wider.preview.audience, 'org'); assert.equal(wider.preview.base_ref, ref)
  // For some people again: that some can read it is said as well, and not whether those chosen now are among them.
  for (const reader of ['user_mei', 'user_zhou']) assert.equal((await asks(own, { ...all, audience: 'restricted', reader_ids: [reader] })).already_there.for_some, true)
  assert.equal((await asks(zhou, all)).already_there, undefined)
})
test('it is said until it was said: a preview under the name in use for the work names what the first one, under a new name, could not', async () => {
  const about = (kind: string) => ({ applicability: { task_kinds: [kind], languages: ['zh'], markets: ['demo'] } }), TEXT = { inputs: '银行流水和账本', steps: '按日期排好，逐笔勾对，剩下的写明原因', outputs: '对不上的几笔' }
  const { ref } = await submit(lin, piece('对账步骤', TEXT, about('reconcile'))), near = { ...TEXT, outputs: '对不上的几笔和原因' }
  const first = await asks(zhou, piece('对账步骤', near, about('account_matching'))); assert.equal(first.already_there, undefined); assert.ok(first.task_kinds_in_use.includes('reconcile'))
  const second = await asks(zhou, piece('对账步骤', near, { ...about('reconcile'), replaces_intent_id: first.intent_id })); assert.equal(second.already_there?.ref, ref)
  const third = await asks(zhou, piece('对账步骤', { ...near, inputs: '银行流水、账本' }, { ...about('reconcile'), replaces_intent_id: second.intent_id })); assert.equal(third.already_there, undefined, 'said once')
  const fourth = await asks(zhou, piece('对账步骤', { ...near, inputs: '流水、账本' }, { ...about('reconcile'), replaces_intent_id: third.intent_id })); assert.equal(fourth.already_there, undefined, 'over however many steps')
})
test('the part that says it is what is compared: two facts from one source are two, one fact in nearly the same words is one, and a workflow is its steps', async () => {
  const post = { task_kinds: ['parcel_question'], languages: ['zh'], markets: ['demo'] }, from = { source: '和快递公司签的年度合同第三版', valid_from: '2026-12-01T00:00:00+08:00', scope: '国内寄出的普通包裹，不含冷链' }
  const fact = (title: string, statement: string) => share('knowledge', { title, payload: from, details: { statement, source_digest: 'b'.repeat(64) }, applicability: post, export_allowed: false, origin: undefined })
  await put(w, 'fee@1', { kind: 'knowledge', title: '快递费', payload: from, details: { statement: '普通包裹每单八元', source_digest: 'b'.repeat(64) }, about: post })
  assert.equal((await asks(zhou, fact('国内快递多久到', '三天内送达'))).already_there, undefined); assert.equal((await asks(zhou, fact('快递费用', '普通包裹每单九元'))).already_there?.ref, 'fee@1')
  const flow = (title: string, actions: string[], more: object = {}) => share('workflow', { title, applicability: post, export_allowed: false, origin: undefined, payload: { sequence: '按顺序做', human_gate: '主管确认', recovery: '回到上一步' }, details: { ordered_steps: actions.map((action, n) => ({ id: `s${n}`, action, ...(n === actions.length - 1 ? { confirm: '看过', by: '主管' } : {}) })), required_checks: [`s${actions.length - 1}`], resume_point: 's0' }, ...more })
  const there = flow('丢件赔付', ['查物流记录', '打电话给快递网点', '填写赔付申请表']); await put(w, 'claim@1', { kind: 'workflow', title: '丢件赔付', payload: there['payload'], details: there['details'], about: post })
  assert.equal((await asks(zhou, flow('退货入库', ['拆开包裹拍照', '核对型号和数量', '放回货架并改库存']))).already_there, undefined); assert.equal((await asks(zhou, flow('包裹丢了怎么赔', ['查物流记录', '打电话给快递网点', '填写赔付申请表', '把结果告诉客户']))).already_there?.ref, 'claim@1')
  // Steps that this person sees only later are not compared, so nothing is learned about them.
  const later = flow('贵重件', ['称重并封箱', '投保三千元并拍下保单号码', '锁进保险柜等司机来取']); Object.assign(later['details'].ordered_steps[1], { confirm: '看过', by: '主管' }); Object.assign(later['details'].ordered_steps[2], { reveal_after: 's1' }); later['details'].required_checks.push('s1')
  await put(w, 'valuable@1', { kind: 'workflow', title: '贵重件', payload: { sequence: '分三步', human_gate: '主管', recovery: '重来' }, details: later['details'], about: post })
  const guess = await asks(zhou, flow('锁进保险柜等司机来取', ['锁进保险柜等司机来取'])); assert.equal(guess.already_there, undefined)
})
test('among many of one kind for other markets the one for this market is still found', async () => {
  const board = (market: string) => ({ task_kinds: ['menu_board'], languages: ['zh'], markets: [market] }), TEXT = { inputs: '当天的菜单', steps: '先写主菜，再写价格，最后写日期', outputs: '写好的黑板' }
  for (let n = 0; n < 60; n++) await put(w, `board${String(n).padStart(2, '0')}@1`, { title: '菜单板书写', payload: TEXT, about: board(n === 59 ? 'SG' : `M${n}`) })
  assert.equal((await asks(zhou, piece('菜单板书写', { ...TEXT, outputs: '写好的菜单黑板' }, { applicability: board('SG') }))).already_there?.ref, 'board59@1')
})
test('where a yes in the conversation is enough it is heard as well, and before the text is handed in', async () => {
  await changeConnection(w.env, 'user_lin', lin.principal.connectionId, 'chat_on'); const p = await asks(lin, piece('发票核对方法'))
  assert.equal(p.status, 'yes_in_chat'); assert.equal(p.already_there.ref, THERE); assert.match(p.next, /^组织里可能已经有这一条[^]*才照下面继续。不用打开网页。/)
})

test('where a colleague asked the same and the organization has it already, there is one way to go: the existing one answers it', async () => {
  const mei = await w.connect('mei', 'other', { singleOrg: 'studio' }), text = { inputs: '每天的场记单', steps: '收工前核对条数，再拍照存档，最后交给剪辑', outputs: '核对过的场记单' }, of = { applicability: { ...about, task_kinds: ['slate_log'] } }, { ref } = await submit(await w.session('lin', 'codex', 'studio'), piece('场记单核对', text, of))
  const id = (await zhou.confirmed('leave_question', { text: '场记单怎么核对？', task_kind: 'slate_log' })).question_id
  const near = piece('场记单核对流程', text, of), p = await asks(mei, near); assert.equal(p.already_there.ref, ref); assert.deepEqual(p.open_questions.question_ids, [id]); assert.match(p.open_questions.how, new RegExp(`^[^]*already_there first[^]*${ref} answers one, cancel_share[^]*send_reply[^]*already_answered`))
  const with_ = await asks(mei, { ...near, answers: { question_id: id, version: 1 }, replaces_intent_id: p.intent_id }); assert.equal(with_.already_there?.ref, ref, 'a second one that others are sent to: said once more')
  assert.equal((await asks(mei, { ...near, answers: { question_id: id, version: 1 }, replaces_intent_id: with_.intent_id })).already_there, undefined)
})
