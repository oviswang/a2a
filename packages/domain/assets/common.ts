import type { Ctx } from '#core/types.ts'
import type { Row } from '#core/db.ts'
import { fail, notFound } from '#core/errors.ts'
import { beijing, digestOf, formatRef, parseRef } from '#core/util.ts'
import { accessParams, assetVersion, isKeeper, type AssetAccess } from '../access.ts'

export type Obj = Record<string, any>
export const text = (maxLength = 200, more: Obj = {}) => ({ type: 'string', minLength: 1, maxLength, ...more })
export const array = (items: Obj, maxItems = 20) => ({ type: 'array', items, maxItems, uniqueItems: true })
export const input = (properties: Obj, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false })
export const REF = text(100, { description: 'One fixed version such as skill@2, never "latest".' })
export const APPLICABILITY = { ...input({ task_kinds: array(text(80)), languages: array(text(40)), markets: array(text(40)) }), description: 'Where this is shown to hold. task_kinds are short codes such as subtitle_check: they are how agents find it. languages and markets are codes such as zh and sg from that work, or "*" where they make no difference, never for a success case.' }

export const fixedRef = (ref: string): { id: string; revision: number } => parseRef(ref) ?? fail('INVALID', '请使用固定版本，例如 skill@2。')
export type Version = Row & { access: AssetAccess }

/** A method everybody may find, though only its reviewers may read it: `v` as asset_access() answered for this caller. */
export const catalogueOnly = (access: Pick<AssetAccess, 'can_see' | 'can_read' | 'reason'>): boolean => access.can_see && !access.can_read && access.reason === 'no_remote_capability'
/** Loads a version for reading. A version the caller can see but not use right now says so. `listed` also takes one whose body stays closed. */
export async function readable(ctx: Ctx, ref: string, listed = false): Promise<Version> {
  const { id, revision } = fixedRef(ref), v = await assetVersion(ctx, id, revision, 'can_see')
  return v.access.can_read || (listed && catalogueOnly(v.access)) ? v : fail('NOT_FOUND', '这个版本目前不能使用，请重新搜索并选择。')
}

/** Everything a person could be told the version's body is, in one place, so costs and digests agree. */
export const bodyOf = (v: Row): Obj => ({ payload: v['payload'], details: v['details'] ?? null })
/** What stands in place of a step that is only shown once an earlier check is confirmed. */
export const LATER = '稍后可见'
/** The same word as agents get it, see apps/service/messages.ts. */
export const LATER_EN = 'Shown later'
/** Whether this reader is among those such steps are kept from. Whoever wrote or judges the workflow has to see all of it. */
export const holdsBack = (ctx: Ctx, v: Version): boolean => v['kind'] === 'workflow' && !v.access.can_review && v['author_id'] !== ctx.user.id && !!v['details']?.ordered_steps?.some((s: Obj) => s['reveal_after'])
/** bodyOf() for this reader. */
export const bodyFor = (ctx: Ctx, v: Version): Obj => (!holdsBack(ctx, v) ? bodyOf(v) : { payload: v['payload'], details: { ...v['details'], ordered_steps: v['details'].ordered_steps.map((s: Obj) => (s['reveal_after'] ? { ...s, action: LATER } : s)) } })
/** All that a method which may only be called shows to people who may not read it: what goes in, what comes out, and the words it is found by. */
export const contractOf = (v: { payload: Obj; details?: Obj | null }): Obj => {
  const only = (o: Obj | null | undefined, ...keys: string[]) => Object.fromEntries(keys.flatMap((k) => (o?.[k] === undefined ? [] : [[k, o[k]]])))
  return { payload: only(v.payload, 'inputs', 'outputs'), details: only(v.details, 'input_schema', 'output_schema', 'search_words') }
}
/** The last day that a fact names, where it has passed. */
export const endedOn = (ctx: Ctx, kind: string, details: Obj | null | undefined): string | undefined => { const until = kind === 'knowledge' && details?.['valid_until']; return until && Date.parse(until) <= +ctx.now ? beijing(until) : undefined }
export const OVER_BACK = (on: string): string => `它写着只到 ${on}，已经过去了，所以什么都没有改。请退回给提交的人，写上新的日期再交一次。`
/** Nothing is put in force, nor handed in for that, once its last day has passed: nobody could use it. `then`: who can write another day. */
export function refuseOver(ctx: Ctx, kind: string, details: Obj | null | undefined, then: 'ask' | 'return'): void {
  const on = endedOn(ctx, kind, details), missing = [{ field: 'details.valid_until', rule: 'passed' }]; if (!on) return
  if (then === 'return') fail('PRECONDITION', OVER_BACK(on), { missing })
  fail('PRECONDITION', `它写着只到 ${on}，已经过去了，所以什么都没有改。请问本人，新的到什么时候为止，把他说的日期写进 valid_until，再调用一次。没有期限，就写 null。`, { missing })
}
export const refOf = (v: Row): string => formatRef(v['asset_id'], v['revision'])

