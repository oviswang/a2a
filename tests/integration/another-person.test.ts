/**
 * A method made by one person and used by another: found by the words of the work and not of the method, held to its limits, asked about where it says nothing, and never mistaken for the
 * standard once that has changed. The colleague is a few lines that read the text of the version and nothing else, so this shows that everything needed arrives, not that a model would use it well.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { accept, applicability, approve, complete, judgeAll, share, submit, world } from './assets-fixtures.ts'
import type { Session } from '../harness.ts'

type Obj = Record<string, any>
interface Line { track: string; from: number; to: number }
const KIND = 'subtitle_overlap', about = { ...applicability, task_kinds: [KIND] }
const text = (seconds: string) => `在同一轨道上，前一条的结束时间晚于后一条的开始时间 ${seconds} 秒以上，就标出。双轨同时显示不算重叠。画面方向不是横屏时，先问维护人。`
const method = (seconds: string, more: Obj = {}) => share('skill', { title: '字幕时间撞在一起怎么查', applicability: about, export_allowed: false, origin: undefined, payload: { ...complete.skill.payload, steps: text(seconds) }, ...more })
/** What anybody could do who has only the text. */
const apply = (steps: string, lines: Line[], portrait = false): string[] | 'ask' => {
  const limit = Number(/以上，就标出/.test(steps) && /开始时间 ([\d.]+) 秒/.exec(steps)![1]); if (portrait && /不是横屏时，先问/.test(steps)) return 'ask'
  return lines.flatMap((a, i) => lines.slice(i + 1).filter((b) => (a.track === b.track || !/双轨同时显示不算/.test(steps)) && a.to - b.from > limit).map((b) => `${a.from}-${b.from}`))
}
const SAME: Line[] = [{ track: 'A', from: 0, to: 4 }, { track: 'A', from: 3.2, to: 6 }], TWO: Line[] = [{ track: 'A', from: 0, to: 4 }, { track: 'B', from: 1, to: 5 }], SMALL: Line[] = [{ track: 'A', from: 10, to: 12.3 }, { track: 'A', from: 12, to: 14 }]

test('three pieces of work that nobody saw before, one condition nobody wrote down, a new standard, and an author who has left', async () => {
  const w = await world(); await judgeAll(w); w.env.orgLearning = 'on'; await w.sql('UPDATE orgs SET auto_suggest=true'); await w.join('ann', 'studio'); await w.join('lee', 'studio', ['member', 'maintainer'])
  const lin = await w.session('lin', 'claude_code', 'studio'), mei = await w.session('mei', 'claude_code', 'studio'), lee = await w.session('lee', 'codex', 'studio'), fresh = (): Promise<Session> => w.connect('ann', 'codex', { singleOrg: 'studio', autoLookup: true })
  const find = async (s: Session): Promise<string[]> => ((await s.call('suggest_assets', { task_kind: KIND, language: 'zh', market: 'demo' })).cards as Obj[]).filter((c) => c['usable'] !== false).map((c) => c['ref'])
  // C1: first something only its author sees, which can be taken back without a trace for the others.
  const shown = await lin.call('prepare_share', method('0.5')); assert.equal(shown.status, 'confirmation_required'); assert.deepEqual(await find(await fresh()), []); await lin.call('cancel_share', { intent_id: shown.intent_id })
  assert.equal((await w.sql('SELECT 1 FROM submissions')).length, 0)
  const { ref } = await accept(mei, (await submit(lin, method('0.5'))).submission_id); assert.deepEqual(await find(await fresh()), [], 'accepted is not approved'); await approve(mei, lee, ref)

  // C2, C3: the colleague knows the kind of work only.
  const ann = await fresh(); assert.deepEqual(await find(ann), [ref]); const v = await ann.call('get_version', { ref }) as Obj; assert.equal(v['usable'], true)
  assert.deepEqual([apply(v['payload'].steps, SAME), apply(v['payload'].steps, TWO), apply(v['payload'].steps, SMALL)], [['0-3.2'], [], []]); assert.deepEqual(apply('标出所有开始时间 0 秒以上，就标出', TWO), ['0-1'], 'without the text the exception is missed')
  assert.equal((await w.sql('SELECT 1 FROM uses')).length, 0, 'reading is no use'); const use = await ann.call('report_use', { ref, purpose: 'internal_production', task_alias: '字幕检查', explicit: true }) as Obj; assert.ok(use['use_id'])
  assert.deepEqual(await w.sql('SELECT 1 FROM receipt_events'), [], 'a reported use is no acceptance by the business')
  // A condition the text sends back to a person: one question, which names no method as its answer.
  assert.equal(apply(v['payload'].steps, SAME, true), 'ask'); const q = await ann.call('leave_question', { task_kind: KIND, text: '竖屏时字幕撞在一起，也按这个标准标出吗？' }) as Obj; await ann.approve(q['intent_id']); assert.equal((await ann.call('leave_question', {}, { intentId: q['intent_id'] })).status, 'waiting')

  // C4: the standard moves on. Whoever is in the middle of the work is told, and the old text does not pass for the current one.
  const next = await accept(mei, (await submit(lin, method('0.2', { asset_id: ref.split('@')[0], base_revision: 1 }))).submission_id); assert.deepEqual(await find(await fresh()), [ref], 'not before it was approved'); await approve(mei, lee, next.ref)
  await w.sql(`UPDATE memberships SET status='removed', ended_at=now(), epoch=epoch+1 WHERE org_id='studio' AND user_id='user_lin'`)
  const later = await fresh(), [now] = await find(later); assert.equal(now, next.ref); const n = await later.call('get_version', { ref: now }) as Obj; assert.equal(n['usable'], true, 'the author has left, the method stays'); assert.deepEqual(apply(n['payload'].steps, SMALL), ['10-12'])
  const old = await later.call('get_version', { ref }) as Obj; assert.ok(JSON.stringify(old).includes(next.ref), 'the earlier one names the newer one')
  await w.sql(`UPDATE asset_versions SET status='suspended' WHERE asset_id||'@'||revision=$1`, [next.ref])
  assert.ok(!(await find(await fresh())).includes(next.ref)); await assert.rejects(later.call('get_version', { ref: next.ref }), /已停用/); await assert.rejects(lin.call('get_version', { ref }))
})
