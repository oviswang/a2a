/** Codes of languages and markets and names of work are compared the same way wherever something is looked for or compared. Made-up content. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { complete, join, judgeAll, put, share, world } from './assets-fixtures.ts'

type Obj = Record<string, any>
const w = await world(); await judgeAll(w)
const zhou = await w.session('zhou', 'codex', 'studio'), lin = await w.session('lin', 'claude_code', 'studio')
const about = (task: string, languages: string[], markets = ['*']) => ({ about: { task_kinds: [task], languages, markets } })
const suggested = async (task_kind: string, more: Obj = {}): Promise<Obj> => zhou.call('suggest_assets', { task_kind, explicit: true, ...more })
const cards = async (task: string, more: Obj = {}): Promise<string[]> => (await suggested(task, more)).cards.map((c: Obj) => c['ref'].split('@')[0]).sort()
const searched = async (task_kind: string, more: Obj = {}): Promise<string[]> => (await zhou.call('search_assets', { task_kind, ...more })).items.map((x: Obj) => x['ref'].split('@')[0])

test('both lookups find the same methods for a language, however its code is written, and nothing for another region', async () => {
  for (const [id, languages] of [['cn', ['zh-CN']], ['tw', ['zh_TW']], ['base', ['zh']], ['us', ['en-US']]] as const) await put(w, `${id}@1`, { title: `Method ${id}`, ...about('tag_work', [...languages]) })
  for (const [language, found] of [['zh', ['base', 'cn', 'tw']], ['zh-CN', ['base', 'cn']], ['ZH_cn', ['base', 'cn']], ['zh-Hant', ['base', 'tw']], ['en', ['us']], ['en-GB', []], ['fr', []]] as const) {
    assert.deepEqual(await cards('tag_work', { language }), found, `suggest ${language}`); assert.deepEqual((await searched('tag_work', { language })).sort(), found, `search ${language}`)
  }
  assert.equal((await searched('tag_work', { language: 'zh-CN' }))[0], 'cn', 'the one for exactly this language first'); assert.equal((await suggested('tag_work', { language: 'zh_cn' })).cards[0].ref, 'cn@1')
  assert.ok((await suggested('tag_work', { language: 'zh' })).cards.find((c: Obj) => c['ref'] === 'cn@1').limits.includes('仅限语言：zh-CN'), 'the card still says for which')
  assert.deepEqual((await suggested('tag_work', { language: 'fr' })).not_matched, { language: ['en-us', 'zh', 'zh-cn', 'zh_tw'] })
})

test('a part that holds for one region only is told where the work may be for another, and not where it is for that one', async () => {
  await put(w, 'part@1', { kind: 'knowledge', title: 'Regional rule', ...about('other_work', ['zh-CN']) })
  await put(w, 'wide@1', about('part_work', ['zh'])); await join(w, 'wide@1', 'part@1', 'depends_on', 'required')
  const told = async (language: string) => (await suggested('part_work', { language })).cards[0].limits.some((x: string) => x.includes('Regional rule'))
  assert.deepEqual([await told('zh'), await told('zh_CN'), await told('zh-Hans-CN')], [true, false, false])
  const beside = async (): Promise<Obj> => (await zhou.call('get_version', { ref: 'wide@1' })).beside
  if (w.env.orgLearning !== 'off') assert.deepEqual((await beside()).narrower.map((n: Obj) => [n['ref'], n['languages']]), [['part@1', ['zh-CN']]])
})

test('two facts that say different things are noticed however language, market or kind of work are written', async () => {
  const fact = (scope: string, statement: string) => ({ payload: { ...complete.knowledge.payload, scope }, details: { ...complete.knowledge.details, statement } })
  let n = 0
  const against = async (mine: Obj, theirs: Obj): Promise<boolean> => {
    const id = `fact-${++n}`, scope = `scope ${n}`; await put(w, `${id}@1`, { kind: 'knowledge', ...fact(scope, 'one'), about: { task_kinds: ['a_b'], languages: ['zh'], markets: ['sg'], ...theirs } })
    const p = await lin.call('prepare_share', share('knowledge', { ...fact(scope, 'other'), applicability: { task_kinds: ['a_b'], languages: ['zh'], markets: ['sg'], ...mine } })); await lin.call('cancel_share', { intent_id: p.intent_id })
    return p.preview.contradicts.includes(`${id}@1`)
  }
  for (const [mine, theirs] of [[{}, {}], [{ languages: ['zh-CN'] }, {}], [{}, { languages: ['zh-CN'] }], [{ languages: ['zh-CN'] }, { languages: ['zh_CN'] }], [{ markets: ['SG'] }, {}], [{ task_kinds: ['A-B'] }, {}], [{ task_kinds: ['a b'] }, {}]] as Obj[][]) assert.equal(await against(mine!, theirs!), true, JSON.stringify([mine, theirs]))
  for (const [mine, theirs] of [[{ languages: ['zh-CN'] }, { languages: ['zh-TW'] }], [{ languages: ['en'] }, {}], [{ markets: ['my'] }, {}], [{ task_kinds: ['a'] }, {}]] as Obj[][]) assert.equal(await against(mine!, theirs!), false, JSON.stringify([mine, theirs]))
})

test('a name of work meets itself in capitals and in another form of the same letters', async () => {
  const names: [string, string][] = [['ПРОВЕРКА_субтитров', 'проверка_субтитров'], ['VÉRIFIER_titres'.normalize('NFD'), 'vérifier_titres'.normalize('NFC')], ['kiểm_tra'.normalize('NFC'), 'Kiểm-Tra'.normalize('NFD')], ['ΈΛΕΓΧΟΣ', 'έλεγχος']]
  for (const [i, [filed, said]] of names.entries()) {
    await put(w, `letters-${i}@1`, about(filed, ['*']))
    for (const name of [filed, said, said.toUpperCase()]) { assert.deepEqual(await cards(name), [`letters-${i}`], `suggest ${i} ${name}`); assert.deepEqual(await searched(name), [`letters-${i}`], `search ${i} ${name}`) }
    await w.sql(`UPDATE asset_versions SET status='suspended' WHERE asset_id=$1`, [`letters-${i}`])
  }
})
