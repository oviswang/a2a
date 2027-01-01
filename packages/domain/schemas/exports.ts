import { arr, confirmable, count, describe, is, map, nullable, obj, oneOf, str, time, type OpDoc } from './types.ts'

const contents = obj({ versions: count, by_kind: map(count), capabilities: count, feedback: count, reviews: count, batches: count, withheld_batches: count, excluded: describe(map(count), 'Items left out, counted by reason. Never says which.'),
  evidence_status: describe(oneOf('complete', 'partial', 'unavailable'), 'Whether business figures can be recomputed from the package.') },
  { tables: describe(count, 'Versions that are a table colleagues share. Missing where there is none.'), long_texts: describe(count, 'Versions that are a text colleagues share. Missing where there is none.'), deliveries: describe(count, 'Delivery forms: templates with their required checks. Missing on exports made before they were included.'), checkpoints: describe(count, 'Recorded human checks. Missing, like deliveries, on exports made before they were kept.') })
const status = oneOf('queued', 'building', 'ready', 'blocked', 'failed', 'expired')
const item = obj({ export_id: str, status, reason: describe(nullable(str), 'Why it was stopped, such as rights_changed, content_erased or cancelled.'), contents: nullable(contents), problems: arr(obj({ ref: describe(str, 'A fixed version, or "evidence".'), rules: arr(str) })), requested_at: time, snapshot_at: time, expires_at: time },
  { package_digest: describe(str, 'Only when ready: SHA-256 to compare a downloaded file with.'), size_bytes: count, download_url: describe(str, 'The person who asked signs in here to download.') })
const CONTENTS = { versions: 2, by_kind: { judgment: 1, skill: 1 }, capabilities: 1, deliveries: 2, feedback: 0, reviews: 1, checkpoints: 0, batches: 1, withheld_batches: 0, excluded: { export_not_allowed: 3 }, evidence_status: 'complete' }
const ITEM = { export_id: 'export_demo', status: 'ready', reason: null, contents: CONTENTS, problems: [], requested_at: '2026-12-24T08:00:00.000Z', snapshot_at: '2026-12-24T08:00:00.000Z', expires_at: '2026-12-25T08:00:00.000Z', package_digest: 'a'.repeat(64), size_bytes: 10_240, download_url: 'https://a2a.example/exports/export_demo' }

export const exportSchemas: Record<string, OpDoc> = {
  request_export: {
    output: confirmable(obj({ export_id: str, status: is('queued'), contents, expires_at: time })),
    example: { input: { scope: { kinds: ['skill', 'judgment'] } }, data: { export_id: 'export_demo', status: 'queued', contents: CONTENTS, expires_at: ITEM.expires_at } },
  },
  export_status: { output: item, example: { input: { export_id: 'export_demo' }, data: ITEM } },
  list_exports: { output: obj({ exports: arr(item) }), example: { input: { limit: 20 }, data: { exports: [ITEM] } } },
  cancel_export: {
    output: obj({ export_id: str, status: oneOf('blocked', 'failed', 'expired') }, { reason: is('cancelled') }),
    example: { input: { export_id: 'export_demo' }, data: { export_id: 'export_demo', status: 'blocked', reason: 'cancelled' } },
  },
}
