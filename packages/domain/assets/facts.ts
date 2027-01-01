/** Two facts next to each other: whether one speaks against the other, and whether it holds wherever the other does. What becomes of them then is in conflicts.ts. */
import type { Ctx } from '#core/types.ts'
import { accessParams } from '../access.ts'
import { plain } from '../lookup.ts'
import { refOf, type Obj } from './common.ts'
import { languageCovers, sameLanguage } from './language-tags.ts'

export interface Fact { asset_id: string; payload: Obj; details: Obj | null; applicability: Obj }
/** When two names are for the same thing, as both lookups see it: what one lookup finds together may not contradict itself unnoticed. */
const SAME: Record<string, (a: string, b: string) => boolean> = { task_kinds: (a, b) => plain(a) === plain(b), languages: sameLanguage, markets: (a, b) => plain(a) === plain(b) }
const overlap = (a: string[] = [], b: string[] = [], same: (a: string, b: string) => boolean): boolean => !a.length || !b.length || a.includes('*') || b.includes('*') || a.some((x) => b.some((y) => same(x, y)))
const at = (v: unknown, otherwise: number): number => { const t = typeof v === 'string' ? Date.parse(v) : NaN; return Number.isNaN(t) ? otherwise : t }
const span = (f: Pick<Fact, 'payload' | 'details'>): [number, number] => [at(f.payload['valid_from'], -Infinity), at(f.details?.['valid_until'], Infinity)]
/** Whether both hold for the same work at some time. */
const meets = (f: Fact, g: Fact): boolean => { const [from, until] = span(f), [a, b] = span(g); return from < b && a < until && Object.entries(SAME).every(([k, same]) => overlap(f.applicability[k], g.applicability[k], same)) }
/** Whether `a` holds wherever and as long as `b` does. What holds for a language holds for each of its kinds, and not the other way round. */
export const covers = (a: Fact, b: Fact): boolean => Object.entries({ ...SAME, languages: languageCovers }).every(([k, holds]) => { const [x, y] = [a, b].map((f) => (f.applicability[k] ?? []) as string[]) as [string[], string[]], all = (l: string[]) => !l.length || l.includes('*'); return all(x) || !all(y) && y.every((one) => x.some((wide) => holds(wide, one))) }) && span(a)[1] >= span(b)[1]

/** SQL: a text of somebody, as it is compared. */
const AS_SAID = (x: string): string => `regexp_replace(lower(${x}),'\\s+','','g')`
/** SQL: `n` is a later version of `v` that is in force and has begun. */
const LATER = (n: string, v: string, now: string): string => `${n}.org_id=${v}.org_id AND ${n}.asset_id=${v}.asset_id AND ${n}.revision>${v}.revision AND ${n}.status='verified' AND NOT (${n}.kind='knowledge' AND as_start(${n}.payload->>'valid_from')>${now})`
/** SQL: `v` is in force, and so is a later version of it that has begun: nobody goes by this one any more, although nothing stopped it. */
export const REPLACED = (v: string, now: string): string => `(${v}.status='verified' AND EXISTS (SELECT 1 FROM asset_versions n WHERE ${LATER('n', v, now)}))`
/** SQL: something that is in force itself is made with the version `v` and cannot be used without it, so people still go by that one, also where a later version has taken its place. */
const NEEDED = (v: string): string => `EXISTS (SELECT 1 FROM links l WHERE l.org_id=${v}.org_id AND l.dst_type='asset' AND l.dst_id=${v}.asset_id AND l.dst_rev=${v}.revision AND l.requirement='required'
    AND (EXISTS (SELECT 1 FROM asset_versions s WHERE l.src_type='asset' AND s.org_id=l.org_id AND s.asset_id=l.src_id AND s.revision=l.src_rev AND s.status='verified') OR EXISTS (SELECT 1 FROM capability_versions s WHERE l.src_type='capability' AND s.org_id=l.org_id AND s.capability_id=l.src_id AND s.revision=l.src_rev AND s.status='verified')))`

/** `all` also covers org-wide versions the caller cannot see yet; use it for blocking, never for display. One whose own later version took its place wherever it held, and agrees, is none: nobody goes by it, as long as the later one is not held and nothing in use needs it. */
export async function contradicting(ctx: Ctx, f: Fact, all = false): Promise<string[]> {
  const hits = (await ctx.tx.rows(
    `SELECT v.asset_id, v.revision, v.payload, v.applicability, d.details, ${NEEDED('v')} AS needed FROM asset_access($1,$2,$3) a
     JOIN asset_versions v ON v.org_id=app_org() AND v.asset_id=a.asset_id AND v.revision=a.revision
     LEFT JOIN asset_details d ON d.org_id=v.org_id AND d.asset_id=v.asset_id AND d.revision=v.revision
     WHERE v.kind='knowledge' AND (d.details ? 'document') IS NOT TRUE AND v.status IN ('verified','candidate') AND v.asset_id<>$4 AND (a.can_see OR ($7 AND v.scope='org'))
       AND ${AS_SAID("v.payload->>'scope'")}=${AS_SAID('$5')} AND ${AS_SAID("d.details->>'statement'")} IS DISTINCT FROM ${AS_SAID('$6')} ORDER BY 1,2`,
    [...accessParams(ctx), f.asset_id, f.payload['scope'] ?? '', f.details?.['statement'] ?? null, all]) as unknown as (Fact & { revision: number; needed: boolean })[]).filter((r) => meets(f, r))
  const since = (hits.length ? await ctx.tx.rows(`SELECT n.asset_id, n.revision, n.payload, n.applicability, d.details FROM asset_versions n LEFT JOIN asset_details d USING (org_id, asset_id, revision) WHERE n.org_id=app_org() AND n.asset_id=ANY($1) AND n.status='verified' AND n.scope='org' AND n.held_at IS NULL AND (as_start(n.payload->>'valid_from')>$2) IS NOT TRUE AND ${AS_SAID("n.payload->>'scope'")}=${AS_SAID('$3')}`, [hits.map((r) => r.asset_id), ctx.now, f.payload['scope'] ?? '']) : []) as unknown as (Fact & { revision: number })[], refs = new Set(hits.map(refOf))
  return hits.filter((r) => r.needed || !since.some((n) => n.asset_id === r.asset_id && n.revision > r.revision && !refs.has(refOf(n)) && covers(n, r))).map(refOf)
}
/**
 * The open contradictions that are over although nothing closed them: a later version of one side, `old`, holds wherever that one did and no longer contradicts the other. Only those that contradicting() finds by itself, and by what both say,
 * whoever asks: one that somebody recorded by hand, or with a standard, stays until somebody settles it. So does one of a version that something in use is made with. `id`: only what was against an earlier version of this one.
 */
