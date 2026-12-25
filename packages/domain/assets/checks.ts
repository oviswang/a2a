/** Checks on what people send: dangerous content, content from another org, and references. */
import type { Ctx } from '#core/types.ts'
import { fail } from '#core/errors.ts'
import { parseRef } from '#core/util.ts'
import { lacksReproducer, unsafe, versionRefs, type Kind, type Problem } from '#contracts/kinds.ts'
import { accessParams, isKeeper } from '../access.ts'
import type { Obj } from './common.ts'

export interface Origin { org_id?: string }
const EVERYDAY = new Set(['READ', 'WRITE', 'VIEW', 'APPEND'])
const MAX_BYTES = 64 * 1024

/**
 * Deterministic signs that text came from another org: a declared origin, "org:x", an org id,
 * "x/skill@1", or an X-ONLY marker. Other orgs cannot be looked up from here, so anything that
 * names an org other than this one counts. Text without a sign is "unknown", not "ours".
 */
function foreign(ctx: Ctx, value: unknown, origin?: Origin): boolean {
  const own = new Set([ctx.org.id, ctx.org.name].map((s) => s.toLowerCase())), other = (s: string | undefined) => !!s && !own.has(s.toLowerCase())
  if (origin?.org_id && origin.org_id !== ctx.org.id) return true
  const body = JSON.stringify(value)
  const hit = (re: RegExp, allow = (_: string) => false) => [...body.matchAll(re)].some((m) => other(m[1]) && !allow(m[1]!))
  return hit(/\borg[:=：]([A-Za-z0-9][\w-]+)/g) || hit(/\b(org_[0-9a-f]{24})\b/g) || hit(/(?<![\w./@-])([A-Za-z0-9][\w-]*)\/[a-z0-9][a-z0-9._-]*@[1-9]\d*\b/g)
    || hit(/\b([A-Z][A-Z0-9_]*(?:-[A-Z0-9_]+)*)-ONLY\b/g, (s) => EVERYDAY.has(s))
}

/** Throws before anything is stored. The transaction rolls back, and errors never quote the text. */
export function refuseUnsafe(ctx: Ctx, content: Obj, origin?: Origin): void {
  const sensitive = unsafe(content, { executable: false }), all = unsafe(content)
  if (sensitive.length) fail('SENSITIVE_CONTENT', '内容里有密钥、私人路径或聊天原文，请删除后重试。', { problems: sensitive })
  if (all.length) fail('UNSUPPORTED_CONTENT', '目前只接收静态说明，不接收脚本或二进制内容。', { problems: all })
  if (foreign(ctx, content, origin)) fail('SENSITIVE_CONTENT', '内容带有其他组织的标记或引用，不能提交到当前组织。', { problems: [{ field: 'content', rule: 'foreign_org' }] })
  if (Buffer.byteLength(JSON.stringify(content)) > MAX_BYTES) fail('UNSUPPORTED_CONTENT', '内容过长，请只保留需要共享的部分。', { problems: [{ field: 'content', rule: 'too_large' }] })
}

/** True when this person may read the asset, or see the capability, that a fixed reference names. */
export async function refReadable(ctx: Ctx, ref: string): Promise<boolean> {
  const r = parseRef(ref)
  if (!r) return false
  return !!(await ctx.tx.one(
    `SELECT 1 FROM asset_access($1,$2,$3) WHERE asset_id=$4 AND revision=$5 AND can_read
     UNION ALL SELECT 1 FROM capability_versions WHERE org_id=app_org() AND capability_id=$4 AND revision=$5 AND (status IN ('verified','retired') OR author_id=$1 OR $6) LIMIT 1`,
    [...accessParams(ctx), r.id, r.revision, isKeeper(ctx)]))
}

