/**
 * node scripts/finding-scale.ts [--to <file.csv>] [--only few|far|room|time]      Is the right method still found when more are filed under one name, and when many stand around it? On invented data, without a model.
 * `--only room`: with titles of ordinary length, how many are listed and whether the condition that tells them apart is named, by the number of methods under the name and of others around them.
 * `--only time`: how long one question takes, and how long the whole process stands still meanwhile, when each of many methods is for many languages, asked without a language and with one.
 * Needs a local PostgreSQL like the tests (TEST_DATABASE_URL, else scripts/pg-local.sh). Makes databases of its own and removes them. About five minutes in all.
 * The one who asks is a program that knows the work: its kind, market, language and shop. It does what the answer says and picks the right title whenever that is there. So this shows what an agent
 * is given to choose from, never whether a real one chooses well, and says nothing of what is delivered in the end. The first card, titles and what was read whole are counted apart.
 */
import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { World } from '../tests/harness.ts'
import { file, type Filed } from './search-quality.ts'

type Obj = Record<string, any>
/** The name it is filed under, what it is, and another name that somebody who never saw ours would send. */
const WORKS: [kind: string, title: string, other: string][] = [['menu_board', '菜单板书写', 'chalk_sign'], ['bouquet_wrap', '花束包装', 'gift_packing'], ['tyre_change', '换胎检查', 'wheel_service'], ['tank_clean', '鱼缸清洗', 'aquarium_care'], ['key_copy', '配钥匙登记', 'duplicate_keys'],
  ['tent_setup', '帐篷搭建', 'camp_shelter'], ['dough_rest', '面团醒发', 'bread_proofing'], ['piano_move', '钢琴搬运', 'heavy_transport'], ['lens_fit', '镜片装配', 'glasses_mount'], ['seed_store', '种子存放', 'grain_keeping']]
/** One name, two trades. */
const DOUBLE: [kind: string, one: string, two: string][] = [['release_note', '新书上市通稿', '软件更新说明'], ['plate_check', '车牌核对', '餐盘验收'], ['press_run', '印刷机开机', '衬衫熨烫'], ['stock_count', '仓库盘点', '高汤用量']]
/** Work that nobody here has a method for. */
const ABSENT = ['violin_tuning', 'visa_letter', 'roof_repair', 'bee_transfer', 'radio_script', 'ice_carving']
const SHOPS = Array.from({ length: 100 }, (_, n) => `${'东南西北'[n % 4]}${'山河湖桥林'[Math.floor(n / 4) % 5]}${'一二三四五'[Math.floor(n / 20)]}店`), MARKETS = ['SG', 'TH', 'JP', 'VN', 'MY', 'ID', 'PH', 'KR', 'DE', 'FR', 'IT', 'ES', 'PL', 'SE', 'BR', 'MX'], LANGUAGES = ['en', 'th', 'ja', 'vi', 'ms', 'id', 'tl', 'ko', 'de', 'fr', 'it', 'es', 'pl', 'sv', 'pt', 'es']
const THINGS = ['菜单', '花束', '轮胎', '鱼缸', '钥匙', '帐篷', '面团', '钢琴', '镜片', '种子', '木箱', '灯具', '地毯', '水壶', '雨伞', '相框'], CHORES = ['清洗', '包装', '检查', '登记', '搬运', '存放', '装配', '搭建', '报价', '验收', '维修', '陈列', '退换', '标签', '照片', '培训'], PLACES = ['早班', '夜班', '周末', '节日', '雨天', '换季', '开业', '搬迁']
export interface Task { group: string; ask: string; right: string | null; shop: string; words: string; /** Another short name for it, in the language of the titles. */ name: string; market?: string; language?: string }

