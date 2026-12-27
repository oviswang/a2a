import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { crc32, deflateRawSync } from 'node:zlib'
import { sha256 } from '#core/util.ts'
import { zip } from '#domain/exports/build.ts'
import { KIND_FIELDS, VerifyError, costPerAccepted, verifyExport } from '../../tools/verify-export.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url)), at = (p: string) => join(root, p)
const reference = readFileSync(at('reference/fixtures/studio-export.zip'))
const dir = mkdtempSync(join(tmpdir(), 'a2a-verify-'))
after(() => {
  // Restore owner write permission only on test directories, after the read-only assertions.
  const allowCleanup = (d: string) => {
    chmodSync(d, 0o700)
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      if (entry.isDirectory() && !entry.isSymbolicLink()) allowCleanup(join(d, entry.name))
    }
  }
  allowCleanup(dir)
  rmSync(dir, { recursive: true, force: true })
})
let n = 0
const save = (b: Uint8Array) => { const p = join(dir, `${n++}.zip`); writeFileSync(p, b); return p }
const cli = (tool: string, ...args: string[]) => { const r = spawnSync(process.execPath, [at(`tools/${tool}.mjs`), ...args], { encoding: 'utf8' }); return { code: r.status, out: r.stdout + r.stderr } }
const python = (b: Uint8Array, org = 'studio') => spawnSync('python3', ['-B', at('reference/acceptance/verify_export.py'), save(b), org], { encoding: 'utf8' }).status

type Files = Map<string, Buffer>
const files = (): Files => new Map([...verifyExport(reference, 'studio').files].map(([k, v]) => [k, Buffer.from(v)]))
const parse = (f: Files, name: string) => JSON.parse(f.get(name)!.toString())
const put = (f: Files, name: string, v: unknown) => f.set(name, Buffer.from(JSON.stringify(v) + '\n'))
const resum = (f: Files): Files => { f.delete('SHA256SUMS'); return f.set('SHA256SUMS', Buffer.from([...f].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, b]) => `${sha256(b)}  ${k}\n`).join(''))) }
/** Applies an edit, then makes every checksum consistent again, as a careful forger would. */
const forged = (edit: (f: Files, manifest: any, evidence: any) => void): Promise<Buffer> => {
  const f = files(), m = parse(f, 'manifest.json'), e = parse(f, 'evidence.json')
  edit(f, m, e); put(f, 'manifest.json', m); put(f, 'evidence.json', e)
  return zip(resum(f))
}
const refused = (b: Uint8Array, code: string, opts = {}) => assert.throws(() => verifyExport(b, 'studio', opts), (e) => { assert(e instanceof VerifyError); assert.equal(e.code, code); return true })

interface Raw { name: string; data?: Buffer; mode?: number; deflate?: boolean; claim?: number; localName?: string }
/** Minimal zip writer that will write anything it is told to. */
function rawZip(entries: Raw[], { between = Buffer.alloc(0) } = {}): Buffer {
  const local: Buffer[] = [], central: Buffer[] = []
  let offset = 0
  for (const e of entries) {
    const data = e.data ?? Buffer.from('x\n'), body = e.deflate ? deflateRawSync(data) : data, name = Buffer.from(e.name), localName = Buffer.from(e.localName ?? e.name)
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50); h.writeUInt16LE(e.deflate ? 8 : 0, 8); h.writeUInt32LE(crc32(data), 14); h.writeUInt32LE(body.length, 18); h.writeUInt32LE(e.claim ?? data.length, 22); h.writeUInt16LE(localName.length, 26)
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50); c.writeUInt16LE(0x0314, 4); c.writeUInt16LE(e.deflate ? 8 : 0, 10); c.writeUInt32LE(crc32(data), 16); c.writeUInt32LE(body.length, 20); c.writeUInt32LE(e.claim ?? data.length, 24); c.writeUInt16LE(name.length, 28); c.writeUInt32LE(((e.mode ?? 0o100644) << 16) >>> 0, 38); c.writeUInt32LE(offset, 42)
    local.push(h, localName, body, between); central.push(c, name); offset += 30 + localName.length + body.length + between.length
  }
  const dirBytes = Buffer.concat(central), end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(dirBytes.length, 12); end.writeUInt32LE(offset, 16)
  return Buffer.concat([...local, dirBytes, end])
}

