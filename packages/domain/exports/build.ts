/** Turns a frozen plan into package bytes. The same plan always gives the same bytes. */
import { buffer } from 'node:stream/consumers'
import { ZipFile } from 'yazl'
import type { Row } from '#core/db.ts'
import { canonical, sha256 } from '#core/util.ts'
import { MAX_ENTRIES, MAX_UNPACKED } from '../../../tools/verify-export.mjs'
import type { Frozen } from './plan.ts'

// Some readers also split lines at these characters, which JSON leaves unescaped.
const line = (v: unknown): string => canonical(v).replace(/[\u0085\u2028\u2029]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')) + '\n'

export function packageFiles(org: string, snapshotAt: Date, f: Frozen, versions: Row[], notes: Row[]): Map<string, Buffer> {
  const files = new Map<string, Buffer>(), put = (name: string, text: string) => { const b = Buffer.from(text); files.set(name, b); return sha256(b) }
  const frozen = new Map(f.versions.map(({ ref, ...kept }) => [ref, kept])), details: Record<string, unknown> = {}
  const entries = versions.map((v) => {
    const meta = { org, asset_id: v['asset_id'], kind: v['kind'], revision: v['revision'], author_alias: v['author_alias'], rights: v['rights'], export_allowed: v['export_allowed'] }
    const path = `assets/${v['asset_id']}/${v['revision']}.json`, ref = `${v['asset_id']}@${v['revision']}`
    if (v['details']) details[ref] = v['details']
    return { ...meta, ...frozen.get(ref), path, digest: put(path, line({ ...meta, title: v['title'], scope: v['scope'], payload: v['payload'] })) }
  })
  put('feedback.jsonl', notes.map(line).join(''))
  put('excluded.jsonl', f.excluded.map((e, i) => line({ org, reason: e.reason, type: e.type, ref: `redacted-${String(i + 1).padStart(2, '0')}` })).join(''))
  put('evidence.json', line(f.evidence))
  put('manifest.json', line({
    org, format: 3, snapshot_at: snapshotAt.toISOString(), scope: f.scope, evidence_status: f.evidence_status, batch_count: f.evidence.batches.length, withheld_count: f.evidence.withheld.length,
    // Inside the manifest, like details: earlier copies of the offline check refuse a file that is not a version.
    capabilities: f.capabilities, ...(f.deliveries ? { deliveries: f.deliveries, delivery_count: f.deliveries.length } : {}), links: f.links, details, versions: entries, version_count: entries.length, feedback_count: notes.length, excluded_count: f.excluded.length,
  }))
  put('SHA256SUMS', [...files].sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, b]) => `${sha256(b)}  ${name}\n`).join(''))
  return files
}

export const tooLarge = (files: Map<string, Buffer>): boolean => files.size > MAX_ENTRIES || [...files.values()].reduce((n, b) => n + b.length, 0) > MAX_UNPACKED

/** Stored, not compressed: compressed bytes would depend on the zlib version. */
export async function zip(files: Map<string, Buffer>): Promise<Buffer> {
  const z = new ZipFile()
  for (const [name, body] of [...files].sort(([a], [b]) => (a < b ? -1 : 1))) z.addBuffer(body, name, { compress: false, mtime: new Date(1980, 0, 1), forceDosTimestamp: true, mode: 0o100644 })
  z.end()
  return buffer(z.outputStream as NodeJS.ReadableStream & AsyncIterable<any>)
}