/** The newest version of an asset this person can see. Hidden newer ones are not hinted at. */
export async function latestVisible(ctx: Ctx, assetId: string, lock = false): Promise<Version | undefined> {
  if (lock) await ctx.tx.run('SELECT 1 FROM assets WHERE org_id=$1 AND asset_id=$2 FOR UPDATE', [ctx.org.id, assetId])
  const r = await ctx.tx.one(`SELECT max(revision) AS revision FROM asset_access($1,$2,$3) WHERE asset_id=$4 AND can_see`, [...accessParams(ctx), assetId])
  return r?.['revision'] ? assetVersion(ctx, assetId, r['revision'], 'can_see') : undefined
}

export async function activeMember(ctx: Ctx, userId: string): Promise<Row> {
  return (await ctx.tx.one(`SELECT user_id, alias, permissions, joined_at::text AS joined_at FROM memberships WHERE org_id=$1 AND user_id=$2 AND status='active'`, [ctx.org.id, userId])) ?? notFound()
}
/** The active members among these, who stay so until we are done: every change to a membership takes the same lock. `stayed`: with the membership they had in `since`, {user_id: joined_at}. */
export async function holdMembers(ctx: Ctx, ids: string[], since: Obj = {}): Promise<Row[]> {
  await ctx.tx.lock(`members:${ctx.org.id}`)
  return ctx.tx.rows(`SELECT user_id, permissions, joined_at IS NOT DISTINCT FROM ($3::jsonb->>user_id)::timestamptz AS stayed FROM memberships WHERE org_id=$1 AND user_id=ANY($2) AND status='active'`, [ctx.org.id, ids, JSON.stringify(since)])
}
/** The licenses somebody may choose for sharing now, as list_licenses gives them to members. `exporting`: only those that allow export. */
export const licensesNow = async (ctx: Ctx, exporting = false): Promise<Obj[]> => (await ctx.tx.rows(`SELECT license_id, label, purposes, can_modify, can_download, can_export, valid_until FROM licenses
  WHERE org_id=app_org() AND status='active' AND can_read AND valid_from<=$1 AND (valid_until IS NULL OR valid_until>$1) AND (can_export OR NOT $2) ORDER BY license_id LIMIT 50`, [ctx.now, exporting])).map((l) => ({ ...l, valid_until: l['valid_until']?.toISOString() ?? null }))
/** Whether this person finds nothing at all here that may be used now. */
export const nothingUsable = async (ctx: Ctx): Promise<boolean> => !(await ctx.tx.one('SELECT 1 FROM asset_access($1,$2,$3) WHERE usable LIMIT 1', accessParams(ctx)))
export async function activeLicense(ctx: Ctx, licenseId: string): Promise<Row> {
  const l = await ctx.tx.one('SELECT * FROM licenses WHERE org_id=$1 AND license_id=$2', [ctx.org.id, licenseId])
  if (!l) return fail('NOT_FOUND', '没有找到这份许可。请先用 list_licenses 查看可用的许可。')
  if (l['status'] !== 'active' || l['valid_from'] > ctx.now || (l['valid_until'] && l['valid_until'] <= ctx.now) || !l['can_read']) return fail('PRECONDITION', '这份许可目前无效，请换一份。')
  return l
}

/**
 * Page positions are opaque and tied to person, session, org, both epochs and the exact query, so
 * one from another session or from before a rights change is refused. Rows are access-checked again
 * on every page, so a cursor never carries permission.
 */
const binding = (ctx: Ctx, query: unknown): string => digestOf([ctx.org.id, ctx.org.contextId, ctx.user.id, ctx.connection.id, ctx.connection.epoch, ctx.org.membershipEpoch, ctx.org.rightsEpoch, query])
export const writeCursor = (ctx: Ctx, query: unknown, at: unknown[]): string => Buffer.from(JSON.stringify([binding(ctx, query), ...at])).toString('base64url')
export function readCursor(ctx: Ctx, query: unknown, cursor: string | undefined, length: number): any[] | null {
  if (cursor === undefined) return null
  let v: unknown
  try { v = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) } catch { v = null }
  if (!Array.isArray(v) || v.length !== length + 1 || v[0] !== binding(ctx, query)) return fail('INVALID', '翻页位置已失效，请重新搜索。')
  return v.slice(1)
}

