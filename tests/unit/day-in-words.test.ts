/** Whether the words that a person agreed to name a day: what they do not name is asked about once more. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { names } from '#domain/assets/from-text.ts'

const NOW = new Date('2026-12-24T08:00:00Z'), END = '2027-03-31T23:59:59+08:00'
const YES = ['活动价 9 元，到 2027 年 3 月 31 日为止', '3月31日前有效', '３ 月 ３１ 号', '3 월 31 일까지', 'until 31 March', 'until March 31st, 2027', '31 Mar 2027', 'bis 31. März 2027', 'hasta el 31 de marzo de 2027', 'đến 31 tháng 3 năm 2027', 'до 31 марта', '3/31 为止', '31/3/2027', '31/3/27', '2027-03-31', '2027/3/31', '31.03.2027', '从 2026 年 3 月 31 日到 2027 年 3 月 31 日']
const NO = ['活动价 9 元，到 2028 年 3 月 31 日为止', '到明年 3 月 31 日为止', '3 件以上打包费 31 元', '3 月起，每件 31 元', '31 件，3 天内', 'until 31 March 2026', '31 market stalls, 3 dollars', '打包费 3.31 元', '2028-03-31', '31/3/2026', '13 月 31 日', '3 月 310 日', '12/3/31']
test('a day that stands in the words is known', () => { for (const t of YES) assert.equal(names(t, END, NOW), true, t) })
test('two numbers, another year or no such day are not', () => { for (const t of NO) assert.equal(names(t, END, NOW), false, t) })
test('without a year it is the next such day', () => {
  assert.equal(names('到 3 月 31 日为止', '2028-03-31T23:59:59+08:00', NOW), false); assert.equal(names('到 12 月 31 日为止', '2026-12-31T23:59:59+08:00', NOW), true); assert.equal(names('到 12 月 1 日为止', '2026-12-01T23:59:59+08:00', NOW), false)
})
test('a day that can be read as two is asked about', () => { assert.equal(names('5/6 为止', '2027-06-05T23:59:59+08:00', NOW), false); assert.equal(names('6 月 5 日为止', '2027-06-05T23:59:59+08:00', NOW), true); assert.equal(names('5/5 为止', '2027-05-05T23:59:59+08:00', NOW), true) })
