#!/usr/bin/env node
/**
 * Rebuilds a read-only folder from a verified package, offline. Keep verify-export.mjs next to this file.
 *   node restore-export.mjs <package.zip> <org> <new folder> [--receipt <sha256 shown by export_status>]
 * Nothing is written unless every check passes. Restores content and an index only: no accounts,
 * memberships, permissions or credentials, and holding the folder grants no access to any service.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { VerifyError, describe, parseArgs, readPackage, runTool, verifyExport } from './verify-export.mjs'

const line = (s) => String(s).replace(/\s+/g, ' ')

export function buildIndex({ files, manifest: m, summary }) {
  const body = (path) => JSON.parse(new TextDecoder().decode(files.get(path)))
  const versions = m.versions.map((v) => ({ ref: `${v.asset_id}@${v.revision}`, kind: v.kind, title: body(v.path).title, author_alias: v.author_alias, rights: v.rights, status: v.status ?? 'unknown', path: v.path, digest: v.digest }))
  const pathOf = new Map(versions.map((v) => [v.ref, v.path]))
  const capabilities = m.capabilities.map((c) => ({ ref: `${c.id}@${c.revision}`, title: c.title ?? c.id, scope: c.scope, status: c.status,
    ...Object.fromEntries(['required', 'evidence', 'optional'].map((k) => [k, c[k].map((ref) => ({ ref, path: pathOf.get(ref) }))])) }))
  // The templates themselves stand in manifest.json.
  const deliveries = (m.deliveries ?? []).map((d) => ({ ref: `${d.id}@${d.revision}`, capability: d.capability, form: d.form, required_checks: d.required_checks, context_refs: d.context_refs, author_alias: d.author_alias, digest: d.digest }))
  const documents = (m.texts ?? []).map(({ text: _, ...x }) => x)
  return { ...summary, not_restored: ['accounts', 'memberships', 'permissions', 'credentials'], capability_index: capabilities, delivery_index: deliveries, ...(documents.length ? { text_index: documents } : {}), version_index: versions }
}

const markdown = (i) => [`# ${line(i.org)} 离线资料`, '', `快照 ${line(i.snapshot_at)} · 证据 ${i.evidence_status} · 只读，不含账号、成员和凭据。`, '', '## 能力', '',
  ...i.capability_index.flatMap((c) => [`- ${c.ref} ${line(c.title)}（${line(c.status)}）`, ...['required', 'evidence', 'optional'].flatMap((k) => c[k].map((r) => `  - ${k}: [${r.ref}](${r.path})`))]),
  ...(i.delivery_index.length ? ['', '## 交付形式', '', '模板正文在 [manifest.json](manifest.json) 的 deliveries 里。', '', ...i.delivery_index.map((d) => `- ${line(d.ref)} ${line(d.capability)} · ${d.form}`)] : []),
  ...(i.text_index ? ['', '## 共用的表格和长文', '', '内容在 [manifest.json](manifest.json) 的 texts 里。', '', ...i.text_index.map((x) => `- ${line(x.ref)} ${x.form === 'table' ? '表格' : '长文'}`)] : []),
  ...(i.standards ?? []).flatMap((s) => ['', `## ${line(s.title.zh)}（${line(s.ref)}）`, '', line(s.note.zh), '', line(s.note.en), '', ...s.points.map((p, n) => `${n + 1}. ${line(p.zh)} ${line(p.en)}`)]),
  '', '## 版本', '', ...i.version_index.map((v) => `- [${v.ref}](${v.path}) ${v.kind} · ${line(v.title)} · ${line(v.author_alias)} · ${line(v.rights)}`), ''].join('\n')

/** Verifies, then writes into a new folder in one step. An existing folder is never touched. */
export function restoreExport(bytes, org, target, opts = {}) {
  const verified = verifyExport(bytes, org, opts), out = resolve(target)
  if (existsSync(out)) throw new VerifyError('TARGET_EXISTS', '目标目录已存在，请换一个新目录。')
  const index = buildIndex(verified)
  mkdirSync(dirname(out), { recursive: true })
  const staging = mkdtempSync(join(dirname(out), `.${basename(out)}-`)), folders = new Set([staging])
  try {
    for (const [name, body] of [...verified.files, ['INDEX.json', JSON.stringify(index, null, 2) + '\n'], ['INDEX.md', markdown(index)]]) {
      const path = join(staging, name)
      for (let d = dirname(path); d !== staging; d = dirname(d)) folders.add(d)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, body, { flag: 'wx', mode: 0o444 })
    }
    folders.delete(staging)
    for (const d of folders) chmodSync(d, 0o555)
    renameSync(staging, out)
    chmodSync(out, 0o555)
  } catch (e) {
    for (const d of folders) if (existsSync(d)) chmodSync(d, 0o755)
    rmSync(staging, { recursive: true, force: true })
    throw e
  }
  return index
}

runTool(import.meta, '用法：node restore-export.mjs <压缩包> <组织> <新目录> [--receipt <摘要>]', (argv) => {
  const p = parseArgs(argv, 3)
  if (!p) return null
  const index = restoreExport(readPackage(p.args[0]), p.args[1], p.args[2], p.opts)
  return `${describe(index)}\n已在新目录重建 ${index.versions} 个版本和 ${index.capabilities} 项能力的只读索引。未恢复账号、成员、权限和凭据。`
})
