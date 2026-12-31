/** Keeping something that the organization already has: the agent hears it with the preview, so that one method grows instead of a second one standing beside it. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { put, share, submit, world } from './assets-fixtures.ts'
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
  assert.equal(p.preview.duplicate_of, THERE); assert.deepEqual(p.already_there, { ref: THERE, title: '发票核对', same: true })
  assert.match(p.next, /^组织里已经有完全相同的一条，见 already_there。不用再留一份：请调用 cancel_share，并用一句话告诉本人。/)
})
test('something close is named before the person is sent anywhere: nothing new, an addition to it, or really another thing', async () => {
  for (const x of [piece('发票核对方法', { ...BODY, steps: `${BODY.steps}。金额超过一万的，再打电话确认收款账号` }), piece('付款前怎么看账单', { ...BODY, outputs: '可以付款' }), piece('发票核对', { inputs: '发票', steps: '看抬头和税号', outputs: '对或不对' })]) {
    const p = await asks(zhou, x); assert.deepEqual(p.already_there, { ref: THERE, title: '发票核对' }, x['title'])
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
test('where a yes in the conversation is enough it is heard as well, and before the text is handed in', async () => {
  await changeConnection(w.env, 'user_lin', lin.principal.connectionId, 'chat_on'); const p = await asks(lin, piece('发票核对方法'))
  assert.equal(p.status, 'yes_in_chat'); assert.equal(p.already_there.ref, THERE); assert.match(p.next, /^组织里可能已经有这一条[^]*才照下面继续。不用打开网页。/)
})