export async function pairsOver(ctx: Pick<Ctx, 'tx' | 'now'>, id: string | null = null): Promise<{ trait: string; old: string }[]> {
  const fact = (v: string, d: string): string => `jsonb_build_object('payload',${v}.payload,'applicability',${v}.applicability,'details',${d}.details)`, details = (v: string, d: string): string => `LEFT JOIN asset_details ${d} ON ${d}.org_id=${v}.org_id AND ${d}.asset_id=${v}.asset_id AND ${d}.revision=${v}.revision`, scope = (v: string): string => AS_SAID(`${v}.payload->>'scope'`), says = (d: string): string => AS_SAID(`${d}.details->>'statement'`)
  const rows = await ctx.tx.rows(`SELECT i.trait, v.asset_id||'@'||v.revision AS old, ${fact('v', 'd')} AS v, ${fact('w', 'e')} AS w, ${fact('n', 'f')} AS n, ${says('f')} IS NOT DISTINCT FROM ${says('e')} AS agrees
    FROM issues i JOIN issues o ON o.org_id=i.org_id AND o.trait=i.trait AND o.issue_type='conflict' AND o.status<>'closed' AND o.target_type='asset' AND o.target_id<>i.target_id
      JOIN asset_versions v ON v.org_id=i.org_id AND v.asset_id=i.target_id AND v.revision=i.target_rev ${details('v', 'd')} JOIN asset_versions w ON w.org_id=o.org_id AND w.asset_id=o.target_id AND w.revision=o.target_rev ${details('w', 'e')}
      JOIN asset_versions n ON ${LATER('n', 'v', '$1')} AND n.scope='org' AND n.held_at IS NULL ${details('n', 'f')}
    WHERE i.org_id=app_org() AND i.issue_type='conflict' AND i.status<>'closed' AND i.target_type='asset' AND ($2::text IS NULL OR i.target_id=$2) AND v.kind='knowledge' AND w.kind='knowledge' AND n.kind='knowledge' AND (d.details ? 'document' OR e.details ? 'document') IS NOT TRUE
      AND ${scope('v')}=${scope('w')} AND ${scope('n')}=${scope('w')} AND ${says('d')} IS DISTINCT FROM ${says('e')} AND NOT ${NEEDED('v')}
      AND NOT EXISTS (SELECT 1 FROM links l WHERE l.org_id=v.org_id AND l.relation='contradicted_by' AND l.src_type='asset' AND l.dst_type='asset' AND ARRAY[l.src_id||'@'||l.src_rev,l.dst_id||'@'||l.dst_rev] <@ ARRAY[v.asset_id||'@'||v.revision,w.asset_id||'@'||w.revision])`, [ctx.now, id])
  return rows.filter(({ v, w, n, agrees }) => meets(v, w) && covers(n, v) && (agrees || !meets(n, w))).map((r) => ({ trait: r['trait'], old: r['old'] }))
}
/** Of these, the rules that would be given out again only because none after them can be used now, for a doubt or whatever else, while something else that holds today says otherwise. Nothing is open between those two: nobody went by this one any more. */
export async function opposedAgain(ctx: Ctx, refs: string[]): Promise<Set<string>> {
  const out = new Set<string>(), rows = refs.length ? await ctx.tx.rows(`SELECT v.asset_id, v.revision, v.payload, v.applicability, d.details FROM asset_versions v LEFT JOIN asset_details d USING (org_id, asset_id, revision) WHERE v.org_id=app_org() AND v.kind='knowledge' AND v.asset_id||'@'||v.revision=ANY($1) AND ${REPLACED('v', '$2')}`, [refs, ctx.now]) : []
  const good = rows.length ? await ctx.tx.rows('SELECT asset_id, revision FROM asset_access($1,$2,$3) WHERE usable AND asset_id=ANY($4)', [...accessParams(ctx), rows.map((v) => v['asset_id'])]) : []
  for (const v of rows) if (!good.some((n) => n['asset_id'] === v['asset_id'] && n['revision'] > v['revision']) && (await contradicting(ctx, { ...v, payload: { ...v['payload'], valid_from: ctx.now.toISOString() }, details: { ...v['details'], valid_until: new Date(+ctx.now + 1).toISOString() } } as unknown as Fact, true)).length) out.add(refOf(v))
  return out
}