/** `n` methods under every name. In one half of the works each is for one market and language; in the other half nothing on record tells them apart, only the shop in the title. The right one is never the newest and stands at a fixed place. */
export function library(n: number): { methods: Filed[]; tasks: Task[] } {
  const methods: Filed[] = [], tasks: Task[] = []
  for (const [w, [kind, title, other]] of WORKS.entries()) {
    const bound = w % 2 === 0, right = Math.floor(n / 2)
    for (let k = 0; k < n; k++) methods.push({ id: `${kind}-${k}`, title: `${title}（${SHOPS[k]}）`, kinds: [kind], ...(bound ? { markets: [MARKETS[k % 16]!], languages: [LANGUAGES[k % 16]!] } : {}) })
    const known = { right: `${kind}-${right}`, shop: SHOPS[right]!, words: `${title} ${SHOPS[right]}`, name: title, ...(bound ? { market: MARKETS[right % 16]!, language: LANGUAGES[right % 16]! } : {}) }
    tasks.push({ group: bound ? 'a condition tells them apart' : 'only the title does', ask: kind, ...known }, { group: 'another name for the work', ask: other, ...known })
  }
  for (const [kind, one, two] of DOUBLE) for (const [t, title] of [one, two].entries()) { for (let k = 0; k < Math.ceil(n / 2); k++) methods.push({ id: `${kind}-${t}-${k}`, title: `${title}（${SHOPS[k]}）`, kinds: [kind] }); tasks.push({ group: 'one name, two meanings', ask: kind, right: `${kind}-${t}-0`, shop: SHOPS[0]!, words: `${title} ${SHOPS[0]}`, name: title }) }
  for (const ask of ABSENT) tasks.push({ group: 'no method for it', ask, right: null, shop: '', words: ask.replaceAll('_', ' '), name: ask.replaceAll('_', ' ') })
  return { methods, tasks }
}
/** Of the same trades and in the same words. `careless`: every fiftieth is filed under one of the names that are asked for. */
export function around(size: number, careless: boolean): Filed[] {
  return Array.from({ length: size }, (_, i): Filed => {
    const n = (i * 7919) % (THINGS.length * CHORES.length * PLACES.length * 5), thing = THINGS[n % 16]!, chore = CHORES[Math.floor(n / 16) % 16]!, place = PLACES[Math.floor(n / 256) % 8]!
    return { id: `near-${i}`, title: `${place}${thing}${chore}，第${1 + Math.floor(n / 2048)}版`, kinds: [careless && i % 50 === 7 ? WORKS[Math.floor(i / 50) % WORKS.length]![0] : `${['daily', 'weekly', 'monthly', 'yearly'][n % 4]}_task_${Math.floor(n / 16) % 40}`] }
  })
}
export interface Seen { group: string; first: boolean; wrong: boolean; card: boolean; title: boolean; titles: number; bytes: number; /** The same after the further calls that the answer asks for. */ calls: number; then: { first: boolean; card: boolean; title: boolean; titles: number }; search: boolean; whole: boolean; ms: number }