export interface Conflict { issue_id: string; other: { ref: string; statement: string | null; source: string | null; valid_from: string | null; valid_until: string | null } }
/** Both sides of open contradictions, for keepers only. A side the keeper may not see is left out. */
export async function openConflicts(ctx: Ctx, id: string, revision: number): Promise<Conflict[]> {
  if (!isKeeper(ctx)) return []
  const rows = await ctx.tx.rows(
    `SELECT mine.issue_id, v.asset_id, v.revision, v.payload, d.details FROM issues mine
     JOIN issues i ON i.org_id=mine.org_id AND i.issue_type='conflict' AND i.trait=mine.trait AND i.issue_id<>mine.issue_id AND i.status<>'closed'
     JOIN asset_access($1,$2,$3) a ON a.asset_id=i.target_id AND a.revision=i.target_rev AND a.can_see
     JOIN asset_versions v ON v.org_id=i.org_id AND v.asset_id=i.target_id AND v.revision=i.target_rev
     LEFT JOIN asset_details d ON d.org_id=v.org_id AND d.asset_id=v.asset_id AND d.revision=v.revision
     WHERE mine.org_id=app_org() AND mine.issue_type='conflict' AND mine.status<>'closed' AND mine.target_type='asset' AND mine.target_id=$4 AND mine.target_rev=$5
     ORDER BY v.asset_id, v.revision`, [...accessParams(ctx), id, revision])
  return rows.map((r) => ({ issue_id: r['issue_id'], other: { ref: refOf(r), statement: r['details']?.statement ?? r['payload'].rubric ?? null, source: r['payload'].source ?? null, valid_from: r['payload'].valid_from ?? null, valid_until: r['details']?.valid_until ?? null } }))
}

/** The versions that some access rows `a` are about, as `v`, with the license as `l`, the details as `d` and, for a resource, what it is itself used under as `u`. */
export const versionsOf = (access: string): string => `${access} a JOIN asset_versions v ON v.org_id=app_org() AND v.asset_id=a.asset_id AND v.revision=a.revision
  JOIN licenses l ON l.org_id=v.org_id AND l.license_id=v.license_id LEFT JOIN asset_details d ON d.org_id=v.org_id AND d.asset_id=v.asset_id AND d.revision=v.revision
  LEFT JOIN licenses u ON v.kind='resource' AND u.org_id=v.org_id AND u.license_id=d.details->>'rights_ref'`
/** Takes accessParams() as its first three parameters. */
export const READABLE = versionsOf('asset_access($1,$2,$3)')
/** The earliest end of the license, given as `license_until`, the content or the resource. */
export const validUntil = (v: Row): string | null => [v['license_until']?.toISOString(), v['details']?.valid_until, v['kind'] === 'resource' ? v['payload'].expires_at : null]
  .filter((x): x is string => typeof x === 'string').sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? null
/** Deliberately high, because the reader's tokenizer is unknown. For lists of names and titles, whose ids take more than their letters say. */
export function estimateHigh(s: string): number {
  let ascii = 0
  for (const c of s) if (c.charCodeAt(0) < 128) ascii++
  return Math.ceil(ascii / 3 + ([...s].length - ascii) * 1.5)
}
/** For running text, as in a card or a method: one for each sign of Chinese, Japanese, Korean, Hindi or Thai, less for a letter of another alphabet, more for an emoji. */
export function estimateTokens(s: string): number {
  let n = 0
  for (const c of s) { const at = c.codePointAt(0)!; n += at < 0x80 ? 1 / 3 : at < 0x800 ? 0.7 : at < 0x10000 ? 1 : 1.5 }
  return Math.ceil(Math.round(n * 1e6) / 1e6)
}
/** At most `most` signs. Never cut inside of one: half an emoji is no text, and a database refuses it. */
export function shortened(s: string, most = 120): string { const signs = [...s]; return signs.length > most ? signs.slice(0, most - 1).join('') + '…' : s }

/** A whole table or long text that colleagues share. What stands in it is in asset_texts, and only keep_document writes one. */
export const isDocument = (v: { details?: Obj | null | undefined } | Row): boolean => !!(v['details'] as Obj | null | undefined)?.['document']
/** SQL: the same, by its details as `d`. Such an entry has a list of its own (documentsFor in documents.ts), so it takes the place of no card and no title. */
export const DOCUMENT = `coalesce(d.details ? 'document',false)`
/** Nobody takes one for an ordinary fact: its rows are changed where they stand. Nor does anybody hand in a fact that calls itself one. */
export const refuseDocument = (ctx: Ctx, v: { details?: Obj | null | undefined } | Row | undefined): void => { if (v && isDocument(v)) ctx.env.keepDocuments ? fail('INVALID', '这是大家共用的整张表或长文，要一行一行地改，不能这样修改。什么都没有保存。', { rule: 'is_document', use: 'keep_document' }) : fail('INVALID', '这一份不能这样修改。什么都没有保存。') }
/** Nor is it judged as a whole. A review, a date for the next one or a contradiction speaks of one text, here the text goes on, and for one cell nobody could use the other three hundred rows. */
export const refuseWhole = (ctx: Ctx, ...all: Row[]): void => { if (all.some(isDocument)) ctx.env.keepDocuments ? fail('INVALID', '整张表或长文不整份评审，不定复审日期，也不记成和别的有矛盾。哪里错了就改哪里。整份都不能再用，就停用它。什么都没有保存。', { rule: 'is_document', use: 'keep_document' }) : refuseDocument(ctx, all.find(isDocument)) }
