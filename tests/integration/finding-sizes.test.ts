/**
 * Finding among 1 to 10000 methods of one kind of work, from a person's sentence. SCRIPT-DRIVEN, on invented data and without a model: the script stands in for the agent that turns the sentence into a call, so this shows what an agent is given to
 * choose from and what that costs, not that a real one chooses well. What it sends is the kind of work, and else only words that stand in the sentence. It knows neither title nor id, and takes a title only when every word of the sentence fits exactly one.
 * `node scripts/finding-scale.ts` measures many kinds, other names for the work and long shelves around it.
 */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { startTestService } from '#service/testing.ts'
import { file, type Filed } from '../../scripts/search-quality.ts'
import { world, type World } from '../harness.ts'
import { type Obj } from './office.kit.ts'
import { walk } from './walk.kit.ts'

const KIND = 'jar_label', MARKETS = ['SG', 'TH', 'JP', 'VN', 'MY', 'ID', 'PH', 'KR', 'DE', 'FR'], LAND: Record<string, string> = { SG: '新加坡', TH: '泰国', JP: '日本', VN: '越南', MY: '马来西亚', ID: '印尼', PH: '菲律宾', KR: '韩国', DE: '德国', FR: '法国', PT: '葡萄牙' }
const TASTE = ['草莓', '蓝莓', '橙子', '无花果', '山楂', '柠檬', '芒果', '菠萝', '樱桃', '黑加仑', '杏子', '桃子', '梨子', '苹果', '葡萄', '柚子', '荔枝', '石榴', '桑葚', '猕猴桃', '生姜', '南瓜', '番茄', '辣椒', '洋葱'], SORT = ['果酱', '蜂蜜', '糖浆', '酱料'], JAR = ['玻璃罐', '塑料瓶', '铁盒', '纸杯', '陶罐', '软袋', '小样装', '礼盒装', '挤压瓶', '大桶装']
assert.equal(TASTE.length * SORT.length * JAR.length * MARKETS.length, 10_000)
/** Number `n` of all of them: what is in it, in what, and for which market. Its neighbours differ in one of these alone. */
const goods = (n: number) => ({ taste: TASTE[Math.floor(n / 10) % 25]!, jar: JAR[Math.floor(n / 250) % 10]!, sort: SORT[Math.floor(n / 2500)]!, market: MARKETS[n % 10]! })
/** `bound`: the market is a condition on record. Otherwise it stands in the title, as people write it who set no condition. */
const shelf = (size: number, bound: boolean): Filed[] => Array.from({ length: size }, (_, n) => { const g = goods(n); return { id: `label-${n}`, title: `${g.jar}${g.taste}${g.sort}标签怎么写${bound ? '' : `（${LAND[g.market]}）`}`, kinds: [KIND], ...(bound ? { markets: [g.market] } : {}) } })

interface Asked { say: string; words: string[]; market?: string }
const sentence = (g: ReturnType<typeof goods>): Asked => ({ say: `帮我写一张发往${LAND[g.market]}的标签，是${g.taste}味的${g.sort}，用${g.jar}装。`, words: [g.taste, g.sort, g.jar], market: g.market })
interface Seen { calls: number; characters: number; ms: number; shown: number; named: string | null; how: string }
/** One look as the answers say it: by the kind, with the market if it is told that this narrows, then a search by the words of the sentence. */
async function looks(call: (name: string, args: Obj) => Promise<Obj>, a: Asked, bound: boolean): Promise<Seen> {
  for (const x of a.words) assert.ok(a.say.includes(x), `the sentence does not say ${x}`); const out: Seen = { calls: 0, characters: 0, ms: 0, shown: 0, named: null, how: 'nothing' }, words = bound ? a.words : [...a.words, LAND[a.market!]!]
  const ask = async (name: string, args: Obj) => { const t = performance.now(), r = await call(name, args); out.ms += performance.now() - t; out.calls++; out.characters += JSON.stringify(r).length; return r }
  const choose = (how: string, titles: [string, string][]): boolean => { out.shown = Math.max(out.shown, titles.length); const fit = titles.filter(([, t]) => words.every((x) => t.includes(x))); if (fit.length === 1) Object.assign(out, { named: fit[0]![0], how }); return fit.length === 1 }
  const titles = (r: Obj): [string, string][] => [...(r['titles']?.items ?? []).map((x: string) => [x.slice(0, x.indexOf(' ')), x]), ...(r['omitted'] ?? []).map((x: Obj) => [x['ref'], x['title'] ?? ''])], cards = (r: Obj): [string, string][] => r['cards'].filter((c: Obj) => { const only = c['limits'].find((l: string) => l.startsWith('Only for markets: ')); return !only || only.includes(a.market) }).map((c: Obj) => [c['ref'], c['title']])
  let r = await ask('suggest_assets', { task_kind: KIND }), market = bound && r['narrow_by']?.market ? { market: a.market } : {}
  if (Object.keys(market).length) r = await ask('suggest_assets', { task_kind: KIND, ...market }); if (choose('a card', cards(r)) || choose('a title', titles(r))) return out
  const found = await ask('search_assets', { query: words.join(' '), task_kind: KIND, ...market }); if (found['cut']) out.how = 'gave no answer in time'; choose('the search', found['items'].filter((x: Obj) => ['*', a.market].some((m) => x['applicability'].markets.includes(m))).map((x: Obj) => [x['ref'], x['title']])); return out
}
const middle = (l: number[], q = 0.5): number => [...l].sort((a, b) => a - b)[Math.min(l.length - 1, Math.floor(l.length * q))]!
async function filled(size: number, bound: boolean) {
  const w: World = await world(); await w.sql(`DO $$ BEGIN SET LOCAL session_replication_role=replica; UPDATE asset_versions SET status='suspended' WHERE org_id='studio'; END $$`); await w.sql('UPDATE orgs SET auto_suggest=true'); await file(w, shelf(size, bound))
  const s = await startTestService(w), zhou = await walk(s, 'studio').client('zhou', 'Codex', true); after(s.close); return async (name: string, args: Obj): Promise<Obj> => { const got = await zhou(name, args); if (got.error === null) return got.body['data']; assert.deepEqual([name, got.error], ['search_assets', 'UNAVAILABLE'], JSON.stringify(got.body)); return { items: [], cut: true } }
}

