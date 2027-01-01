/** Checks on what people send: dangerous content, content from another org, and references. */
import type { Ctx } from '#core/types.ts'
import { fail } from '#core/errors.ts'
import { parseRef } from '#core/util.ts'
import { lacksReproducer, unsafe, versionRefs, type Kind, type Problem } from '#contracts/kinds.ts'
import { accessParams, isKeeper, type Node } from '../access.ts'
import { deliveryStates } from '../business/events.ts'
import { requiredNodes } from '../capabilities/graph.ts'
import { standing } from '../capabilities/state.ts'
import type { Obj } from './common.ts'

export interface Origin { org_id?: string }
const EVERYDAY = new Set(['READ', 'WRITE', 'VIEW', 'APPEND'])
const MAX_BYTES = 64 * 1024

/**
 * Deterministic signs that text came from another org: a declared origin, "org:x", an org id,
 * "x/skill@1", or an X-ONLY marker. Other orgs cannot be looked up from here, so anything that
 * names an org other than this one counts. Text without a sign is "unknown", not "ours".
 * `marks`: also by X-ONLY, which in a table is the name of goods more often than not.
 */
export function foreignText(body: string, own: ReadonlySet<string>, marks = true): boolean {
  const other = (s: string | undefined) => !!s && !own.has(s.toLowerCase())
  const hit = (re: RegExp, allow = (_: string) => false) => [...body.matchAll(re)].some((m) => other(m[1]) && !allow(m[1]!))
  return hit(/\borg[:=：]([A-Za-z0-9][\w-]+)/g) || hit(/\b(org_[0-9a-f]{24})\b/g) || hit(/(?<![\w./@-])([A-Za-z0-9][\w-]*)\/[a-z0-9][a-z0-9._-]*@[1-9]\d*\b/g)
    || marks && hit(/\b([A-Z][A-Z0-9_]*(?:-[A-Z0-9_]+){0,59})-ONLY\b/g, (s) => EVERYDAY.has(s))
}