export async function look(w: World, tasks: Task[]): Promise<Seen[]> {
  const s = await w.session('zhou', 'codex', 'studio'), out: Seen[] = [], id = (x: string) => x.split('@')[0]!
  for (const t of tasks) {
    const cardsOf = (r: Obj): string[] => r['cards'].map((c: Obj) => id(c['ref'])), titlesOf = (r: Obj): string[] => [...(r['titles']?.items ?? []).map((x: string) => id(x.split(' ')[0]!)), ...(r['omitted'] ?? []).map((x: Obj) => id(x['ref']))]
    const state = (r: Obj) => ({ first: t.right !== null && cardsOf(r)[0] === t.right, card: t.right !== null && cardsOf(r).includes(t.right), title: t.right !== null && titlesOf(r).includes(t.right), titles: titlesOf(r).length })
    const began = performance.now(), one: Obj = await s.call('suggest_assets', { task_kind: t.ask, explicit: true }), ms = performance.now() - began, was = state(one), narrow: Obj = one['narrow_by'] ?? {}
    let calls = 1, last = one, search = false
    // As the answer says: the conditions that it names and that are known here. Otherwise the title. Only without that another short name, where it was not a name in use, and then the search by exact words.
    const by = Object.fromEntries((['market', 'language'] as const).filter((k) => narrow[k] && t[k]).map((k) => [k, t[k]]))
    if (!was.card && Object.keys(by).length) { last = await s.call('suggest_assets', { task_kind: t.ask, explicit: true, ...by }); calls++ }
    else if (!was.card && !was.title && !one['too_wide']) { last = await s.call('suggest_assets', { task_kind: t.name, explicit: true }); calls++ }
    const then = state(last)
    if (t.right !== null && !then.card && !then.title && !was.title) { calls++; search = (await s.call('search_assets', { query: t.words, limit: 3 }) as Obj)['items'].slice(0, 3).some((x: Obj) => id(x['ref']) === t.right) }
    let whole = false
    if (t.right !== null && (then.card || then.title || was.title || search)) { const v: Obj = await s.call('get_version', { ref: `${t.right}@1` }); whole = v['ref'] === `${t.right}@1` && v['usable'] === true && ['inputs', 'steps', 'outputs'].every((k) => typeof v['payload']?.[k] === 'string') }
    out.push({ group: t.group, ...was, wrong: cardsOf(one).length > 0 && !was.first, bytes: Buffer.byteLength(JSON.stringify(one)), calls, then, search, whole, ms })
  }
  return out
}
/** `n` methods under one name, each for `each` of `of` languages; `region`: with a region, as in en-AB. */
export const spoken = (n: number, each: number, of: number, region = false): Filed[] => {
  const letters = 'abcdefghijklmnopqrstuvwxyz', codes = Array.from({ length: of }, (_, k) => (region ? `${['en', 'zh', 'es', 'ar'][k % 4]}-${letters[Math.floor(k / 4) % 26]!.toUpperCase()}${letters[Math.floor(k / 104)]!.toUpperCase()}` : `${letters[k % 26]}${letters[Math.floor(k / 26)]}`))
  return Array.from({ length: n }, (_, k) => ({ id: `spoken-${k}`, title: `${SHOPS[k % 100]} ${k}`, kinds: ['many_languages'], languages: Array.from({ length: each }, (_, j) => codes[(k * 7 + j * 3) % of]!) }))
}
/** `n` methods under one name with titles of ordinary length, for twenty markets, and `others` for other work. */
export const ordinary = (n: number, others: number): Filed[] => [...Array.from({ length: n }, (_, k): Filed => ({ id: `own-${k}`, title: `${SHOPS[k % 100]}玻璃罐标签的写法与核对要点，第 ${k} 号`, kinds: ['jar_label'], markets: [`M${String.fromCharCode(65 + (k % 20))}`] })),
  ...Array.from({ length: others }, (_, k): Filed => ({ id: `other-${k}`, title: `${THINGS[k % 16]}${CHORES[Math.floor(k / 16) % 16]}的做法，第 ${k} 号`, kinds: [`other_work_${k % 12}`] }))]
