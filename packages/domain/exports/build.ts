/** Turns a frozen plan into package bytes. The same plan always gives the same bytes. */
import { ZipFile } from 'yazl'
import type { Row } from '#core/db.ts'
import { canonical, sha256 } from '#core/util.ts'
import { MAX_ENTRIES, MAX_UNPACKED } from '../../../tools/verify-export.mjs'
import { STANDARD } from '../capabilities/standard.ts'
import type { Frozen } from './plan.ts'

// Some readers also split lines at these characters, which JSON leaves unescaped.
const line = (v: unknown): string => canonical(v).replace(/[\u0085\u2028\u2029]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')) + '\n'

/** Makes the files from versions that come a page at a time. Of a package that grows too large nothing is kept, and there are no files. */
export function packageFiles(org: string, snapshotAt: Date, f: Frozen): { add: (versions: Row[]) => void; finish: (notes: Row[]) => Map<string, Buffer> | null } {
  const files = new Map<string, Buffer>(), frozen = new Map(f.versions.map(({ ref, ...kept }) => [ref, kept])), details: Record<string, unknown> = {}, texts: Row[] = [], entries: Row[] = []
  let size = 0, later = 0, tooLarge = false      // `later`: what will be in the manifest
  const put = (name: string, text: string) => { const b = Buffer.from(text); files.set(name, b); size += b.length; return sha256(b) }
  const full = () => { if (files.size > MAX_ENTRIES || size + later > MAX_UNPACKED) { tooLarge = true; files.clear() } return tooLarge }
  const add = (versions: Row[]) => {
    for (const v of versions) {
      if (tooLarge) return
      const meta = { org, asset_id: v['asset_id'], kind: v['kind'], revision: v['revision'], author_alias: v['author_alias'], rights: v['rights'], export_allowed: v['export_allowed'] }
      const path = `assets/${v['asset_id']}/${v['revision']}.json`, ref = `${v['asset_id']}@${v['revision']}`
      if (v['details']) { details[ref] = v['details']; later += Buffer.byteLength(JSON.stringify(v['details'])) }
      if (v['body']) { texts.push({ ref, form: v['details'].document.form, change: v['change'], digest: sha256(v['body']), text: v['body'] }); later += Buffer.byteLength(JSON.stringify(v['body'])) }
      entries.push({ ...meta, ...frozen.get(ref), path, digest: put(path, line({ ...meta, title: v['title'], scope: v['scope'], payload: v['payload'] })) })
      full()
    }
  }
  const finish = (notes: Row[]) => {
    if (tooLarge) return null
    put('feedback.jsonl', notes.map(line).join(''))
    put('excluded.jsonl', f.excluded.map((e, i) => line({ org, reason: e.reason, type: e.type, ref: `redacted-${String(i + 1).padStart(2, '0')}` })).join(''))
    put('evidence.json', line(f.evidence))
    later = 0
    put('manifest.json', line({
      org, format: 3, snapshot_at: snapshotAt.toISOString(), scope: f.scope, evidence_status: f.evidence_status, batch_count: f.evidence.batches.length, withheld_count: f.evidence.withheld.length,
      // Inside the manifest, like details: earlier copies of the offline check refuse a file that is not a version.
      capabilities: f.capabilities, ...(f.deliveries ? { deliveries: f.deliveries, delivery_count: f.deliveries.length } : {}), links: f.links, details, ...(texts.length ? { texts } : {}),
      // The one standard that is no version of the organization: whoever opens the package has to be able to read what was checked.
      ...(notes.some((n) => n['rubric'] === STANDARD.ref) ? { standards: [STANDARD] } : {}), versions: entries, version_count: entries.length, feedback_count: notes.length, excluded_count: f.excluded.length,
    }))
    put('SHA256SUMS', [...files].sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, b]) => `${sha256(b)}  ${name}\n`).join(''))
    return full() ? null : files
  }
  return { add, finish }
}

/** Stored, not compressed: compressed bytes would depend on the zlib version. */
export async function zip(files: Map<string, Buffer>): Promise<Buffer> {
  const z = new ZipFile()
  for (const [name, body] of [...files].sort(([a], [b]) => (a < b ? -1 : 1))) z.addBuffer(body, name, { compress: false, mtime: new Date(1980, 0, 1), forceDosTimestamp: true, mode: 0o100644 })
  z.end()
  const parts: Buffer[] = []; for await (const part of z.outputStream as NodeJS.ReadableStream & AsyncIterable<Buffer>) parts.push(part)
  return Buffer.concat(parts)
}