for (const size of [1, 3, 6, 7, 40, 95, 1000, 10_000]) for (const bound of [true, false]) test(`${size} of one kind, the market ${bound ? 'is a condition' : 'stands in the title'}: the right one is named, or none`, { timeout: 240_000, ...(size === 10_000 && bound ? { todo: 'a search with two conditions together is not answered within its 8 seconds: the plan expects one row and repeats the check of rights for each method' } : {}) }, async () => {
  const call = await filled(size, bound), asks = Math.min(size, size === 10_000 && bound ? 3 : 12), at = Array.from({ length: asks }, (_, k) => Math.floor((k + 0.5) * size / asks)), seen: Seen[] = []
  for (const n of at) { const x = await looks(call, sentence(goods(n)), bound); assert.ok(x.named === null || x.named === `label-${n}@1`, `${sentence(goods(n)).say} -> ${x.named}`); seen.push(x) }
  // Nothing fits: other goods of the same kind, and a market nobody wrote for. Honest is to name none, and to say so within the same few calls.
  const g = goods(0), none: Seen[] = []; for (const [taste, market] of [['榴莲', g.market], [g.taste, 'PT']] as const) { const x = await looks(call, sentence({ ...g, taste, market }), bound); assert.equal(x.named, null); none.push(x) }
  console.log('MEASURED ' + JSON.stringify({ driven_by: 'script', under_one_kind: size, market: bound ? 'condition' : 'in the title', asked: seen.length, right_one_named: seen.filter((x) => x.named).length, by: Object.fromEntries(['a card', 'a title', 'the search', 'gave no answer in time', 'nothing'].map((h) => [h, seen.filter((x) => x.how === h).length])), calls: middle(seen.map((x) => x.calls)), characters: middle(seen.map((x) => x.characters)), shown_at_once: middle(seen.map((x) => x.shown)), ms: Math.round(middle(seen.map((x) => x.ms))), ms_most: Math.round(middle(seen.map((x) => x.ms), 1)), nothing_fits: Object.fromEntries(['other goods', 'other market'].map((what, k) => [what, { calls: none[k]!.calls, characters: none[k]!.characters, shown: none[k]!.shown }])) }))
  assert.equal(seen.filter((x) => x.named).length, seen.length, 'the right one was in reach of the words that the person said'); assert.ok(seen.every((x) => x.calls <= 3))
})
test('work that nobody has a method for: one look says nothing, among 95 and among 10000', async () => {
  for (const size of [95, 10_000]) { const call = await filled(size, true), t = performance.now(), r = await call('suggest_assets', { task_kind: 'violin_tuning' }); assert.deepEqual(r['cards'], []); console.log('MEASURED ' + JSON.stringify({ driven_by: 'script', work: 'nobody has a method', of_other_work: size, calls: 1, characters: JSON.stringify(r).length, titles: r['titles']?.items.length ?? 0, ms: Math.round(performance.now() - t) })) }
})
/** The same two conditions alone, so that the growth is seen: with each of them the search stays quick. */
test('a search with a kind and a market takes no longer among 2000 than with either of them', { todo: 'fifteen times as long, and the square of the number: 5000 of one kind give no answer at all' }, async () => {
  const call = await filled(2000, true), timed = async (more: Obj) => { await call('search_assets', { query: '草莓 果酱', limit: 3, ...more }); const t = performance.now(); await call('search_assets', { query: '草莓 果酱', limit: 3, ...more }); return Math.round(performance.now() - t) }
  const kind = await timed({ task_kind: KIND }), market = await timed({ market: 'SG' }), both = await timed({ task_kind: KIND, market: 'SG' }); console.log('MEASURED ' + JSON.stringify({ driven_by: 'script', search_among: 2000, ms_with_the_kind: kind, ms_with_the_market: market, ms_with_both: both })); assert.ok(both < 4 * Math.max(kind, market), `${both} ms, against ${kind} and ${market}`)
})