test('the reference package passes here and in verify_export.py, with the same costs', () => {
  const { summary } = verifyExport(reference, 'studio')
  assert.deepEqual([summary.versions, summary.capabilities, summary.feedback, summary.excluded, summary.evidence_status, summary.receipt], [11, 1, 1, 1, 'complete', 'not_checked'])
  assert.deepEqual(summary.costs.map((c) => c.minor_per_accepted), ['5000', '4500'])
  assert.equal(python(reference), 0)
  assert.equal(cli('verify-export', at('reference/fixtures/studio-export.zip'), 'studio').code, 0)
  assert.equal(python(reference, 'guild'), 1)
  assert.equal(cli('verify-export', at('reference/fixtures/studio-export.zip'), 'guild').code, 1)
})

test('payload rules equal the reference contract', () => {
  const schema = JSON.parse(readFileSync(at('reference/contracts/asset.schema.json'), 'utf8'))
  assert.deepEqual(KIND_FIELDS, Object.fromEntries(schema.oneOf.map((o: any) => [o.properties.kind.const, o.properties.payload.required])))
})

test('costs are exact fractions, and no accepted piece gives no cost', () => {
  assert.deepEqual([costPerAccepted(80000, 16), costPerAccepted(40000, 9), costPerAccepted(100, 0), costPerAccepted(0, 3)], ['5000', '40000/9', null, '0'])
})

test('[E05] a removed file or one changed byte fails with a non-zero exit, and undeclared files are never unpacked', async () => {
  const cases: [string, Buffer][] = []
  for (const name of files().keys()) { const f = files(); f.delete(name); cases.push([`without ${name}`, await zip(f)]) }
  const inFile = files(); const b = Buffer.from(inFile.get('assets/skill/2.json')!); b[b.length - 5]! ^= 1; inFile.set('assets/skill/2.json', b); cases.push(['byte in a file', await zip(inFile)])
  const raw = Buffer.from(reference); const k = raw.indexOf('synthetic-ledger-B'); raw[k]! ^= 1; cases.push(['byte in the archive', raw])
  const extra = files().set('assets/skill/run.sh', Buffer.from('#!/bin/sh\n')); cases.push(['undeclared file', await zip(extra)])
  for (const [what, bytes] of cases) {
    const path = save(bytes), out = join(dir, `out-${n}`)
    assert.equal(cli('verify-export', path, 'studio').code, 1, what)
    assert.equal(cli('restore-export', path, 'studio', out).code, 1, what)
    assert.equal(existsSync(out), false, `${what}: nothing written`)
  }
  assert.deepEqual(readdirSync(dir).filter((f) => !f.endsWith('.zip')), [], 'no partial folders')
  // The undeclared file is refused from its name alone: its content is broken, and that is never discovered.
  const f = files(), broken = rawZip([...[...f].map(([name, data]) => ({ name, data })), { name: 'notes.txt', data: Buffer.from('abc'), deflate: true, claim: 9 }])
  refused(broken, 'UNKNOWN_FILE')
})

test('unsafe archives are refused before any content is read', () => {
  const zipOf = (...e: Raw[]) => rawZip(e)
  for (const name of ['../evil', '/etc/passwd', 'a/../../b', 'a//b', './a', 'a\\b', 'C:evil', 'dir/']) refused(zipOf({ name }), 'UNSAFE_NAME')
  refused(zipOf({ name: 'link', mode: 0o120777 }), 'UNSAFE_ENTRY')
  refused(zipOf({ name: 'a.json' }, { name: 'a.json' }), 'DUPLICATE_ENTRY')
  refused(zipOf({ name: 'a.json' }, { name: 'A.json' }), 'DUPLICATE_ENTRY')
  refused(zipOf({ name: 'shown', localName: 'other' }), 'BAD_ZIP')
  refused(rawZip([{ name: 'a' }, { name: 'b' }], { between: Buffer.from('hidden') }), 'BAD_ZIP')
  refused(Buffer.concat([Buffer.from('prefix'), reference]), 'BAD_ZIP')
  refused(Buffer.concat([reference, Buffer.from('suffix')]), 'BAD_ZIP')
  refused(Buffer.from('not a zip'), 'BAD_ZIP')
  refused(reference.subarray(0, 2000), 'BAD_ZIP')
})

