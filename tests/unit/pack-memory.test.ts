import test from 'node:test'
import assert from 'node:assert/strict'
import { MAX_UNPACKED } from '../../tools/verify-export.mjs'
import { pack } from '#domain/exports/pack.ts'
import type { Frozen } from '#domain/exports/plan.ts'

// In a file of its own, so in a process of its own: what counts is the most memory it ever had.
test('the largest package there may be is made with room to spare in the 512 MB the service has', async () => {
  const count = 1300, size = Math.floor(MAX_UNPACKED * 0.97 / count / 3), text = (n: number) => `${n}${'核对字幕与配音的差异。'.repeat(size / 11 + 1)}`.slice(0, size), refs = Array.from({ length: count }, (_, i) => `a${i}@1`)
  const frozen = { scope: 'all', evidence_status: 'unavailable', capabilities: [], links: [], excluded: [], versions: refs.map((ref) => ({ ref })), evidence: { org: 'studio', synthetic: false, batches: [], withheld: [] } } as unknown as Frozen
  const before = process.memoryUsage.rss(), packing = pack('studio', new Date(0), frozen)
  // Each page is new, as if it had just been read, and nobody here keeps it.
  for (let i = 0; i < count; i += 50) await packing.add(Array.from({ length: Math.min(50, count - i) }, (_, k) => ({ asset_id: `a${i + k}`, revision: 1, kind: 'skill', author_alias: 'lin', rights: 'l', export_allowed: true, title: '方法', scope: 'org', payload: { inputs: 'a', steps: JSON.parse(JSON.stringify(text(i + k))), outputs: 'c' } })))
  const made = await packing.finish([]); await packing.end()
  assert('body' in made && made.body.length > MAX_UNPACKED * 0.95)
  // Holding everything twice, as it was at first, took 430 to 500.
  const grown = (process.resourceUsage().maxRSS * 1024 - before) / 1048576
  assert(grown < 360, `${Math.round(grown)} MB more for a package of ${Math.round(made.body.length / 1048576)} MB`)
})
