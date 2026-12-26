import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { findOverlaps, overlaps, runPairs, type Cue, type PairCase } from '#domain/rules/subtitles.ts'

const trial = JSON.parse(readFileSync(new URL('../../reference/fixtures/trial.json', import.meta.url), 'utf8')) as { cases: PairCase[] }
const cues = (...spans: [number, number][]): Cue[] => spans.map(([start, end], i) => ({ id: `c${i + 1}`, track: 't', start, end }))

test('[T01] the five recorded samples give 4/5 under the old rule and 5/5 under the new one', () => {
  const old = runPairs(trial.cases, 1), now = runPairs(trial.cases, 2)
  assert.deepEqual([old.passed, old.total], [4, 5])
  assert.deepEqual([now.passed, now.total], [5, 5])
  assert.deepEqual(old.cases.map((c) => c.pass), [false, true, true, true, true], 'only the touching pair is misreported')
})

test('[T02] a long cue is compared with every later cue it contains, not just its neighbour', () => {
  assert.deepEqual(findOverlaps(cues([0, 1000], [100, 200], [300, 400])), {
    overlaps: [{ cue: 'c2', overlaps: 'c1', track: 't' }, { cue: 'c3', overlaps: 'c1', track: 't' }], invalid: [],
  })
})

test('cue order does not matter, tracks are independent, and touching cues pass', () => {
  assert.deepEqual(findOverlaps(cues([300, 400], [0, 1000])).overlaps, [{ cue: 'c1', overlaps: 'c2', track: 't' }])
  assert.deepEqual(findOverlaps([{ id: 'a', track: '1', start: 0, end: 1000 }, { id: 'b', track: '2', start: 500, end: 900 }]).overlaps, [])
  assert.deepEqual(findOverlaps(cues([0, 1000], [1000, 1800], [1800, 2000])), { overlaps: [], invalid: [] })
})

test('invalid spans are null or listed, never counted as passing', () => {
  for (const [a, b] of [[900, 900], [5, 1], [-1, 5], [0.5, 2], [NaN, 3], [0, Infinity]] as const) assert.equal(overlaps(a, b, 0, 10), null)
  assert.equal(overlaps('0' as unknown as number, 5, 0, 10), null)
  assert.deepEqual(findOverlaps(cues([0, 1000], [900, 900])), { overlaps: [], invalid: ['c2'] })
})

/** Does what the example method says and no more: which entries it compares, and when it calls two of them an overlap. */
function follow(steps: string, list: Cue[]): string[] {
  const [, op] = /max\(start\) (<=|<) min\(end\)/.exec(steps) ?? assert.fail(steps), all = /每一条都和前面所有还没有结束的比较/.test(steps)
  return list.flatMap((c, i) => list.slice(all ? 0 : Math.max(0, i - 1), i).filter((p) => { const from = Math.max(p.start, c.start), to = Math.min(p.end, c.end); return op === '<' ? from < to : from <= to }).map((p) => `${p.id}-${c.id}`))
}
test('[T02] whoever follows the words of the example method finds the long entry too, not only its neighbour', () => {
  const { steps } = (JSON.parse(readFileSync(new URL('../../reference/fixtures/assets.json', import.meta.url), 'utf8')) as { asset_id: string; revision: number; payload: { steps: string } }[]).find((a) => a.asset_id === 'skill' && a.revision === 2)!.payload
  for (const list of [cues([0, 1000], [100, 200], [300, 400]), cues([0, 1000], [1000, 1800], [1800, 2000]), cues([0, 10], [5, 7], [8, 12])]) assert.deepEqual(new Set(follow(steps, list).map((x) => x.split('-')[1])), new Set(findOverlaps(list).overlaps.map((o) => o.cue)))
})