test('limits: 5000 entries and 64 MiB unpacked are reported clearly, without unpacking', () => {
  refused(rawZip(Array.from({ length: 5001 }, (_, i) => ({ name: `f${i}` }))), 'TOO_MANY_ENTRIES')
  refused(rawZip([{ name: 'a', claim: 40 * 1024 * 1024 }, { name: 'b', claim: 40 * 1024 * 1024 }]), 'TOO_LARGE')
  // Says it is small, unpacks to far more.
  refused(rawZip([{ name: 'manifest.json' }, { name: 'SHA256SUMS', data: Buffer.alloc(8 * 1024 * 1024), deflate: true, claim: 100 }]), 'BAD_ZIP')
  const r = cli('verify-export', save(rawZip([{ name: 'a', claim: 65 * 1024 * 1024 }])), 'studio')
  assert.equal(r.code, 1); assert.match(r.out, /TOO_LARGE.*64 MiB/)
})

test('counts, references, permissions, types and schema are checked even when every checksum is right', async () => {
  const edits: [string, (f: Files, m: any, e: any) => void][] = [
    ['BAD_COUNT', (_f, m) => { m.version_count = 12 }], ['BAD_COUNT', (_f, m) => { m.feedback_count = 0 }], ['BAD_COUNT', (_f, m) => { m.excluded_count = 2 }],
    ['BAD_REFERENCE', (_f, m) => { m.capabilities[0].optional.push('music@4') }], ['WRONG_ORG', (_f, m) => { m.versions[0].org = 'guild' }],
    ['NOT_PERMITTED', (_f, m) => { m.versions[0].export_allowed = false }], ['BAD_VERSION', (_f, m) => { m.versions.push(m.versions[0]); m.version_count++ }],
    ['BAD_VERSION', (_f, m) => { m.versions[0].path = m.versions[1].path }], ['BAD_FORMAT', (_f, m) => { m.format = 9 }],
    ['UNKNOWN_FILE', (f) => { f.set('assets/extra/1.json', Buffer.from('{}\n')) }],
    ['WRONG_ORG', (f) => { put(f, 'feedback.jsonl', { org: 'guild', ref: 'skill@1', note: 'x' }) }], ['BAD_REFERENCE', (f) => { put(f, 'feedback.jsonl', { org: 'studio', ref: 'hidden@1', note: 'x' }) }],
    ['UNSAFE_EXCLUSION', (f) => { put(f, 'excluded.jsonl', { org: 'studio', reason: 'restricted', ref: 'secret-plan@1' }) }],
    ['UNSAFE_EXCLUSION', (f) => { put(f, 'excluded.jsonl', { org: 'studio', reason: 'restricted', ref: 'redacted-01', title: '机密' }) }],
  ]
  const asset = (change: (row: any, v: any) => void) => (f: Files, m: any) => { const v = m.versions[0], row = parse(f, v.path); change(row, v); put(f, v.path, row); v.digest = sha256(f.get(v.path)!) }
  edits.push(['BAD_SCHEMA', asset((r) => { r.payload.extra = 'x' })], ['BAD_SCHEMA', asset((r) => { r.payload.source = '' })], ['BAD_SCHEMA', asset((r) => { delete r.payload.source })], ['BAD_SCHEMA', asset((r, v) => { r.kind = v.kind = 'gossip' })],
    ['BAD_SCHEMA', asset((r) => { r.scope = 'public' })], ['BAD_VERSION', asset((r) => { r.password = 'x' })], ['BAD_VERSION', asset((r) => { r.rights = 'other' })])
  for (const [code, edit] of edits) refused(await forged(edit), code)
})

