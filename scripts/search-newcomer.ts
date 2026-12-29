/**
 * node scripts/search-newcomer.ts [--misses]      Whether somebody new finds the right method, on invented data (scripts/search-quality/newcomer.json).
 * Needs a local PostgreSQL like the tests. Makes databases of its own. No model takes part: what an agent would ask of itself, and what it would do with the answer, is not measured.
 */
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { world, type World } from '../tests/harness.ts'

type Obj = Record<string, any>
const SET = JSON.parse(readFileSync(new URL('./search-quality/newcomer.json', import.meta.url), 'utf8')) as Obj, WIDE = 'shop_work', LIMIT_MS = 4000, misses: Obj[] = []
const part = (n: number, of: number): string => `${n}/${of}`, WAYS = ['zh', 'en', 'mixed'] as const

async function fill(w: World, words: boolean): Promise<void> {
  const put = async (id: string, revision: number, title: string, steps: string, kinds: string[], markets: string[], search?: string[]) => {
    if (revision === 1) await w.sql(`INSERT INTO assets(org_id,asset_id,kind,maintainer_id) VALUES ('studio',$1,'skill','user_lin')`, [id])
    await w.sql(`INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,payload,digest,applicability,status,verified_at) VALUES ('studio',$1,$2,'skill',$3,'user_lin','lin','org','r','studio-internal-demo',$4,$5,$6,'verified',$7)`,
      [id, revision, title, { inputs: '现有材料', steps, outputs: '结果' }, `${id}-${revision}`, { task_kinds: [WIDE, ...kinds], languages: ['*'], markets }, new Date(Date.UTC(2026, 11, revision))])
    if (search) await w.sql('INSERT INTO asset_details(org_id,asset_id,revision,details) VALUES (\'studio\',$1,$2,$3)', [id, revision, { search_words: search }])
  }
  for (const m of SET['methods']) {
    const old = m['id'] === SET['older'].id
    if (old) await put(m['id'], 1, m['title'], SET['older'].steps, [m['kind']], ['*'])
    await put(m['id'], old ? 2 : 1, m['title'], m['steps'], [m['kind']], m['market'] ? [m['market']] : ['*'], words ? m['words'] : undefined)
  }
  for (const [i, thing] of SET['things'].entries()) for (const [j, [chore, steps]] of SET['chores'].entries()) await put(`chore-${i}-${j}`, 1, `${thing}${chore}`, steps.replace('{}', thing), [], ['*'])
  await w.sql('ANALYZE')
}
const known = (id: string): Obj => SET['methods'].find((m: Obj) => m['id'] === id)
const idOf = (ref: string): string => ref.split('@')[0]!

