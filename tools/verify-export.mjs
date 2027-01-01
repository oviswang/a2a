#!/usr/bin/env node
/**
 * Offline check of an A2A.FUN organization package. Needs only Node and this one file: no network, no service.
 *   node verify-export.mjs <package.zip> <org> [--receipt <sha256 shown by export_status>]
 * The digests inside a package only prove that it agrees with itself. Only the receipt, which comes
 * from the service, shows that nobody rewrote the package. Passing never grants access to anything.
 */
import { createHash } from 'node:crypto'
import { readFileSync, realpathSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { crc32, inflateRawSync } from 'node:zlib'

export const MAX_ENTRIES = 5000
export const MAX_UNPACKED = 64 * 1024 * 1024
const MAX_FILE = MAX_UNPACKED + 4 * 1024 * 1024          // payload limit plus zip headers

/** Minimal payload per type; mirrors reference/contracts/asset.schema.json (a test keeps them equal). */
export const KIND_FIELDS = {
  knowledge: ['source', 'valid_from', 'scope'], skill: ['inputs', 'steps', 'outputs'], workflow: ['sequence', 'human_gate', 'recovery'],
  judgment: ['rubric', 'pass_example', 'fail_example'], success: ['context', 'method_ref', 'evidence'], failure: ['repro', 'expected', 'observed'],
  decision: ['choice', 'alternative', 'revisit'], outcome: ['batch', 'metric', 'source'], resource: ['resource_ref', 'allowed_use', 'expires_at'],
  learning: ['problem_ref', 'verification', 'rollback_ref'],
}
const ASSET_FIELDS = ['org', 'asset_id', 'kind', 'revision', 'title', 'author_alias', 'scope', 'rights', 'export_allowed', 'payload']
const MIRRORED = ['asset_id', 'revision', 'org', 'export_allowed', 'rights', 'author_alias', 'kind']

export class VerifyError extends Error {
  constructor(code, message, at = '') { super(message + (at ? `（${at}）` : '')); this.code = code }
}
const check = (ok, code, message, at) => { if (!ok) throw new VerifyError(code, message, at) }
const sha256 = (b) => createHash('sha256').update(b).digest('hex')
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const isText = (v) => typeof v === 'string' && v.trim() !== ''
const isCount = (v) => Number.isSafeInteger(v) && v >= 0
const sameKeys = (o, keys) => isObject(o) && Object.keys(o).length === keys.length && keys.every((k) => Object.hasOwn(o, k))

/** Reads the directory of a zip strictly and unpacks nothing. Hidden, overlapping or linked entries are errors. */
function openZip(buf) {
  check(buf.length <= MAX_FILE, 'TOO_LARGE', '压缩包超过大小上限。')
  let end = buf.length - 22
  while (end >= 0 && end >= buf.length - 22 - 0xffff && !(buf.readUInt32LE(end) === 0x06054b50 && end + 22 + buf.readUInt16LE(end + 20) === buf.length)) end--
  check(end >= 0 && buf.length >= 22 && buf.readUInt32LE(end) === 0x06054b50, 'BAD_ZIP', '不是完整的 zip 文件。')
  const count = buf.readUInt16LE(end + 10), size = buf.readUInt32LE(end + 12), start = buf.readUInt32LE(end + 16)
  check(count > 0 && count <= MAX_ENTRIES, 'TOO_MANY_ENTRIES', `文件数必须在 1 到 ${MAX_ENTRIES} 之间。`)
  check(buf.readUInt32LE(end + 4) === 0 && buf.readUInt16LE(end + 8) === count && start + size === end, 'BAD_ZIP', 'zip 目录不完整。')
  const entries = new Map(), folded = new Set()
  let at = start, total = 0
  for (let i = 0; i < count; i++) {
    check(at + 46 <= end && buf.readUInt32LE(at) === 0x02014b50, 'BAD_ZIP', 'zip 目录不完整。')
    const u16 = (o) => buf.readUInt16LE(at + o), u32 = (o) => buf.readUInt32LE(at + o)
    const next = at + 46 + u16(28) + u16(30) + u16(32)
    check(next <= end, 'BAD_ZIP', 'zip 目录不完整。')
    const rawName = buf.subarray(at + 46, at + 46 + u16(28)), name = rawName.toString('latin1')
    check(/^[a-zA-Z0-9._/-]+$/.test(name) && name.split('/').every((p) => p !== '' && p !== '.' && p !== '..'), 'UNSAFE_NAME', '包里有不安全的文件路径。')
    const type = (u32(38) >>> 16) & 0o170000
    check(type === 0 || type === 0o100000, 'UNSAFE_ENTRY', '包里有链接或特殊文件。', name)
    check(!folded.has(name.toLowerCase()), 'DUPLICATE_ENTRY', '包里有重复的文件。', name)
    check((u16(8) & 1) === 0 && (u16(10) === 0 || u16(10) === 8), 'BAD_ZIP', '不支持加密或特殊压缩。', name)
    const e = { name, flags: u16(8), method: u16(10), crc: u32(16), packed: u32(20), size: u32(24), offset: u32(42) }
    total += e.size
    check(total <= MAX_UNPACKED, 'TOO_LARGE', '解压后超过 64 MiB 上限。')
    check(e.offset + 30 <= start && buf.readUInt32LE(e.offset) === 0x04034b50, 'BAD_ZIP', '文件头不正确。', name)
    const nameLength = buf.readUInt16LE(e.offset + 26)
    e.data = e.offset + 30 + nameLength + buf.readUInt16LE(e.offset + 28)
    check(buf.subarray(e.offset + 30, e.offset + 30 + nameLength).equals(rawName) && e.data + e.packed <= start, 'BAD_ZIP', '文件头与目录不一致。', name)
    folded.add(name.toLowerCase()); entries.set(name, e); at = next
  }
  check(at === end, 'BAD_ZIP', 'zip 目录不完整。')
  let cursor = 0                                          // every byte must belong to a listed entry
  for (const e of [...entries.values()].sort((a, b) => a.offset - b.offset)) {
    const gap = e.offset - cursor
    check(gap === 0, 'BAD_ZIP', '包里有未列出的数据。')
    cursor = e.data + e.packed
    if (e.flags & 8) cursor += buf.readUInt32LE(cursor) === 0x08074b50 ? 16 : 12
  }
  check(cursor === start, 'BAD_ZIP', '包里有未列出的数据。')
  return {
    names: [...entries.keys()],
    read(name) {
      const e = entries.get(name), packed = buf.subarray(e.data, e.data + e.packed)
      let out
      try { out = e.method === 0 ? packed : inflateRawSync(packed, { maxOutputLength: Math.max(e.size, 1) }) } catch { check(false, 'BAD_ZIP', '文件内容损坏。', name) }
      check(out.length === e.size && crc32(out) === e.crc, 'BAD_ZIP', '文件内容损坏。', name)
      return out
    },
  }
}

const text = (b, name) => { try { return new TextDecoder('utf-8', { fatal: true }).decode(b) } catch { return check(false, 'BAD_TEXT', '文件不是有效的 UTF-8。', name) } }
const json = (s, name) => { try { return JSON.parse(s) } catch { return check(false, 'BAD_JSON', '文件不是有效的 JSON。', name) } }
const linesOf = (s) => (s === '' ? [] : s.replace(/\n$/, '').split('\n'))

/** Checks everything about a package given its names and a reader. Returns a content-free summary and the verified files. */
export function verifyFiles({ names, read }, org) {
  check(names.length > 0 && names.length <= MAX_ENTRIES && new Set(names).size === names.length, 'TOO_MANY_ENTRIES', '文件数不正确。')
  check(names.includes('SHA256SUMS') && names.includes('manifest.json'), 'MISSING_FILE', '缺少清单或校验和文件。')
  // Coverage is settled from names alone, so a file nobody declared is never read.
  const sums = new Map(), files = new Map([['SHA256SUMS', read('SHA256SUMS')]])
  for (const line of linesOf(text(files.get('SHA256SUMS'), 'SHA256SUMS'))) {
    const m = /^([0-9a-f]{64}) {2}(\S+)$/.exec(line)
    check(m && !sums.has(m[2]) && m[2] !== 'SHA256SUMS', 'BAD_CHECKSUMS', '校验和文件格式不正确。')
    check(names.includes(m[2]), 'MISSING_FILE', '校验和列出的文件不在包里。')
    sums.set(m[2], m[1])
  }
  check(sums.size === names.length - 1, 'UNKNOWN_FILE', '包里有未登记的文件。')
  for (const [name, digest] of sums) {
    const body = read(name)
    check(sha256(body) === digest, 'BAD_DIGEST', '文件内容与校验和不一致。', name)
    files.set(name, body)
  }

  const load = (name) => json(text(files.get(name), name), name)
  const rowsOf = (name) => linesOf(text(files.get(name), name)).map((x) => json(x, name))
  const m = load('manifest.json')
  check(isObject(m) && m.org === org, 'WRONG_ORG', '这个包不属于指定的组织。')
  check(m.format === 2 || m.format === 3, 'BAD_FORMAT', '不支持这个包格式。')
  check(Array.isArray(m.versions) && Array.isArray(m.capabilities) && m.versions.length === m.version_count, 'BAD_COUNT', '版本数与清单不一致。')

  const expected = new Set(['manifest.json', 'feedback.jsonl', 'excluded.jsonl', ...(m.format === 3 ? ['evidence.json'] : [])])
  for (const name of expected) check(sums.has(name), 'MISSING_FILE', '缺少必要文件。', name)
  const refs = new Set(), outcomes = [], unrecognized = []
  for (const v of m.versions) {
    check(isObject(v) && /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(v.asset_id) && Number.isSafeInteger(v.revision) && v.revision >= 1, 'BAD_VERSION', '清单里的版本不正确。')
    const ref = `${v.asset_id}@${v.revision}`
    check(!refs.has(ref), 'BAD_VERSION', '清单里有重复版本。', ref)
    check(v.path === `assets/${v.asset_id}/${v.revision}.json` && sums.get(v.path) === v.digest, 'BAD_VERSION', '版本文件与清单不一致。', ref)
    check(v.org === org, 'WRONG_ORG', '包里混入了其他组织的内容。', ref)
    check(v.export_allowed === true && isText(v.rights), 'NOT_PERMITTED', '版本没有导出许可。', ref)
    const row = load(v.path)
    check(sameKeys(row, ASSET_FIELDS) && MIRRORED.every((k) => row[k] === v[k]), 'BAD_VERSION', '版本内容与清单不一致。', ref)
    check(isText(row.title) && isText(row.author_alias) && isText(row.kind) && (row.scope === 'org' || row.scope === 'restricted') && isObject(row.payload), 'BAD_SCHEMA', '版本字段不符合要求。', ref)
    const fields = Object.hasOwn(KIND_FIELDS, row.kind) ? KIND_FIELDS[row.kind] : undefined
    const valid = fields !== undefined && sameKeys(row.payload, fields) && fields.every((f) => typeof row.payload[f] === 'string' && row.payload[f] !== '')
    // Old packages may hold types this version does not know. They are reported, never treated as valid.
    if (!valid) { check(m.format === 2, 'BAD_SCHEMA', '版本内容不符合该类型的要求。', ref); unrecognized.push(ref) }
    if (row.kind === 'outcome' && valid) outcomes.push({ ref, ...row.payload })
    refs.add(ref); expected.add(v.path)
  }
  check(expected.size === sums.size, 'UNKNOWN_FILE', '包里有清单之外的文件。')

  const capRefs = new Set()
  for (const c of m.capabilities) {
    check(isObject(c) && c.org === org && isText(c.id) && Number.isSafeInteger(c.revision) && !capRefs.has(`${c.id}@${c.revision}`), 'BAD_CAPABILITY', '能力条目不正确。')
    const used = ['required', 'evidence', 'optional'].map((k) => c[k])
    check(used.every(Array.isArray) && used.flat().every((r) => refs.has(r)), 'BAD_REFERENCE', '能力引用了包里没有的版本。', `${c.id}@${c.revision}`)
    capRefs.add(`${c.id}@${c.revision}`)
  }
  // Packages made before delivery forms were included do not mention them at all.
  const deliveries = m.deliveries ?? [], forms = new Set()
  check(Array.isArray(deliveries) && deliveries.length === (m.delivery_count ?? 0), 'BAD_COUNT', '交付形式数与清单不一致。')
  for (const d of deliveries) {
    check(isObject(d) && d.org === org && isText(d.id) && Number.isSafeInteger(d.revision) && d.revision >= 1 && !forms.has(`${d.id}@${d.revision}`), 'BAD_DELIVERY', '交付形式条目不正确。')
    const ref = `${d.id}@${d.revision}`
    check(['full', 'compact', 'context_only'].includes(d.form) && typeof d.template === 'string' && (d.form === 'context_only') === (d.template === '') && Array.isArray(d.required_checks) && d.required_checks.every(isText)
      && (d.author_alias === null || isText(d.author_alias)) && /^[0-9a-f]{64}$/.test(d.digest), 'BAD_DELIVERY', '交付形式的内容不正确。', ref)
    check(capRefs.has(d.capability) && Array.isArray(d.context_refs) && d.context_refs.every((r) => refs.has(r)), 'BAD_REFERENCE', '交付形式引用了包里没有的版本。', ref)
    forms.add(ref)
  }
  const node = (s) => typeof s === 'string' && ((s.startsWith('asset:') && refs.has(s.slice(6))) || (s.startsWith('capability:') && capRefs.has(s.slice(11))))
  for (const l of m.links ?? []) check(isObject(l) && node(l.src) && node(l.dst), 'BAD_REFERENCE', '关联指向包里没有的版本。')
  for (const [ref, d] of Object.entries(m.details ?? {})) check(refs.has(ref) && isObject(d), 'BAD_REFERENCE', '补充说明指向包里没有的版本。')

  // The tables and long texts that colleagues keep: each as it was when the package was made. A package without any does not mention them.
  const texts = m.texts ?? [], kept = new Set(), formOf = (ref) => (Object.hasOwn(m.details ?? {}, ref) ? m.details[ref].document?.form : undefined)
  check(Array.isArray(texts), 'BAD_DOCUMENT', '表格和长文的清单不正确。')
  for (const x of texts) {
    check(sameKeys(x, ['ref', 'form', 'change', 'digest', 'text']) && refs.has(x.ref) && !kept.has(x.ref) && ['table', 'text'].includes(x.form) && formOf(x.ref) === x.form && Number.isSafeInteger(x.change) && x.change >= 1 && isText(x.text), 'BAD_DOCUMENT', '表格或长文的条目不正确。')
    check(sha256(x.text) === x.digest, 'BAD_DIGEST', '表格或长文的内容与摘要不一致。', x.ref)
    kept.add(x.ref)
  }
  check([...refs].every((ref) => formOf(ref) === undefined || kept.has(ref)), 'BAD_DOCUMENT', '缺少表格或长文的内容。')

  const feedback = rowsOf('feedback.jsonl'), excluded = rowsOf('excluded.jsonl')
  check(feedback.length === m.feedback_count && excluded.length === m.excluded_count, 'BAD_COUNT', '反馈数或排除数与清单不一致。')
  check([...feedback, ...excluded].every((r) => isObject(r) && r.org === org), 'WRONG_ORG', '包里混入了其他组织的内容。')
  // Standards that the service provided. Those of the organization itself are versions like any other.
  const standards = m.standards ?? [], both = (x) => sameKeys(x, ['zh', 'en']) && isText(x.zh) && isText(x.en), named = new Set(feedback.filter((r) => r.rubric !== undefined).map((r) => r.rubric))
  check(Array.isArray(standards) && standards.every((s) => sameKeys(s, ['ref', 'title', 'note', 'points']) && typeof s.ref === 'string' && /^a2a:[a-z-]{1,60}@[1-9]\d{0,5}$/.test(s.ref) && both(s.title) && both(s.note) && Array.isArray(s.points) && s.points.length > 0 && s.points.every(both)), 'BAD_STANDARD', '通用标准的内容不正确。')
  check(new Set(standards.map((s) => s.ref)).size === standards.length && standards.length === named.size && standards.every((s) => named.has(s.ref)), 'BAD_REFERENCE', '通用标准与复验记录不一致。')
  let evidence = { status: 'not_included', costs: [], withheld: 0, repeated: 0 }
  if (m.format === 3) {
    check(feedback.every((r) => refs.has(r.ref) || capRefs.has(r.ref)), 'BAD_REFERENCE', '反馈指向包里没有的版本。')
    check(excluded.every((r) => /^[a-z][a-z_]{0,59}$/.test(r.reason) && /^redacted-\d{2,}$/.test(r.ref) && Object.keys(r).every((k) => ['org', 'reason', 'ref', 'type'].includes(k))), 'UNSAFE_EXCLUSION', '排除清单泄露了受限条目。')
    evidence = checkEvidence(load('evidence.json'), m, org, refs, capRefs, outcomes)
  }
  return {
    files, manifest: m,
    summary: { org, format: m.format, snapshot_at: m.snapshot_at ?? null, versions: refs.size, capabilities: capRefs.size, deliveries: forms.size, feedback: feedback.length, excluded: excluded.length,
      evidence_status: evidence.status, withheld: evidence.withheld, costs: evidence.costs, repeated_pieces: evidence.repeated, unrecognized, ...(texts.length ? { texts: texts.length } : {}), ...(standards.length ? { standards } : {}) },
  }
}

const gcd = (a, b) => (b ? gcd(b, a % b) : a)
/** Exact cost of one accepted piece in minor units ("5000" or "40000/9"), or null when nothing was accepted. */
export function costPerAccepted(totalMinor, accepted) {
  if (accepted === 0) return null
  const n = BigInt(totalMinor), d = BigInt(accepted), g = gcd(n, d)
  return d / g === 1n ? String(n / g) : `${n / g}/${d / g}`
}

const WITHHELD_KEYS = ['id', 'org', 'recomputable', 'reason', 'ref', 'source', 'batch', 'missing', 'metric']
function checkEvidence(e, m, org, refs, capRefs, outcomes) {
  check(isObject(e) && e.org === org && Array.isArray(e.batches) && typeof e.synthetic === 'boolean', 'BAD_EVIDENCE', '证据文件不正确。')
  const repeated = e.pieces_in_several_batches ?? 0
  check(isCount(repeated), 'BAD_EVIDENCE', '重复作品数不正确。')
  const withheld = e.withheld ?? [], known = new Set(), costs = []
  check(Array.isArray(withheld) && e.batches.length === m.batch_count && withheld.length === (m.withheld_count ?? 0), 'BAD_COUNT', '批次数与清单不一致。')
  const key = (r) => JSON.stringify([r.source, r.batch])
  for (const b of e.batches) {
    check(isObject(b) && b.org === org && !known.has(key(b)), 'BAD_EVIDENCE', '批次重复或不属于该组织。')
    check(['currency', 'definition', 'market', 'cohort', 'batch', 'source'].every((k) => isText(b[k])), 'BAD_EVIDENCE', '批次缺少口径说明。')
    check(b.method_type === 'capability' ? capRefs.has(b.method) : refs.has(b.method), 'BAD_REFERENCE', '批次使用的方法不在包里。')
    // CNY keeps the original field name; other currencies must not be read as fen.
    const field = b.currency === 'CNY' ? 'total_fen' : 'total_minor'
    check(/^[A-Z]{3}$/.test(b.currency) && !Object.hasOwn(b, b.currency === 'CNY' ? 'total_minor' : 'total_fen'), 'BAD_EVIDENCE', '批次币种或单位不正确。')
    check([field, 'submitted', 'accepted', 'window_days', 'rework_min'].every((k) => isCount(b[k])) && b.window_days > 0 && b.accepted <= b.submitted, 'BAD_EVIDENCE', '批次数字不正确。')
    check(b.recomputable !== false && (e.synthetic !== true || b.synthetic !== false), 'BAD_EVIDENCE', '批次标记互相矛盾。')
    known.add(key(b))
    costs.push({ source: b.source, batch: b.batch, currency: b.currency, minor_per_accepted: costPerAccepted(b[field], b.accepted) })
  }
  const covered = new Set(known)
  for (const w of withheld) {
    check(isObject(w) && w.org === org && w.recomputable === false && /^[a-z][a-z_]{0,59}$/.test(w.reason) && Object.keys(w).every((k) => WITHHELD_KEYS.includes(k)), 'BAD_EVIDENCE', '不可重算的条目标注不正确。')
    check(w.reason !== 'detail_restricted' || !['source', 'batch', 'ref'].some((k) => Object.hasOwn(w, k)), 'UNSAFE_EXCLUSION', '受限批次泄露了来源。')
    check(w.source === undefined || !known.has(key(w)), 'BAD_EVIDENCE', '同一批次既可重算又不可重算。')
    if (w.ref !== undefined) { check(refs.has(w.ref), 'BAD_REFERENCE', '证据标注指向包里没有的版本。'); covered.add(w.ref) }
    if (w.source !== undefined) covered.add(key(w))
  }
  const status = e.batches.length === 0 ? 'unavailable' : withheld.length ? 'partial' : 'complete'
  check(m.evidence_status === status, 'EVIDENCE_INCOMPLETE', '证据完整性的声明与实际内容不符。')
  for (const o of outcomes) check(covered.has(key(o)) || covered.has(o.ref), 'EVIDENCE_INCOMPLETE', '业务结果缺少对应的批次明细。', o.ref)
  return { status, costs, withheld: withheld.length, repeated }
}

/** Verifies the bytes of one package. With `receipt`, the whole package must match it before anything else is looked at. */
export function verifyExport(bytes, org, { receipt } = {}) {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), digest = sha256(buf)
  if (receipt !== undefined) check(/^[0-9a-f]{64}$/.test(receipt) && digest === receipt, 'RECEIPT_MISMATCH', '整包摘要与可信回执不一致。')
  const out = verifyFiles(openZip(buf), org)
  return { ...out, summary: { ...out.summary, package_digest: digest, receipt: receipt === undefined ? 'not_checked' : 'matched' } }
}