test('[N22] a package that claims complete evidence fails once a permitted batch is removed and the checksums are rewritten', async () => {
  const drop = (i: number, alsoCount: boolean) => forged((_f, m, e) => { e.batches.splice(i, 1); if (alsoCount) m.batch_count-- })
  for (const i of [0, 1]) { refused(await drop(i, false), 'BAD_COUNT'); assert.equal(python(await drop(i, false)), 1) }
  // Rewriting the count as well still leaves a result without its figures.
  refused(await drop(1, true), 'EVIDENCE_INCOMPLETE')
  refused(await forged((_f, m, e) => { e.batches = []; m.batch_count = 0 }), 'EVIDENCE_INCOMPLETE')
  refused(await forged((_f, m, e) => { m.batch_count = 1; m.withheld_count = 1; e.withheld = [{ org: 'studio', id: 'withheld-01', recomputable: false, reason: 'detail_restricted' }]; e.batches.pop() }), 'EVIDENCE_INCOMPLETE')
  // A batch no result cites can be hidden from every internal check; only the receipt shows it.
  refused(await drop(0, true), 'RECEIPT_MISMATCH', { receipt: sha256(reference) })
})

test('[N24] changed amounts or batch versions that agree internally are refused by the trusted receipt, and nothing is restored', async () => {
  const receipt = sha256(reference)
  assert.equal(cli('verify-export', at('reference/fixtures/studio-export.zip'), 'studio', '--receipt', receipt).code, 0)
  for (const bytes of [await forged((_f, _m, e) => { e.batches[1].total_fen = 9000 }), await forged((_f, _m, e) => { e.batches[1].method = 'skill@1' })]) {
    const path = save(bytes), out = join(dir, `n24-${n}`)
    assert.equal(cli('verify-export', path, 'studio').code, 0, 'internally consistent, so only the receipt can tell')
    for (const args of [['verify-export', path, 'studio'], ['restore-export', path, 'studio', out]] as const) {
      const r = cli(args[0], ...args.slice(1), '--receipt', receipt)
      assert.equal(r.code, 1); assert.match(r.out, /RECEIPT_MISMATCH/)
    }
    assert.equal(existsSync(out), false)
  }
  assert.equal(cli('verify-export', at('reference/fixtures/studio-export.zip'), 'studio', '--receipt').code, 1, 'an empty receipt is not a skipped check')
  assert.equal(cli('verify-export', at('reference/fixtures/studio-export.zip'), 'studio', '--reciept', receipt).code, 2, 'a misspelled option is not ignored')
  // A genuine package restores content only.
  const out = join(dir, 'restored')
  assert.equal(cli('restore-export', at('reference/fixtures/studio-export.zip'), 'studio', out, '--receipt', receipt).code, 0)
  assert.deepEqual(JSON.parse(readFileSync(join(out, 'INDEX.json'), 'utf8')).not_restored, ['accounts', 'memberships', 'permissions', 'credentials'])
})

test('evidence: invalid figures, mixed units and false claims are refused', async () => {
  const cases: [string, (m: any, e: any) => void][] = [
    ['BAD_EVIDENCE', (_m, e) => { e.batches[1].accepted = 21 }], ['BAD_EVIDENCE', (_m, e) => { e.batches[1].total_fen = 1.5 }], ['BAD_EVIDENCE', (_m, e) => { e.batches[1].total_fen = null }],
    ['BAD_EVIDENCE', (_m, e) => { e.batches[1].currency = 'USD' }], ['BAD_EVIDENCE', (_m, e) => { e.batches[1].org = 'guild' }], ['BAD_REFERENCE', (_m, e) => { e.batches[1].method = 'bad@99' }],
    ['BAD_EVIDENCE', (_m, e) => { e.batches[1].synthetic = false }], ['BAD_EVIDENCE', (_m, e) => { e.batches[1].market = ' ' }], ['EVIDENCE_INCOMPLETE', (m) => { m.evidence_status = 'partial' }],
    ['BAD_EVIDENCE', (_m, e) => { e.batches[1].batch = 'demo-A'; e.batches[1].source = 'synthetic-ledger-A' }],
  ]
  for (const [code, edit] of cases) refused(await forged((_f, m, e) => edit(m, e)), code)
  const zero = verifyExport(await forged((_f, _m, e) => { e.batches[1].accepted = 0 }), 'studio')
  assert.equal(zero.summary.costs[1]!.minor_per_accepted, null)
})

