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