export function readPackage(path) {
  let size
  try { size = statSync(path).size } catch { check(false, 'MISSING_FILE', '找不到压缩包。') }
  check(size <= MAX_FILE, 'TOO_LARGE', '压缩包超过大小上限。')
  return readFileSync(path)
}
/** Splits `--receipt <digest>` from positional arguments. A misspelled option must not silently skip the check. */
export function parseArgs(argv, positional) {
  const args = [], opts = {}
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--receipt') { opts.receipt = argv[++i] ?? '' } else if (argv[i].startsWith('--')) return null
    else args.push(argv[i])
  }
  return args.length === positional ? { args, opts } : null
}
const printable = (s) => s.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '?')   // names come from the package, not from us
export const describe = (s) => [
  `通过：组织 ${s.org}，格式 ${s.format}，版本 ${s.versions}，能力 ${s.capabilities}，交付形式 ${s.deliveries}，反馈 ${s.feedback}，排除 ${s.excluded}`,
  ...(s.texts ? [`其中共用的表格和长文 ${s.texts} 份，内容在 manifest.json 的 texts 里。`] : []),
  `证据：${s.evidence_status}，可重算批次 ${s.costs.length}，不可重算 ${s.withheld}`,
  ...(s.repeated_pieces ? [`  有 ${s.repeated_pieces} 件作品列在多个批次里，各批数字不能直接相加。`] : []),
  ...s.costs.map((c) => `  ${printable(c.source)} / ${printable(c.batch)}：每件合格 ${c.minor_per_accepted ?? '无（没有合格件）'}${c.minor_per_accepted === null ? '' : ` ${c.currency} 最小单位`}`),
  ...(s.unrecognized.length ? [`有 ${s.unrecognized.length} 个版本类型未识别或内容不合要求，需要人工确认。`] : []),
  ...(s.standards ?? []).flatMap((x) => [`有复验按通用标准进行：${printable(x.ref)}`, ...['zh', 'en'].flatMap((l) => [`  ${printable(x.title[l])} ${l === 'en' ? '- ' : ''}${printable(x.note[l])}`, ...x.points.map((p, n) => `    ${n + 1}. ${printable(p[l])}`)])]),
  `整包摘要：${s.package_digest}`,
  s.receipt === 'matched' ? '已与可信回执核对一致。' : '未核对可信回执：只能说明包内一致，不能说明没有被整体改写。',
].join('\n')

/** Runs a command line tool: 0 passed, 1 rejected, 2 wrong usage. */
export function runTool(meta, usage, main) {
  if (!process.argv[1] || realpathSync(process.argv[1]) !== fileURLToPath(meta.url)) return
  try { const out = main(process.argv.slice(2)); if (out === null) { console.error(usage); process.exitCode = 2 } else console.log(out) } catch (e) {
    console.error(e instanceof VerifyError ? `未通过 ${e.code}：${e.message}` : `未通过 ERROR：无法处理这个包（${e?.code ?? 'UNKNOWN'}）。`)
    process.exitCode = 1
  }
}
runTool(import.meta, '用法：node verify-export.mjs <压缩包> <组织> [--receipt <摘要>]', (argv) => {
  const p = parseArgs(argv, 2)
  return p && describe(verifyExport(readPackage(p.args[0]), p.args[1], p.opts).summary)
})