/** Throws before anything is stored. The transaction rolls back, and errors never quote the text. */
export function refuseUnsafe(ctx: Ctx, content: Obj, origin?: Origin): void {
  // The size comes first: everything below reads the whole text.
  const body = JSON.stringify(content)
  if (Buffer.byteLength(body) > MAX_BYTES) fail('UNSUPPORTED_CONTENT', '内容过长，请只保留需要共享的部分。', { problems: [{ field: 'content', rule: 'too_large' }] })
  const sensitive = unsafe(content, { executable: false }), all = unsafe(content)
  if (sensitive.length) fail('SENSITIVE_CONTENT', '内容里有密钥、本机文件路径或聊天原文，请删除后重试。', { problems: sensitive })
  if (all.length) fail('UNSUPPORTED_CONTENT', '目前只接收静态说明，不接收脚本或二进制内容。', { problems: all })
  if (origin?.org_id && origin.org_id !== ctx.org.id) fail('SENSITIVE_CONTENT', FOREIGN, { problems: [{ field: 'content', rule: 'foreign_org' }] })
  refuseForeign(ctx, body)
}
const FOREIGN = '内容带有其他组织的标记或引用，不能提交到当前组织。'
export function refuseForeign(ctx: Ctx, body: string, marks = true): void {
  if (foreignText(body, new Set([ctx.org.id, ctx.org.name].map((s) => s.toLowerCase())), marks)) fail('SENSITIVE_CONTENT', FOREIGN, { problems: [{ field: 'content', rule: 'foreign_org' }] })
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

/** A result a success may rest on: an independent person passed this method in this very environment, or the business accepted a delivery that somebody reported using this very method for, there. */
async function provesSuccess(ctx: Ctx, ref: string, method: string, env: string): Promise<boolean> {
  const m = parseRef(method), v = await ctx.tx.one(`SELECT target_type, target_id, target_rev FROM reviews WHERE org_id=app_org() AND review_id=$1 AND verdict='pass' AND reviewer_kind='human' AND independent AND NOT hard_failure AND env_id=$2`, [ref, env])
  const covers = async (n: Node) => !!m && (await requiredNodes(ctx.tx, [n])).some((x) => x.type !== 'delivery' && x.id === m.id && x.revision === m.revision)
  if (!v) {
    const uses = await ctx.tx.rows(`SELECT DISTINCT u.ref_type AS type, u.ref_id AS id, u.ref_rev AS revision FROM receipt_events e JOIN delivery_current d ON d.org_id=e.org_id AND d.connector_id=e.connector_id AND d.project=e.payload->>'project' AND d.delivery_id=e.payload->>'delivery_id' AND d.revision=(e.payload->>'revision')::int
      JOIN use_delivery_links l ON l.org_id=d.org_id AND l.connector_id=d.connector_id AND l.project=d.project AND l.delivery_id=d.delivery_id AND l.revision=d.revision JOIN uses u ON u.org_id=l.org_id AND u.use_id=l.use_id
      WHERE e.org_id=app_org() AND e.receipt_id=$1 AND e.state='applied' AND d.status='accepted' AND NOT d.conflicted AND u.env_id=$2`, [ref, env])
    for (const u of uses) if (await covers(u as Node)) return true
    return false
  }
  const target: Node = { type: v['target_type'], id: v['target_id'], revision: v['target_rev'] }
  if (!await covers(target)) return false
  const group = (await standing(ctx.tx, [target], env)).find((g) => g.opinions.some((o) => o.review_id === ref))
  return !!group && !group.open && group.outcome === 'pass'                 // a pass that others dispute proves nothing yet
}

const CODES = new Set(Intl.supportedValuesOf('currency'))
const MONEY: [RegExp, string][] = [[/美元|美金|美分|US\$/g, 'USD'], [/欧元|€/g, 'EUR'], [/日元|日圆/g, 'JPY'], [/英镑/g, 'GBP'], [/港元|港币|HK\$/g, 'HKD'], [/韩元|韩币|韩圆|₩/g, 'KRW'], [/新?台币|NT\$/g, 'TWD'], [/新加坡元|新加坡币|新元|新币|坡币|(?<![A-Za-z])S\$/g, 'SGD'], [/澳元|A\$/g, 'AUD'], [/加元|加币|C\$/g, 'CAD'],
  [/马来西亚林吉特|林吉特|马来西亚令吉|令吉|马币|(?<![A-Za-z])RM(?![A-Za-z])/g, 'MYR'], [/泰铢|฿/g, 'THB'], [/印度尼西亚盾|印尼盾|(?<![A-Za-z])Rp(?![A-Za-z])/g, 'IDR'], [/越南盾|₫/g, 'VND'], [/菲律宾比索|菲币|₱/g, 'PHP'], [/印度卢比|₹/g, 'INR'], [/人民币|(?<![A-Za-z])RMB(?![A-Za-z])|(?<!(?!每)\p{L})[百千万亿]*元(?![件素])/gu, 'CNY']]
/** Money of some kind, though not which: a bare "$", "¥" or "比索", or a currency that is not in the list. */
const SOME_MONEY = /\p{Sc}|(?<!单)元(?![件素])|[币盾铢镑]|比索|卢比|卢布|法郎|克朗|里拉|雷亚尔|兰特|迪拉姆|里亚尔|第纳尔|先令|福林|兹罗提|(?<![A-Za-z])(?:usd|eur|cny|rmb|jpy|gbp|hkd|sgd|myr|thb|idr|vnd|php|inr|krw|twd|aud|cad|dollars?|euros?|yuan|yen|pounds?|ringgit|baht|rupiah|dong|pesos?|rupees?|won)(?![A-Za-z])/iu
/** Every currency a unit names, in codes or in words; '?' for one that cannot be told. A plain "分/条" names none. */
const currencies = (unit: string): string[] => {
  const codes = (unit.match(/(?<![A-Za-z])[A-Z]{3}(?![A-Za-z])/g) ?? []).filter((c) => CODES.has(c)); let rest = unit
  const named = MONEY.filter(([re]) => { const left = rest.replace(re, ' '), hit = left !== rest; rest = left; return hit }).map(([, c]) => c)
  return [...codes, ...named, ...(!codes.length && SOME_MONEY.test(rest) ? ['?'] : [])]
}
/** What the ledger says now about one batch. Where finished pieces are listed, receipts decide how many were accepted. Null is unknown. */
async function ledgerCounts(ctx: Ctx, source: string, batch: string): Promise<{ accepted: number | null; submitted: number | null }> {
  const r = (await ctx.tx.one(`WITH ${deliveryStates('$1')},
    vals AS (SELECT DISTINCT ON (metric) metric, value, revision FROM observations WHERE org_id=app_org() AND source=$2 AND batch_id=$3 ORDER BY metric, revision DESC),
    pieces AS (SELECT s.status FROM batch_deliveries d LEFT JOIN state s ON s.project=d.project AND s.delivery_id=d.delivery_id AND s.revision=d.delivery_revision
      WHERE d.org_id=app_org() AND d.source=$2 AND d.batch_id=$3 AND d.revision=(SELECT max(revision) FROM vals))
    SELECT (SELECT value FROM vals WHERE metric='submitted') AS submitted, (SELECT value FROM vals WHERE metric='accepted') AS reported, count(*)::int AS listed,
      count(*) FILTER (WHERE status='accepted')::int AS passed, count(*) FILTER (WHERE status IS NULL OR status='conflict')::int AS unsettled FROM pieces`, [ctx.now, source, batch]))!
  const n = (v: unknown) => (v === null ? null : Number(v))
  return { submitted: n(r['submitted']), accepted: !r['listed'] ? n(r['reported']) : r['unsettled'] ? null : r['passed'] }
}

/** Checks references against this org's records. Missing and hidden give the same rule name. */
export async function checkRefs(ctx: Ctx, kind: Kind, payload: Obj, details: Obj): Promise<{ problems: Problem[]; unverified: boolean }> {
  const problems: Problem[] = [], bad = (field: string, rule = 'ref_unavailable') => { problems.push({ field, rule }) }
  const has = async (sql: string, ...params: unknown[]) => !!(await ctx.tx.one(`SELECT 1 FROM ${sql}`, params))
  /** An acceptance record: a review, a business receipt, or a readable version. */
  const evidence = async (ref: string) => await refReadable(ctx, ref) || await has('reviews WHERE org_id=app_org() AND review_id=$1', ref) || await has(`receipt_events WHERE org_id=app_org() AND receipt_id=$1 AND state='applied'`, ref)
  /** Anything on record that a failure or an exception can be traced to. Issues count only where their version is visible. */
  const record = async (ref: string) => await evidence(ref) || await has('feedback WHERE org_id=app_org() AND feedback_id=$1', ref.replace(/^feedback:/, '')) || await has('eval_runs WHERE org_id=app_org() AND run_id=$1', ref)
    || await has(`issues i LEFT JOIN learning_events_now e ON e.org_id=i.org_id AND e.issue_id=i.issue_id WHERE i.org_id=app_org() AND (i.issue_id=$1 OR e.event_id=$1)
      AND (i.target_type, i.target_id, i.target_rev) IN (SELECT node_type, node_id, revision FROM visible_targets($2,$3,$4)) LIMIT 1`, ref, ...accessParams(ctx))
  const all = async (field: string, refs: unknown[], found: (ref: string) => Promise<boolean>) => { for (const ref of refs) if (typeof ref === 'string' && !(await found(ref))) return bad(field) }
  const list = (k: string): any[] => (Array.isArray(details[k]) ? details[k] : [])
  let unverified = lacksReproducer(kind, details)
  for (const { field, ref } of versionRefs(kind, payload, details)) if (!(await refReadable(ctx, ref))) bad(field)
  const str = (k: string): string | undefined => (typeof details[k] === 'string' ? details[k] : undefined)
  if (kind === 'knowledge' && parseRef(payload['source'] ?? '') && !(await refReadable(ctx, payload['source']))) bad('payload.source')
  if (kind === 'success') {
    if (str('environment_ref') && !(await has('environments WHERE org_id=app_org() AND env_id=$1', str('environment_ref')))) bad('details.environment_ref')
    if (str('result_ref') && !(await provesSuccess(ctx, str('result_ref')!, payload['method_ref'] ?? '', str('environment_ref') ?? ''))) unverified = true
  }
  if (kind === 'failure' && str('reproducer_ref') && !(await record(str('reproducer_ref')!))) unverified = true
  if (kind === 'workflow') await all('details.exceptions', list('exceptions').map((e) => e?.source_ref), record)
  if (kind === 'decision') await all('details.evidence_refs', list('evidence_refs'), evidence)
  if (kind === 'decision' && str('owner') && !(await member(str('owner')!))) bad('details.owner', 'not_a_member')
  if (kind === 'outcome') {
    const money = currencies(str('unit') ?? '')
    if (money.includes('?')) bad('details.unit', 'currency_unclear')        // says nothing about the ledger, so everybody is told
    const b = await ctx.tx.one('SELECT method_id, method_rev, window_from, window_to, definition, currency FROM batches WHERE org_id=app_org() AND source=$1 AND batch_id=$2', [payload['source'], payload['batch']])
    const from = Date.parse(details['window']?.from), to = Date.parse(details['window']?.to), sameMethod = str('method_ref') === `${b?.['method_id']}@${b?.['method_rev']}`
    const sameDefinition = str('definition_rev') === b?.['definition'], sameCurrency = money.filter((c) => c !== '?').every((c) => c === b?.['currency']), counted = ['accepted_count', 'total_count'].filter((k) => typeof details[k] === 'number')
    if (!isKeeper(ctx)) {
      // Batches are for keepers: anyone else learns only that the whole description did not match, never which part of it did.
      const matches = b && sameMethod && sameDefinition && sameCurrency && await refReadable(ctx, str('method_ref')!) && (!b['window_from'] || from === b['window_from'].getTime()) && (!b['window_to'] || to === b['window_to'].getTime())
      if (!matches) bad('details.batch_ref')
      if (counted.length) bad(`details.${counted[0]}`, 'keeper_checks_counts')        // said whether or not they agree, so that nobody can find the figures by trying
    } else if (!b) bad('details.batch_ref')
    else {
      if (!sameMethod) bad('details.method_ref', 'method_mismatch')
      if (!sameDefinition) bad('details.definition_rev', 'definition_mismatch')
      if (!sameCurrency) bad('details.unit', 'currency_mismatch')
      const now = counted.length ? await ledgerCounts(ctx, payload['source'], payload['batch']) : null
      for (const k of counted) if (details[k] !== now![k === 'accepted_count' ? 'accepted' : 'submitted']) bad(`details.${k}`, 'count_mismatch')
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
    await all('details.evidence_refs', list('evidence_refs'), evidence)
    if (str('proposal_ref') && !(await refReadable(ctx, str('proposal_ref')!)) && !(await has(`submissions WHERE org_id=app_org() AND submission_id=$1 AND (submitter_id=$2 OR reviewer_id=$2 OR (audience='org' AND $3))`, str('proposal_ref'), ctx.user.id, isKeeper(ctx)))) bad('details.proposal_ref')
    const back = parseRef(str('rollback_ref') ?? '')
    if (back && await refReadable(ctx, str('rollback_ref')!) && !(await has(`asset_versions WHERE org_id=app_org() AND asset_id=$1 AND revision=$2 AND status='verified' UNION ALL SELECT 1 FROM capability_versions WHERE org_id=app_org() AND capability_id=$1 AND revision=$2 AND status='verified' LIMIT 1`, back.id, back.revision))) bad('details.rollback_ref', 'rollback_not_verified')
  }
  return { problems, unverified }

  function member(who: string) { return has(`memberships WHERE org_id=app_org() AND status='active' AND (user_id=$1 OR alias=$1)`, who) }
}