test('partial, unavailable, several currencies and real data are accepted when they say so', async () => {
  const partial = await forged((_f, m, e) => {
    e.synthetic = false; delete e.batches[0].total_fen; Object.assign(e.batches[0], { currency: 'JPY', total_minor: 40000, accepted: 9, synthetic: false })
    e.withheld = [{ id: 'withheld-01', org: 'studio', recomputable: false, reason: 'detail_restricted' }]; m.withheld_count = 1; m.evidence_status = 'partial'
  })
  const { summary } = verifyExport(partial, 'studio')
  assert.deepEqual([summary.evidence_status, summary.withheld, summary.costs.map((c) => [c.currency, c.minor_per_accepted])], ['partial', 1, [['JPY', '40000/9'], ['CNY', '4500']]])
  const none = await forged((_f, m, e) => { e.synthetic = false; e.batches = []; m.batch_count = 0; e.withheld = [{ id: 'withheld-01', org: 'studio', ref: 'outcome@1', recomputable: false, reason: 'not_recorded' }]; m.withheld_count = 1; m.evidence_status = 'unavailable' })
  assert.equal(verifyExport(none, 'studio').summary.evidence_status, 'unavailable')
  // A marker may not name a restricted source, claim to be recomputable, or carry extra figures.
  for (const [code, w] of [['UNSAFE_EXCLUSION', { source: 'ledger-x', batch: 'b' }], ['BAD_EVIDENCE', { recomputable: true }], ['BAD_EVIDENCE', { accepted: 0 }]] as const) {
    refused(await forged((_f, m, e) => { e.withheld = [{ id: 'withheld-01', org: 'studio', recomputable: false, reason: 'detail_restricted', ...w }]; m.withheld_count = 1; m.evidence_status = 'partial' }), code)
  }
})

test('format 2 stays readable, and types it does not know are reported rather than trusted', async () => {
  const f = files(), m = parse(f, 'manifest.json')
  f.delete('evidence.json'); m.format = 2; delete m.evidence_status; delete m.batch_count; put(f, 'manifest.json', m)
  const old = await zip(resum(f))
  assert.equal(python(old), 0)
  assert.deepEqual([verifyExport(old, 'studio').summary.format, verifyExport(old, 'studio').summary.unrecognized], [2, []])
  const row = parse(f, 'assets/knowledge/1.json'); row.kind = 'playbook'; put(f, 'assets/knowledge/1.json', row)
  Object.assign(m.versions[0], { kind: 'playbook', digest: sha256(f.get('assets/knowledge/1.json')!) }); put(f, 'manifest.json', m)
  assert.deepEqual(verifyExport(await zip(resum(f)), 'studio').summary.unrecognized, ['knowledge@1'])
})

test('restore: a new read-only folder, never an existing one; the tools need only their own two files', () => {
  const tools = join(dir, 'tools-only'), out = join(dir, 'copy')
  cpSync(at('tools'), tools, { recursive: true, filter: (p) => !p.endsWith('.mts') })
  const zipPath = save(reference), run = (target: string) => spawnSync(process.execPath, [join(tools, 'restore-export.mjs'), zipPath, 'studio', target], { cwd: dir, env: {}, encoding: 'utf8' })
  assert.equal(run(out).status, 0)
  assert.equal(statSync(join(out, 'assets/skill/2.json')).mode & 0o222, 0); assert.equal(statSync(out).mode & 0o222, 0)
  assert.match(run(out).stderr, /TARGET_EXISTS/)
  for (const f of ['verify-export.mjs', 'restore-export.mjs']) {
    const imports = [...readFileSync(at(`tools/${f}`), 'utf8').matchAll(/^import .* from '([^']+)'/gm)].map((m) => m[1]!)
    assert(imports.every((i) => i.startsWith('node:') || i === './verify-export.mjs'), imports.join()); assert(!imports.some((i) => /net|http|dns|tls|child/.test(i)))
  }
  execFileSync('chmod', ['-R', 'u+w', out])
})