/** Checks references against this org's records. Missing and hidden give the same rule name. */
export async function checkRefs(ctx: Ctx, kind: Kind, payload: Obj, details: Obj): Promise<{ problems: Problem[]; unverified: boolean }> {
  const problems: Problem[] = [], bad = (field: string, rule = 'ref_unavailable') => { problems.push({ field, rule }) }
  const has = async (sql: string, ...params: unknown[]) => !!(await ctx.tx.one(`SELECT 1 FROM ${sql}`, params))
  /** An acceptance record: a review, a business receipt, or a readable version. */
  const evidence = async (ref: string) => await refReadable(ctx, ref) || await has('reviews WHERE org_id=app_org() AND review_id=$1', ref) || await has(`receipt_events WHERE org_id=app_org() AND receipt_id=$1 AND state='applied'`, ref)
  let unverified = lacksReproducer(kind, details)
  for (const { field, ref } of versionRefs(kind, payload, details)) if (!(await refReadable(ctx, ref))) bad(field)
  const str = (k: string): string | undefined => (typeof details[k] === 'string' ? details[k] : undefined)
  if (kind === 'knowledge' && parseRef(payload['source'] ?? '') && !(await refReadable(ctx, payload['source']))) bad('payload.source')
  if (kind === 'success') {
    if (str('environment_ref') && !(await has('environments WHERE org_id=app_org() AND env_id=$1', str('environment_ref')))) bad('details.environment_ref')
    if (str('result_ref') && !(await evidence(str('result_ref')!))) unverified = true
  }
  if (kind === 'decision' && str('owner') && !(await member(str('owner')!))) bad('details.owner', 'not_a_member')
  if (kind === 'outcome') {
    const b = await ctx.tx.one('SELECT method_id, method_rev, window_from, window_to FROM batches WHERE org_id=app_org() AND source=$1 AND batch_id=$2', [payload['source'], payload['batch']])
    const from = Date.parse(details['window']?.from), to = Date.parse(details['window']?.to), sameMethod = str('method_ref') === `${b?.['method_id']}@${b?.['method_rev']}`
    if (!isKeeper(ctx)) {
      // Batches are for keepers: anyone else learns only that the whole description did not match, never which part of it did.
      const matches = b && sameMethod && await refReadable(ctx, str('method_ref')!) && (!b['window_from'] || from === b['window_from'].getTime()) && (!b['window_to'] || to === b['window_to'].getTime())
      if (!matches) bad('details.batch_ref')
    } else if (!b) bad('details.batch_ref')
    else {
      if (!sameMethod) bad('details.method_ref', 'method_mismatch')
      if (b['window_from'] && from !== b['window_from'].getTime()) bad('details.window.from', 'window_mismatch')
      if (b['window_to'] && to !== b['window_to'].getTime()) bad('details.window.to', 'window_mismatch')
    }
  }
  if (kind === 'resource') {
    const l = str('rights_ref') ? await ctx.tx.one(`SELECT purposes, valid_until FROM licenses WHERE org_id=app_org() AND license_id=$1 AND status='active' AND valid_from<=$2 AND (valid_until IS NULL OR valid_until>$2)`, [str('rights_ref'), ctx.now]) : undefined
    const until = Date.parse(str('valid_until') ?? '')
    if (!l) bad('details.rights_ref')
    else {
      if (Array.isArray(details['allowed_uses']) && details['allowed_uses'].some((u) => !l['purposes'].includes(u))) bad('details.allowed_uses', 'beyond_license')
      if (l['valid_until'] && until > l['valid_until'].getTime()) bad('details.valid_until', 'beyond_license')
    }
    if (until <= ctx.now.getTime()) bad('details.valid_until', 'expired')
    if (str('custodian') && !(await member(str('custodian')!))) bad('details.custodian', 'not_a_member')
  }
  if (kind === 'learning') {
    if (str('issue_ref') && !(await has('issues WHERE org_id=app_org() AND issue_id=$1', str('issue_ref'))) && !(await refReadable(ctx, str('issue_ref')!))) bad('details.issue_ref')
    for (const ref of Array.isArray(details['evidence_refs']) ? details['evidence_refs'] : []) if (typeof ref === 'string' && !(await evidence(ref))) { bad('details.evidence_refs'); break }
  }
  return { problems, unverified }

  function member(who: string) { return has(`memberships WHERE org_id=app_org() AND status='active' AND (user_id=$1 OR alias=$1)`, who) }
}