/** One question, and the longest time in which nothing else in this process could run. */
export async function standstill(w: World, language?: string): Promise<{ ms: number; stood_still_ms: number }> {
  const s = await w.session('zhou', 'codex', 'studio'), ask = () => s.call('suggest_assets', { task_kind: 'many_languages', explicit: true, ...(language ? { language } : {}) }); await ask()
  let last = performance.now(), longest = 0; const tick = () => { const now = performance.now(); longest = Math.max(longest, now - last); last = now }, timer = setInterval(tick, 2), began = performance.now()
  try { await ask(); tick(); return { ms: Math.round(performance.now() - began), stood_still_ms: Math.round(longest) } } finally { clearInterval(timer) }
}
const middle = (l: number[], q = 0.5): number => [...l].sort((a, b) => a - b)[Math.min(l.length - 1, Math.floor(l.length * q))]!
export function table(n: number, near: string, seen: Seen[]): Obj[] {
  return [...new Set(seen.map((x) => x.group))].map((group) => {
    const l = seen.filter((x) => x.group === group), count = (f: (x: Seen) => boolean) => l.filter(f).length
    return { under_one_name: n, around: near, group, tasks: l.length, first_card: count((x) => x.first), another_card_first: count((x) => x.wrong), any_card: count((x) => x.card), among_titles: count((x) => x.title), titles_shown: middle(l.map((x) => x.titles)), bytes: middle(l.map((x) => x.bytes)),
      then_first_card: count((x) => x.then.first), then_any_card: count((x) => x.then.card), then_among_titles: count((x) => x.then.title), then_titles_shown: middle(l.map((x) => x.then.titles)), by_search: count((x) => x.search), read_whole: count((x) => x.whole), calls_before_reading: middle(l.map((x) => x.calls)), ms_median: Math.round(middle(l.map((x) => x.ms))), ms_most: Math.round(middle(l.map((x) => x.ms), 1)) }
  })
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { default: test } = await import('node:test'), { world } = await import('../tests/harness.ts'), arg = (name: string) => { const at = process.argv.indexOf(name); return at < 0 ? undefined : process.argv[at + 1] }, only = arg('--only'), rows: Obj[] = []
  const few: [number, number, boolean][] = [1, 3, 6, 7, 40, 95].map((n) => [n, 0, false]), far: [number, number, boolean][] = [1, 7, 40].flatMap((n) => [[n, 1000, false], [n, 10_000, false], [n, 10_000, true]] as [number, number, boolean][])
  test('finding at every size', { timeout: 3_000_000 }, async () => {
    for (const [n, size, careless] of [...(!only || only === 'few' ? few : []), ...(!only || only === 'far' ? far : [])]) {
      const w = await world(), { methods, tasks } = library(n); await w.sql(`DO $$ BEGIN SET LOCAL session_replication_role=replica; UPDATE asset_versions SET status='suspended' WHERE org_id='studio'; END $$`); await file(w, [...methods, ...around(size, careless)])
      const part = table(n, size ? `${size}${careless ? ', 2% under the same names' : ''}` : 'none', await look(w, tasks)); rows.push(...part); console.table(part.map(({ around: near, under_one_name, ...x }) => ({ size: `${under_one_name} / ${near}`, ...x })))
    }
    if (only === 'time') for (const [n, each, of, region] of [[40, 20, 60], [100, 20, 60], [300, 20, 60], [200, 5, 40, true], [300, 20, 100, true], [1000, 20, 200, true]] as [number, number, number, boolean?][]) {
      const w = await world(), methods = spoken(n, each, of, region); await file(w, methods)
      for (const language of [undefined, methods[0]!.languages![0]!]) { rows.push({ under_one_name: n, languages_each: each, different_languages: of, with_region: region === true, language_given: language !== undefined, ...await standstill(w, language) }); console.table(rows.slice(-1)) }
    }
    if (only === 'room') for (const [n, size] of [[40, 0], [50, 0], [60, 0], [80, 0], [95, 0], [140, 0], [8, 60], [8, 100], [8, 150], [8, 180], [8, 200], [8, 220], [8, 240], [8, 260], [8, 280], [8, 400]] as [number, number][]) {
      const w = await world(); await w.sql(`DO $$ BEGIN SET LOCAL session_replication_role=replica; UPDATE asset_versions SET status='suspended' WHERE org_id='studio'; END $$`); await file(w, ordinary(n, size))
      const s = await w.session('zhou', 'codex', 'studio'), ask = (more: Obj): Promise<Obj> => s.call('suggest_assets', { task_kind: 'jar_label', explicit: true, ...more }), r = await ask({}), items: string[] = r['titles']?.items ?? [], then = await ask({ market: 'MC' })
      rows.push({ under_one_name: n, others: size, titles: items.length, of_these_under_the_name: items.filter((x) => x.startsWith('own-')).length, more: r['titles']?.more === true, narrow_by: Object.keys(r['narrow_by'] ?? {}).filter((k) => k !== 'how').join(' ') || 'none', cards_with_the_market: then['cards'].length }); console.table(rows.slice(-1))
    }
    const cell = (x: unknown) => (/[",]/.test(String(x)) ? `"${String(x).replaceAll('"', '""')}"` : String(x)), to = arg('--to'); if (to) writeFileSync(to, `${[Object.keys(rows[0]!), ...rows.map((r) => Object.values(r))].map((r) => r.map(cell).join(',')).join('\n')}\n`)
  })
}
