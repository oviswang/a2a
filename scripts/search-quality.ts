/**
 * node scripts/search-quality.ts [--misses]      How often a search finds the right method, on invented data (scripts/search-quality/).
 * Needs a local PostgreSQL like the tests (TEST_DATABASE_URL, else scripts/pg-local.sh). Makes a database of its own and removes it.
 * The same person wrote the methods and the requests, so the numbers show changes from one version to the next, not how well real people are served.
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { World } from '../tests/harness.ts'

type Obj = Record<string, any>
const read = (name: string): Obj => JSON.parse(readFileSync(new URL(`./search-quality/${name}.json`, import.meta.url), 'utf8'))
export const METHODS = read('methods'), REQUESTS = read('requests'), WIDE = 'garden_work'
export const GROUPS = ['same words', 'other words', 'other language', 'none'] as const
type Group = (typeof GROUPS)[number]
export interface Result { first: number; three: number; of: number }
export interface Outcome { groups: Record<Group, Result>; misses: Obj[]; unusable: number; ms: number[] }

/** `carried`: whether the methods have the search words that belong to them, or were shared without any. */
export async function fillMethods(w: World, carried = true): Promise<void> {
  await w.sql(`INSERT INTO licenses(org_id,license_id,label,purposes,can_read,valid_from,valid_until,created_by) VALUES ('studio','over','over','{internal_production}',true,'2025-01-01','2026-01-01','user_mei')`)
  const put = async (m: Obj) => {
    const org = m['state'] === 'foreign' ? 'guild' : 'studio', id = m['id'], applicability = { task_kinds: [WIDE, ...m['kinds'] ?? []], languages: ['*'], markets: ['*'] }
    await w.sql(`INSERT INTO assets(org_id,asset_id,kind,maintainer_id) VALUES ($1,$2,'skill','user_lin')`, [org, id])
    await w.sql(`INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,payload,digest,applicability,status,verified_at) VALUES ($1,$2,1,'skill',$3,'user_lin','lin',$4,'r',$5,$6,$7,$8,$9,$10)`,
      [org, id, m['title'], m['state'] === 'restricted' ? 'restricted' : 'org', m['state'] === 'expired' ? 'over' : `${org}-internal-demo`, { inputs: '现场情况', steps: m['steps'], outputs: '处理结果' }, id, applicability, m['state'] === 'candidate' ? 'candidate' : 'verified', m['state'] === 'candidate' ? null : '2026-12-10T00:00:00Z'])
    if (carried && m['words']) await w.sql('INSERT INTO asset_details(org_id,asset_id,revision,details) VALUES ($1,$2,1,$3)', [org, id, { search_words: m['words'] }])
  }
  for (const m of [...METHODS['methods'], ...METHODS['unusable']]) await put(m)
  for (const [i, thing] of METHODS['things'].entries()) for (const [j, [chore, steps]] of METHODS['chores'].entries()) await put({ id: `chore-${i}-${j}`, title: `${thing}${chore}`, steps: steps.replace('{}', thing) })
  // Approved, but each needs something that is not to be had: it matches better than the one that may be used.
  for (const m of METHODS['waiting']) {
    await put({ ...m, steps: METHODS['methods'].find((x: Obj) => x['id'] === m['like']).steps })
    await w.sql(`INSERT INTO links(org_id,link_id,src_type,src_id,src_rev,dst_type,dst_id,dst_rev,relation,requirement,basis,created_by) VALUES ('studio',$1,'asset',$2,1,'asset','draft',1,'depends_on','required','t','user_lin')`, [`l-${m['id']}`, m['id']])
  }
  await w.sql('ANALYZE')
}

