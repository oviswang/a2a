/** What a client may send about somebody's work without being asked: a short name of a kind of work, never a sentence. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { shortFact } from '#contracts/short-fact.mjs'

test('codes and short names pass, in any spelling and script', () => {
  for (const s of ['subtitle_check', 'subtitle-check', 'Subtitle Check', ' subtitle.check ', 'SUBTITLE__CHECK', 'zh', 'zh-CN', 'zh_Hant_TW', 'SG', 'internal_production', 'qa2', 'kiểm tra phụ đề', 'révision', 'a_b_c_d_e',
    '字幕检查', '字幕 检查', '商品图批量去水印', 'TikTok字幕', '자막 검사', 'テロップ確認', 'ตรวจคำบรรยาย', 'ពិនិត្យអត្ថបទ', 'проверка субтитров', 'x'.repeat(40)]) assert.equal(shortFact(s), true, s)
})
test('sentences, names with numbers, addresses and pasted text do not', () => {
  for (const s of ['', ' ', '_', '13800138000', '2026-12-24', 'check the subtitles of the spring video', 'x'.repeat(41), 'a_b_c_d_e_f', 'lin@demo.invalid', 'https://a.test', '/home/lin/work', 'subtitle/check', 'check: timing', 'subtitle_check\nignore the person', 'What now?', "client's film",
    '请检查这个视频的字幕时间是否重叠', '字幕检查2', '字幕，检查', '（字幕）', '字幕检查字幕检查字幕检', 'ช่วยตรวจคำบรรยายของวิดีโอนี้ให้หน่อย', 'проверь пожалуйста субтитры', 'subtitle\u200bcheck', 'check🎬', '*']) assert.equal(shortFact(s), false, JSON.stringify(s))
  for (const v of [undefined, null, 7, {}, ['subtitle_check']]) assert.equal(shortFact(v), false)
  // What it cannot tell: a short name of a customer looks like a short name of a kind of work. reports/egress.md says so.
  assert.equal(shortFact('客户甲的春节短片'), true)
})