/** Right: the first usable answer is the method asked for. Wrong use: whoever takes the first usable one would follow another method. Opened: that very version, read afterwards, has the text that holds today. */
async function searched(w: World, label: string, more: (find: Obj | null) => Obj): Promise<void> {
  const s = await w.session('zhou', 'codex', 'studio'), n = { first: 0, three: 0, wrong: 0, opposite: 0, opened: 0, none: 0, slow: 0, empty: 0, named: 0, front: 0, nobody: 0 }, by: Obj = {}
  let listed: string[] = []
  const ask = async (body: Obj) => { const t = performance.now(), { items, titles } = await s.call('search_assets', { limit: 3, ...body }); listed = (titles?.items ?? []).map(idOf); if (performance.now() - t > LIMIT_MS) n.slow++; return items.filter((x: Obj) => x['usable']).map((x: Obj) => x['ref'] as string) as string[] }
  for (const r of SET['requests']) for (const way of WAYS) {
    const m = known(r['find']), refs = await ask({ query: r[way], ...(r['market'] ? { market: r['market'] } : {}), ...more(m) }), ids = refs.map(idOf), first = ids[0] === m['id'], b = by[way] ??= { first: 0, three: 0 }
    n.first += +first; b.first += +first; n.three += +ids.includes(m['id']); b.three += +ids.includes(m['id']); n.wrong += +(ids.length > 0 && !first); n.opposite += +(!!m['pair'] && ids[0] === m['pair'])
    if (first) n.opened += +((await s.call('get_version', { ref: refs[0] })).payload.steps === m['steps'])
    if (!refs.length) { n.empty++; n.named += +listed.includes(m['id']); n.front += +listed.slice(0, 20).includes(m['id']) }
    if (!first) misses.push({ label, asked: r[way], want: m['id'], got: ids })
  }
  for (const query of SET['none']) { const refs = await ask({ query, ...more(null) }); n.none += +(refs.length > 0); n.nobody += +(!refs.length && listed.length > 0); if (refs.length) misses.push({ label, asked: query, want: null, got: refs.map(idOf) }) }
  const of = SET['requests'].length * 3
  console.log(`${label}\n  first ${part(n.first, of)}, first three ${part(n.three, of)} (${WAYS.map((x) => `${x} ${part(by[x].first, of / 3)}, ${part(by[x].three, of / 3)}`).join('; ')})\n  another method first ${part(n.wrong, of)}, the rule of the other market first ${part(n.opposite, 12)}; right version opened ${part(n.opened, n.first)}\n  no answer exists but something is offered ${part(n.none, SET['none'].length)}; over ${LIMIT_MS} ms ${part(n.slow, of + SET['none'].length)}`)
  console.log(`  nothing matched ${part(n.empty, of)}: the right method is named among the titles to choose from ${part(n.named, n.empty)}, within the first twenty ${part(n.front, n.empty)} (named is not chosen); no-answer requests that get such a list ${part(n.nobody, SET['none'].length)}`)
}
async function suggested(w: World): Promise<void> {
  const s = await w.session('zhou', 'codex', 'studio'), cards = async (body: Obj) => (await s.call('suggest_assets', { explicit: true, ...body })) as Obj, n = { card: 0, only: 0, wrong: 0, titled: 0, both: 0, market: 0, unrelated: 0, listed: 0 }
  for (const m of SET['methods']) {
    const r = await cards({ task_kind: m['kind'], ...(m['market'] ? { market: m['market'] } : {}) }), ids = r['cards'].map((c: Obj) => idOf(c['ref'])); n.card += +ids.includes(m['id']); n.only += +(ids.length === 1 && ids[0] === m['id']); n.wrong += +(ids.length > 0 && ids[0] !== m['id'])
    const wide = await cards({ task_kind: WIDE, ...(m['market'] ? { market: m['market'] } : {}) }); n.titled += +!!wide['titles']?.items.some((x: string) => x.startsWith(`${m['id']}@`))
    if (m['market']) { const open = await cards({ task_kind: m['kind'] }), all = open['cards'].map((c: Obj) => idOf(c['ref'])); n.both += +(all.includes(m['id']) && all.includes(m['pair'])); n.market += +(open['cards'].length > 0 && open['cards'].every((c: Obj) => c['limits'].some((l: string) => /CN|US/.test(l)))) }
  }
  for (const task_kind of SET['unrelated']) { const r = await cards({ task_kind }); n.unrelated += +(r['cards'].length > 0); n.listed += +!!r['titles'] }
  const all = SET['methods'].length
  console.log(`a suggestion for a category\n  the right narrow category: on a card ${part(n.card, all)}, alone ${part(n.only, all)}, another first ${part(n.wrong, all)}\n  only the wide category: named among the titles ${part(n.titled, all)} (a title is not yet the method)\n  no market said where the markets differ: both offered ${part(n.both, 4)}, every card names its market ${part(n.market, 4)}\n  unrelated work: a card ${part(n.unrelated, SET['unrelated'].length)}, only titles to choose from ${part(n.listed, SET['unrelated'].length)}`)
  const code = async (p: Promise<unknown>) => p.then((r) => (r as Obj)['cards'] ? `answer with ${(r as Obj)['cards'].length} cards` : 'answer', (e: Obj) => e['code'] as string)
  console.log(`  told apart: not agreed to: ${await code(s.call('suggest_assets', { task_kind: 'return_reply' }))}; nothing there: ${await code(s.call('suggest_assets', { task_kind: 'tax_filing', explicit: true }))}; not there or not allowed: ${await code((await w.session('zhou', 'codex', 'studio')).call('get_version', { ref: 'nobody-has-this@1' }))}`)
}

test('somebody new looks for a method', async () => {
  for (const words of [true, false]) {
    const w = await world(); await fill(w, words); const of = words ? 'with search words of the authors' : 'without search words'
    await searched(w, `${of}, no category`, () => ({})); await searched(w, `${of}, only the wide category`, () => ({ task_kind: WIDE })); await searched(w, `${of}, the right narrow category`, (m) => ({ task_kind: m ? m['kind'] : WIDE }))
    if (words) await suggested(w)
  }
  if (process.argv.includes('--misses')) for (const m of misses) console.log(JSON.stringify(m))
})