/** `words`: what is sent for one request. */
export async function measure(w: World, words: (r: Obj) => Obj): Promise<Outcome> {
  const s = await w.session('zhou', 'codex', 'studio'), out: Outcome = { groups: Object.fromEntries(GROUPS.map((g) => [g, { first: 0, three: 0, of: 0 }])) as Record<Group, Result>, misses: [], unusable: 0, ms: [] }
  for (const r of REQUESTS['requests']) {
    const t = performance.now(), { items } = await s.call('search_assets', { task_kind: WIDE, limit: 3, ...words(r) }); out.ms.push(performance.now() - t)
    const shown: string[] = items.map((x: Obj) => x['ref'].split('@')[0]), g = out.groups[r['group'] as Group], good = items.filter((x: Obj) => x['usable']).map((x: Obj) => x['ref'].split('@')[0])
    out.unusable += items.findIndex((x: Obj) => !x['usable']) >= 0 && items.some((x: Obj, i: number) => x['usable'] && items.slice(0, i).some((y: Obj) => !y['usable'])) ? 1 : 0
    const three = r['find'] === null ? !good.length : good.includes(r['find']), first = r['find'] === null ? three : good[0] === r['find']
    g.of++; g.three += +three; g.first += +first
    if (!three) out.misses.push({ group: r['group'], query: r['query'], find: r['find'], shown })
  }
  return out
}
export async function suggested(w: World): Promise<{ say: string; got: Obj; want: Obj }[]> {
  const s = await w.session('zhou', 'codex', 'studio'), out = []
  for (const q of REQUESTS['suggestions']) {
    const r = await s.call('suggest_assets', { task_kind: q['task_kind'], explicit: true })
    out.push({ say: q['say'], got: { cards: r.cards.map((c: Obj) => c['ref'].split('@')[0]).sort(), choose: [...r.too_wide?.task_kinds ?? []].sort() }, want: { cards: q['cards'], choose: q['choose'] ?? [] } })
  }
  return out
}
/** The other measure: a house whose authors filed everything under one broad name (`HOUSE`), so that the category an agent sends meets none of theirs. */
export const HOUSE = 'hotel_operations'
const TITLES = read('titles') as { methods: Record<string, [title: string, asked: string, own: string][]>; others: Record<string, [string[], string[]]> }
export const WANTED = Object.entries(TITLES.methods).flatMap(([language, all]) => all.map(([title, asked, own], n) => ({ language, title, asked, own, id: idOf(`${language} ${n}`) })))
/** The same length as the service's own. */
function idOf(said: string): string { return `skill_${createHash('sha256').update(said).digest('hex').slice(0, 24)}` }
/** Neighbours of the sixty, which share words with them, in all languages alike. */
export function neighbours(n: number): { id: string; title: string }[] {
  const out: { id: string; title: string }[] = []
  for (let c = 0; c < 15; c++) for (let t = 0; t < 22; t++) for (const [l, [things, chores]] of Object.entries(TITLES.others)) { const thing = things[t]!, chore = chores[(c + t) % 15]!; out.push({ id: idOf(`more ${l} ${c} ${t}`), title: l === 'zh' || l === 'ja' ? thing + chore : l === 'es' || l === 'id' ? `${chore} ${thing}` : `${thing} ${chore}` }) }
  if (n > out.length) throw new Error(`no more than ${out.length}`)
  return out.slice(0, n)
}
export interface Filed { id: string; title: string; kinds?: string[]; languages?: string[]; markets?: string[]; words?: string[]; scope?: string; status?: string; license?: string; kind?: string; at?: string }
/** Approved methods put there directly, many at once. */
export async function file(w: World, methods: Filed[]): Promise<void> {
  const rows = JSON.stringify(methods.map((m, n) => ({ kinds: [HOUSE], languages: ['*'], markets: ['*'], scope: 'org', status: 'verified', license: 'studio-internal-demo', kind: 'skill', at: new Date(Date.UTC(2026, 10, 1) + (n * 7919 % 2000) * 60_000).toISOString(), ...m })))
  await w.sql(`INSERT INTO assets(org_id,asset_id,kind,maintainer_id) SELECT 'studio',x->>'id',x->>'kind','user_mei' FROM jsonb_array_elements($1::jsonb) x`, [rows])
  await w.sql(`INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,payload,digest,applicability,status,verified_at) SELECT 'studio',x->>'id',1,x->>'kind',x->>'title','user_mei','mei',x->>'scope','r',x->>'license','{"inputs":"i","steps":"s","outputs":"o"}',x->>'id',jsonb_build_object('task_kinds',x->'kinds','languages',x->'languages','markets',x->'markets'),x->>'status',CASE WHEN x->>'status'<>'candidate' THEN (x->>'at')::timestamptz END FROM jsonb_array_elements($1::jsonb) x`, [rows])
  await w.sql(`INSERT INTO asset_details(org_id,asset_id,revision,details) SELECT 'studio',x->>'id',1,jsonb_build_object('search_words',x->'words') FROM jsonb_array_elements($1::jsonb) x WHERE x ? 'words'`, [rows])
  await w.sql('ANALYZE')
}
/** The house with `n` methods and nothing of the sample data. */
export async function house(w: World, n = WANTED.length, more: Partial<Filed> = {}): Promise<void> {
  await w.sql(`DO $$ BEGIN SET LOCAL session_replication_role=replica; UPDATE asset_versions SET status='suspended' WHERE org_id='studio'; END $$`)
  await file(w, [...WANTED, ...neighbours(n - WANTED.length)].map(({ id, title }) => ({ id, title, ...more })))
}
/** At which place, from 1, the right title stands in the answer to each category; 0 where it does not. */
export async function places(w: World, said: (m: (typeof WANTED)[number]) => string): Promise<number[]> {
  const s = await w.session('zhou', 'codex', 'studio'), out: number[] = []
  for (const m of WANTED) out.push(1 + ((await s.call('suggest_assets', { task_kind: said(m), explicit: true })).titles?.items ?? []).findIndex((x: string) => x.startsWith(`${m.id}@1 `)))
  return out
}
export const ASKED = { 'as said': (r: Obj) => ({ query: r['query'] }), 'with other wordings': (r: Obj) => ({ query: r['query'], also: r['also'] }) }

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { default: test } = await import('node:test'), { world } = await import('../tests/harness.ts')
  test('search quality', async () => {
    const w = await world(), bare = await world(); await fillMethods(w); await fillMethods(bare, false)
    for (const [from, carries] of [[w, 'methods with search words'], [bare, 'methods without']] as const) for (const [name, words] of Object.entries(ASKED)) {
      const { groups, misses, unusable, ms } = await measure(from, words), sorted = [...ms].sort((a, b) => a - b)
      console.log(`\n${carries}, ${name}`)
      for (const g of GROUPS) console.log(`  ${g.padEnd(15)} ${g === 'none' ? 'nothing shown' : 'in the first three'} ${groups[g].three}/${groups[g].of}${g === 'none' ? '' : `, first ${groups[g].first}`}`)
      console.log(`  unusable before usable: ${unusable}; milliseconds: median ${Math.round(sorted[sorted.length >> 1]!)}, most ${Math.round(sorted.at(-1)!)}`)
      if (process.argv.includes('--misses')) for (const m of misses) console.log('  -', JSON.stringify(m))
    }
    console.log('\ntitles to choose from, everything filed under one broad name, 60 wanted')
    for (const n of [60, 200, 300, 2000]) for (const [name, said] of [['the category in English', (m) => m.asked], ['in the language of the title', (m) => m.own]] as [string, (m: (typeof WANTED)[number]) => string][]) {
      const h = await world(); await house(h, n); const at = await places(h, said)
      console.log(`  ${n} methods, ${name}: named ${at.filter(Boolean).length}, among the first ten ${at.filter((x) => x && x <= 10).length}`)
    }
    console.log('\nsuggestions'); for (const s of await suggested(w)) console.log(`  ${JSON.stringify(s.got) === JSON.stringify(s.want) ? 'right' : 'WRONG'} ${s.say} ${JSON.stringify(s.got)}`)
  })
}
