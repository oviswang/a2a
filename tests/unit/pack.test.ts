import test from 'node:test'
import assert from 'node:assert/strict'
import type { Row, Tx } from '#core/db.ts'
import { packageFiles, zip } from '#domain/exports/build.ts'
import { contentProblems } from '#domain/exports/checks.ts'
import { pack } from '#domain/exports/pack.ts'
import type { Frozen } from '#domain/exports/plan.ts'

/** The most a request would have waited while `work` ran, and what `work` gave. */
async function longestWait<T>(work: () => Promise<T>): Promise<[number, T]> {
  let last = performance.now(), most = 0, on = true
  const look = () => { most = Math.max(most, performance.now() - last); last = performance.now(); if (on) setImmediate(look) }
  look(); const r = await work(); on = false; most = Math.max(most, performance.now() - last); return [most, r]
}
/** In pages, as they are read from the database. */
async function packed(versions: Row[] | (() => Generator<Row[]>), ...input: Parameters<typeof pack>) {
  const p = pack(...input), pages = typeof versions === 'function' ? versions() : function* () { for (let i = 0; i < versions.length; i += 50) yield versions.slice(i, i + 50) }()
  try { for (const page of pages) await p.add(page); return await p.finish([]) } finally { await p.end() }
}
const text = (n: number) => Array.from({ length: 60 }, (_, i) => `第${i}步核对字幕与配音，差异超过${n % 9}处时停下，确认后再继续。`).join('')

test('checking and packing thousands of versions leaves room for others in between', async () => {
  const versions = Array.from({ length: 3000 }, (_, i) => ({ asset_id: `a${i}`, revision: 1, kind: 'skill', author_alias: 'lin', rights: 'l', export_allowed: true, title: `方法 ${i}`, scope: 'org', payload: { inputs: 'a', steps: text(i), outputs: 'c' }, details: { applicability: { task_kinds: ['x'] } } }))
  const started = performance.now(), [wait, found] = await longestWait(() => contentProblems(null as unknown as Tx, versions.map((v) => ({ ref: v.asset_id, content: v.payload })))), whole = performance.now() - started
  assert.deepEqual(found, []); assert(wait < whole / 3, `one piece of ${wait} of ${whole} ms`)

  const frozen = { scope: {}, evidence_status: 'unavailable', capabilities: [], links: [], excluded: [], feedback: [], reviews: [], versions: versions.map((v) => ({ ref: `${v.asset_id}@1` })), evidence: { org: 'studio', synthetic: false, batches: [], withheld: [] } } as unknown as Frozen
  const at = new Date('2026-12-25T00:00:00Z'), [waited, made] = await longestWait(() => packed(versions, 'studio', at, frozen))
  const begun = performance.now(), files = packageFiles('studio', at, frozen); files.add(versions); const here = await zip(files.finish([])!), alone = performance.now() - begun
  assert('body' in made, JSON.stringify(made)); assert(made.body.equals(here), 'the same bytes as in this thread'); assert(waited < alone, `${waited} of ${alone} ms`)
})

test('what does not pass its own check, or is broken, never comes back as a package', async () => {
  const f = { scope: {}, evidence_status: 'unavailable', capabilities: [{ org: 'studio', id: 'c', revision: 1, title: 't', scope: 'org', status: 'verified', required: ['gone@1'], evidence: [], optional: [] }], links: [], excluded: [], versions: [], evidence: { org: 'studio', synthetic: false, batches: [], withheld: [] } } as unknown as Frozen
  assert.deepEqual(await packed([], 'studio', new Date(0), f), { failed: 'self_check_failed' })
  await assert.rejects(packed([], 'studio', new Date(0), {} as Frozen), TypeError)
})
