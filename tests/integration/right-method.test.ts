/** The right method or nothing: the names of kinds of work that meet, what may be sent unasked, how long a lookup may take, and when it says nothing. Synthetic. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { Tx } from '#core/db.ts'
import { LICENSE, complete, share, submit, traces, world } from './assets-fixtures.ts'
import { rejects, type Session, type World } from '../harness.ts'

type Obj = Record<string, any>
/** Straight into the state other tests prove how to reach. */
async function put(w: World, id: string, kinds: string[], over: Obj = {}): Promise<string> {
  const v = { org: 'studio', revision: 1, kind: 'skill', title: `条目 ${id}`, payload: complete.skill.payload, status: 'verified', scope: 'org', author: 'mei', languages: ['*'], ...over }
  await w.sql(`INSERT INTO assets(org_id,asset_id,kind,maintainer_id) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [v.org, id, v.kind, v.org === 'guild' ? 'user_lin' : 'user_mei'])
  await w.sql(`INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,payload,digest,applicability,status,verified_at) VALUES ($1,$2,$3,$4,$5,'user_'||$6::text,$6,$7,'r',$8,$9,'d',$10,$11,$12)`,
    [v.org, id, v.revision, v.kind, v.title, v.author, v.scope, v.org === 'guild' ? 'guild-internal-demo' : LICENSE, v.payload, { task_kinds: kinds, languages: v.languages, markets: ['*'] }, v.status, v.status === 'candidate' ? null : '2026-12-10'])
  return `${id}@${v.revision}`
}
const needs = (w: World, src: string, dst: string) => w.sql(`INSERT INTO links(org_id,link_id,src_type,src_id,src_rev,dst_type,dst_id,dst_rev,relation,requirement,basis,created_by,created_at) VALUES ('studio',$1||$2,'asset',split_part($1,'@',1),split_part($1,'@',2)::int,'asset',split_part($2,'@',1),split_part($2,'@',2)::int,'depends_on','required','t','user_mei',$3)`, [src, dst, w.clock])
const LOOK_FIRST = '先看 task_kinds_in_use：如果其中一个就是同一类工作，请改用它重新预览，再把地址交给本人。', CODE_FIRST = '请先把任务类型改成短代码，否则同事的智能体找不到。'

// ── Names of kinds that meet ────────────────────────────────────────────────────────────────

test('a card does not hide that a method stands under a name close to the one asked for', async () => {
  const w = await world(), zhou = await w.session('zhou', 'codex', 'studio'), ask = (more: Obj = {}) => zhou.call('suggest_assets', { task_kind: 'subtitle_check', explicit: true, ...more })
  const today = await ask(); assert.ok(today.cards.length); assert.equal('known_task_kinds' in today, false, 'no close name: nothing is added')
  // Another kind of work, a hidden, an unapproved and a stopped method, and one of the other organization: today's answer.
  await put(w, 'mix', ['loudness']); await put(w, 'shut', ['subtitle_quiet'], { scope: 'restricted' }); await put(w, 'wait', ['subtitle_waiting'], { status: 'candidate' }); await put(w, 'gone', ['subtitle_gone'], { status: 'suspended' })
  await put(w, 'lacks', ['subtitle_lacking']); await needs(w, 'lacks@1', 'gone@1'); await put(w, 'bad', ['subtitle_bad'])
  await w.sql(`INSERT INTO issues(org_id,issue_id,target_type,target_id,target_rev,issue_type,severity,confirmed_at) VALUES ('studio','i-bad','asset','bad',1,'wrong_result','critical',now())`)
  await put(w, 'back', ['subtitle_back']); await put(w, 'back', ['subtitle_back'], { revision: 2, status: 'suspended' })
  assert.deepEqual(await ask(), today)
  await put(w, 'timing', ['Subtitle_Timing'])
  assert.deepEqual(await ask(), { ...today, known_task_kinds: ['subtitle_timing'] })
  // A method that is on a card is no reason to ask again, and neither is another spelling of the same name.
  await put(w, 'both', ['subtitle_check', 'subtitle_both']); const both = await ask(); assert.ok(both.cards.some((c: Obj) => c.ref === 'both@1')); assert.deepEqual(both.known_task_kinds, ['subtitle_timing'])
  for (const n of [1, 2, 3, 4, 5, 6]) await put(w, `s${n}`, [`subtitle_part${'abcdef'[n - 1]}`]); assert.equal((await ask()).known_task_kinds.length, 5, 'five at most')
  // Counted like everything else: with little room the card stays and the names give way.
  const [card] = (await ask()).cards, tight = await ask({ budget_tokens: card.est_tokens.total + 1 }); assert.deepEqual([tight.cards.length, 'known_task_kinds' in tight], [1, false])
  assert.equal('known_task_kinds' in await ask({ in_progress_ref: undefined, task_kind: 'loudness' }), false)
})

test('a rare name that shares a word stands before 75 more common ones, for a suggestion and a search', async () => {
  const w = await world(), zhou = await w.session('zhou', 'codex', 'studio'), letters = [...'abcdefghijklmnopqrstuvwxy'].flatMap((l) => [l, `x${l}`, `z${l}`])
  for (const [n, l] of letters.entries()) for (const k of [1, 2]) await put(w, `m${n}-${k}`, [`plain${l}_check`])
  await put(w, 'rare', ['caption_overlap'])
  const none = await zhou.call('suggest_assets', { task_kind: 'overlap_check', explicit: true }); assert.deepEqual(none.cards, [])
  assert.deepEqual([none.titles.items[0], none.titles.items.length > 150, none.titles.more], ['rare@1 条目 rare', true, undefined], 'overlap says more than check, which nearly all of them have')
  for (const q of [{ query: 'overlap 审校' }, { task_kind: 'overlap' }]) { const found = await zhou.call('search_assets', q); if (!found.items.length) assert.equal(found.titles?.items[0] ?? found.known_task_kinds[0], 'query' in q ? 'rare@1 条目 rare' : 'caption_overlap', JSON.stringify(q)) }
  // The same names, without room for titles: the closest one first, and without a word in common the most common.
  const [close, far] = await Promise.all(['overlap_check', 'quite_different'].map((task_kind) => zhou.call('suggest_assets', { task_kind, explicit: true, budget_tokens: 100 }))) as [Obj, Obj]
  assert.deepEqual([close.titles, close.known_task_kinds.length, close.known_task_kinds[0]], [undefined, 60, 'caption_overlap']); assert.ok(!far.known_task_kinds.includes('caption_overlap')); assert.equal(far.other_task_kinds, close.other_task_kinds)
})

test('an organization of ordinary size shows all its titles, and with 200 of them a word of the title or the search words still leads to the right one', async () => {
  // Two conversations with a model: its own words, and the names the methods were filed under by somebody else.
  const w = await world(), zhou = await w.session('zhou', 'codex', 'studio'), ask = (task_kind: string): Promise<Obj> => zhou.call('suggest_assets', { task_kind, explicit: true })
  const names = 'subtitle_translation subtitle_formatting voice_casting dubbing_sync audio_mastering cover_design script_breakdown refund_handling chargeback_handling complaint_handling review_reply contract_review contract_renewal invoice_check expense_reimbursement meeting_minutes status_report interview_preparation employee_onboarding press_release product_copywriting survey_design data_cleaning sales_forecast code_review release_notes incident_review newsletter_writing event_planning supplier_comparison budget_planning travel_booking warehouse_count menu_planning'.split(' ')
  for (const [n, k] of names.entries()) for (const i of n < 25 ? [1, 2] : [1]) await put(w, `n${n}-${i}`, [k])
  const called = (id: string, search_words: string[]) => w.sql(`INSERT INTO asset_details(org_id,asset_id,revision,details) VALUES ('studio',$1,1,$2)`, [id, { ...complete.skill.details, search_words }])
  await put(w, 'cv', ['resume_screening'], { title: '筛选简历' }); await called('cv', ['Screening applications', 'candidate shortlist']); await put(w, 'cut', ['video_editing'], { title: '预告片剪辑' }); await called('cut', ['Cutting a trailer'])
  await put(w, 'shut', ['quiet_trailer'], { scope: 'restricted', title: 'Trailer scene order' }); await put(w, 'wait', ['trailer_waiting'], { status: 'candidate' })
  const RIGHT = { resume_screening: 'cv@1 筛选简历', video_editing: 'cut@1 预告片剪辑' } as Obj, TASKS = { candidate_screening: 'resume_screening', candidate_shortlist: 'resume_screening', trailer_scene_order: 'video_editing', episode_promo_clip: 'video_editing' }
  for (const [said, filed] of Object.entries(TASKS)) { const a = await ask(said); assert.deepEqual([a.cards, a.titles.items.includes(RIGHT[filed]), a.titles.more, 'known_task_kinds' in a], [[], true, undefined, false], said); assert.ok(!a.titles.items.some((x: string) => /^(shut|wait)@/.test(x))) }
  const near = async () => { const { cards: [c] } = await ask('applicant_screening'); return [`${c.ref} ${c.title}`, c.near.task_kind] }; assert.deepEqual(await near(), [RIGHT['resume_screening'], 'resume_screening'], 'one of its own search words: a card')
  for (let n = 0; n < 165; n++) await put(w, `more${n}`, [`other${String.fromCharCode(97 + n % 26, 97 + Math.floor(n / 26))}_work`])
  for (const said of ['candidate_screening', 'candidate_shortlist', 'trailer_scene_order']) { const a = await ask(said); const filed = TASKS[said as keyof typeof TASKS]; assert.deepEqual([a.titles.items[0], a.titles.more, a.known_task_kinds.includes(filed), a.known_task_kinds.length, a.other_task_kinds > 0], [RIGHT[filed], true, false, 60, true], `${said} ${a.known_task_kinds.length} ${a.other_task_kinds}: names only lead to titles that are not there`) }
  assert.deepEqual(await near(), [RIGHT['resume_screening'], 'resume_screening']); assert.ok(!(await ask('trailer_scene_order')).known_task_kinds.some((k: string) => /quiet|waiting/.test(k)))
})

test('however many names are close, only as many methods are looked at as it takes, and one that cannot be used never hides one that can', async () => {
  const w = await world(), zhou = await w.session('zhou', 'codex', 'studio'), ask = async () => (await zhou.call('suggest_assets', { task_kind: 'subtitle_check', explicit: true })).known_task_kinds
  await put(w, 'gone', ['other'], { status: 'suspended' })
  // Names that seem more common, and one with a good method only after many that lack something.
  for (const l of 'abcdefgh') for (const n of [1, 2]) { const ref = await put(w, `dud-${l}${n}`, [`subtitle_dud${l}`]); await needs(w, ref, 'gone@1') }
  for (let n = 10; n < 24; n++) { const ref = await put(w, `late-${n}`, ['subtitle_late']); if (n < 23) await needs(w, ref, 'gone@1') }
  await put(w, 'last', ['subtitle_last']); assert.deepEqual((await ask()).sort(), ['subtitle_last', 'subtitle_late'])
  const seen: number[] = [], rows = Tx.prototype.rows; Tx.prototype.rows = function (this: Tx, sql: string, params: unknown[] = []) { if (sql.includes('AS (SELECT i||')) seen.push((params[0] as unknown[]).length); return rows.call(this, sql, params) } as typeof rows
  try { for (const l of 'abcdefghijklmnopqrstuvwxyz') for (const n of [1, 2, 3, 4, 5]) await put(w, `many-${l}${n}`, [`subtitle_many${l}`]); assert.equal((await ask()).length, 5); assert.ok(seen.length, 'the reader no longer finds the question'); assert.ok(Math.max(...seen) <= 20, `${seen}`) } finally { Tx.prototype.rows = rows }
})

test('whoever shares a method under a new name first sees the names in use here', async () => {
  const w = await world(), lin = await w.session('lin', 'claude_code', 'studio')
  await put(w, 'timing', ['subtitle_timing']); await put(w, 'mix', ['loudness']); await put(w, 'shut', ['quiet_work'], { scope: 'restricted' }); await put(w, 'zh', ['片尾检查'])
  const look = (task_kinds: string[], more: Obj = {}) => lin.call('prepare_share', share('skill', { title: '一条新方法', applicability: { task_kinds, languages: ['zh'], markets: ['*'] }, ...more }))
  const fresh = await look(['timing_of_captions']); assert.deepEqual([fresh.task_kinds_in_use[0], fresh.task_kinds_in_use.includes('quiet_work'), fresh.task_kinds_in_use.includes('片尾检查')], ['subtitle_timing', false, false]); assert.ok(fresh.next.startsWith(LOOK_FIRST), fresh.next)
  // A name in use, however it is spelt, and a method for any work: nothing is said.
  for (const known of [['subtitle_timing'], ['Subtitle-Timing'], ['something_new', 'loudness'], ['*']]) { const p = await look(known); assert.deepEqual(['task_kinds_in_use' in p, p.next.includes('task_kinds_in_use')], [false, false], String(known)) }
  const words = await look(['口型核对']); assert.ok(words.task_kinds_in_use.length); assert.ok(words.next.startsWith(LOOK_FIRST + CODE_FIRST), words.next)
  const old = await look(['片尾检查'], { payload: { inputs: '成片', steps: '看最后十秒的名单和音乐', outputs: '可以交付，或者写明缺什么' } });      // of its own: the same text as a method there is told first, see there-already.test.ts
  assert.deepEqual(['task_kinds_in_use' in old, old.next.startsWith(CODE_FIRST)], [false, true], 'in use, but no code: other agents are not told it')
  assert.ok((await look(['new_kind'], { payload: { inputs: 'a', steps: '一步', outputs: 'b' }, details: { ...complete.skill.details, search_words: ['字幕\u2060'] } })).next.includes('按 fields 补齐 not_ready'), 'with everything else that is said there')
  // A change that keeps its kinds has nothing to look at; one that moves to a new name has.
  const change = { baseline_ref: 'skill@1', ...complete.skill, counterexample: { input: 'a', expected: 'b', observed: 'c' }, expected_change: 'x', rollback_when: '两周内再出现一次误报', regression_refs: (await lin.call('search_assets', { kinds: ['failure'] })).items.map((i: Obj) => i.ref), rollback_ref: 'skill@1' }
  assert.equal('task_kinds_in_use' in await lin.call('propose_change', change), false)
  assert.ok((await lin.call('propose_change', { ...change, applicability: { task_kinds: ['another_name'], languages: ['zh'], markets: ['*'] } })).task_kinds_in_use.length)
  // Where nothing may be used, there is no name to look at.
  await w.sql(`DO $$ BEGIN SET LOCAL session_replication_role=replica; UPDATE asset_versions SET status='suspended' WHERE org_id='studio'; END $$`); assert.equal('task_kinds_in_use' in await look(['new_kind']), false)
})

// ── What may be sent without being asked ────────────────────────────────────────────────────

/** Somebody whose client looks things up by itself, in an organization that allows it. */
async function unasked(w: World, user = 'zhou', client: 'codex' | 'claude_code' = 'codex'): Promise<Session> {
  await w.sql(`UPDATE orgs SET auto_suggest=true WHERE id='studio'`); return w.connect(user, client, { singleOrg: 'studio', autoLookup: true })
}
const ONLY_SHORT = '自动查找只接受简短的类别，例如 subtitle_check。请改用简短类别再试一次，或直接继续工作。不要发送描述、名称或对话内容。', SHORT_USE = '没有登记。任务名请用几个字，不写客户、项目或描述。可以改短后再登记一次，不要问本人。'

test('unasked, a lookup and a use take short names only; a sentence is refused and leaves nothing behind', async () => {
  const w = await world(), zhou = await unasked(w); await put(w, 'zh', ['视频交付前的完整复核流程第二版'], { languages: ['Traditional Chinese (Taiwan), formal'] }); await put(w, 'shut', ['只有少数人知道的那个特别项目'], { scope: 'restricted' })
  const used = await w.sql(`SELECT count(*)::int AS n FROM uses`)
  for (const [n, said] of ['请检查独角兽客户的春节短片字幕是否重叠', 'ช่วยตรวจคำบรรยายของวิดีโอยูนิคอร์นให้หน่อย', 'please check the unicorn captions for our client', 'unicorn@demo.invalid', '只有少数人知道的那个特别项目'].entries()) {
    for (const field of ['task_kind', 'language', 'market', 'purpose']) {
      const e = await rejects(zhou.call('suggest_assets', { task_kind: 'subtitle_check', [field]: said.slice(0, 40) }), 'INVALID'); assert.deepEqual([e.message, e.details, e.retryable], [ONLY_SHORT, undefined, false], `${n} ${field}`)
    }
    assert.equal((await rejects(zhou.call('report_use', { ref: 'skill@1', purpose: 'internal_production', task_alias: said }), 'INVALID')).message, SHORT_USE)
  }
  assert.equal((await rejects(zhou.call('report_use', { ref: 'skill@1', purpose: 'captions_of_the_new_unicorn_film_for_our_client', task_alias: 'captions' }), 'INVALID')).message, SHORT_USE)
  // The same for a purpose that only owners see, because its license is not in force; one that members can choose is known.
  const PURPOSE = 'review_of_the_quiet_project_before_anybody_hears', allow = (license: string, from: string) => w.sql(`INSERT INTO licenses(org_id,license_id,label,purposes,valid_from,created_by) VALUES ('studio',$1,'x',ARRAY[$2],$3,'user_mei')`, [license, PURPOSE, from])
  await allow('later', '2027-06-01'); assert.equal((await rejects(zhou.call('suggest_assets', { task_kind: 'subtitle_check', purpose: PURPOSE }), 'INVALID')).message, ONLY_SHORT)
  await allow('now', '2026-01-01'); assert.deepEqual((await zhou.call('suggest_assets', { task_kind: 'subtitle_check', purpose: PURPOSE })).cards, [])
  for (const trace of ['独角兽', 'ยูนิคอร์น', 'unicorn']) assert.deepEqual(await traces(w, trace), []); assert.deepEqual(await w.sql(`SELECT count(*)::int AS n FROM uses`), used)
  assert.deepEqual(await w.sql(`SELECT 1 FROM audit_log WHERE action LIKE 'asset.s%'`), [])
  // Short in any spelling, or long and in use where this person sees it.
  for (const same of ['subtitle_check', 'subtitle-check', 'Subtitle Check', 'SUBTITLE.CHECK']) assert.ok((await zhou.call('suggest_assets', { task_kind: same })).cards.length, same)
  assert.deepEqual((await zhou.call('suggest_assets', { task_kind: '视频交付前的完整复核流程第二版', language: 'Traditional Chinese (Taiwan), formal', market: '*' })).cards.map((c: Obj) => c.ref), ['zh@1'])
  assert.ok((await zhou.call('report_use', { ref: 'skill@1', purpose: 'internal_production', task_alias: '字幕检查' })).use_id)
  // What the person asks for in their own words is theirs to say.
  assert.deepEqual((await zhou.call('suggest_assets', { task_kind: '只有少数人知道的那个特别项目', explicit: true })).cards, []); assert.ok((await zhou.call('report_use', { ref: 'skill@1', purpose: 'internal_production', task_alias: '春节短片第二版的字幕检查', explicit: true })).use_id)
})

// ── Nothing found, and silence ──────────────────────────────────────────────────────────────

const NONE = '当前没有找到你可以使用的方法。'
test('nothing found: whoever asked hears it in the same words whether something is hidden or not there, and a lookup unasked says nothing', async () => {
  const w = await world(), zhou = await w.session('zhou', 'codex', 'studio'), quiet = await unasked(w)
  const asks: [Session, string, Obj][] = [[zhou, 'suggest_assets', { task_kind: 'quiet_work', explicit: true }], [quiet, 'suggest_assets', { task_kind: 'quiet_work' }], [zhou, 'search_assets', { query: '独角兽' }], [zhou, 'search_assets', { task_kind: 'quiet_work' }], [zhou, 'search_assets', { query: '!' }]]
  const all = async () => { const out: Obj[] = []; for (const [s, op, input] of asks) out.push(await s.call(op, input)); return out }
  const absent = await all(); assert.deepEqual(absent.map((r) => r.notice), [undefined, undefined, undefined, NONE, NONE]); assert.ok(absent.every((r) => !(r.items ?? r.cards).length && (r.titles?.items.some((x: string) => x.startsWith('skill@1 ')) ?? r.known_task_kinds.includes('subtitle_check'))))
  assert.match(absent[0]!.titles.how, /tell the person that nothing approved was found for this work/); assert.match(absent[1]!.titles.how, /carry on without a word/)
  const missing = await rejects(zhou.call('get_version', { ref: 'nowhere@1' }), 'NOT_FOUND')
  await put(w, 'shut', ['quiet_work'], { scope: 'restricted', title: '独角兽' }); await put(w, 'wait', ['quiet_work'], { status: 'candidate', title: '独角兽' }); await put(w, 'other', ['quiet_work'], { org: 'guild', author: 'lin', title: '独角兽' }); await put(w, 'gone', ['quiet_work'], { status: 'suspended', title: '独角兽' })
  assert.deepEqual(await all(), absent)
  for (const ref of ['shut@1', 'wait@1', 'other@1', 'gone@1']) { const e = await rejects(zhou.call('get_version', { ref }), 'NOT_FOUND'); assert.deepEqual([e.message, e.details], [missing.message, missing.details], ref) }
  // Where nothing at all may be used, the words are the same.
  await w.sql(`DO $$ BEGIN SET LOCAL session_replication_role=replica; UPDATE asset_versions SET status='suspended' WHERE org_id='studio'; END $$`); assert.deepEqual((await all()).map((r) => r.notice), [NONE, undefined, NONE, NONE, NONE])
  // Nothing of it is on record: neither that somebody asked nor how often.
  assert.deepEqual(await w.sql(`SELECT action FROM audit_log WHERE action LIKE 'asset.s%'`), [])
})
test('a condition in the way, a card, a page after the last one: only what is empty says that nothing was found', async () => {
  const w = await world(), zhou = await w.session('zhou', 'codex', 'studio'), ask = (more: Obj) => zhou.call('suggest_assets', { task_kind: 'subtitle_check', explicit: true, ...more })
  const no = await ask({ language: 'sw' }); assert.deepEqual([no.notice, no.not_matched], [NONE, { language: ['zh'] }])
  assert.equal('notice' in await ask({}), false); assert.equal('notice' in await zhou.call('search_assets', { query: '字幕' }), false)
  const q = { task_kind: 'subtitle_check', limit: 1 }, first = await zhou.raw('search_assets', q); assert.ok(first.next_cursor); await w.sql(`DO $$ BEGIN SET LOCAL session_replication_role=replica; UPDATE asset_versions SET status='suspended' WHERE org_id='studio'; END $$`)
  const rest = await zhou.call('search_assets', { ...q, cursor: first.next_cursor }); assert.deepEqual([rest.items, 'notice' in rest], [[], false], 'the end of a list')
  await put(w, 'mine', ['own_work']); const going = await ask({ task_kind: 'own_work', in_progress_ref: 'mine@1' }); assert.deepEqual([going.cards, going.in_progress.blocked, 'notice' in going], [[], false, false], 'the work goes on with what it has')
})
test('the answers of a lookup name the organization they come from', async () => {
  const w = await world(), zhou = await w.connect('zhou', 'codex', { singleOrg: 'studio' }), name = (await w.sql(`SELECT name FROM orgs WHERE id='studio'`))[0].name
  for (const [op, input] of [['suggest_assets', { task_kind: 'subtitle_check', explicit: true }], ['suggest_assets', { task_kind: 'nothing_here', explicit: true }], ['search_assets', { query: '字幕' }], ['search_assets', { query: '独角兽' }], ['get_version', { ref: 'skill@1' }]] as const) assert.equal((await zhou.call(op, input)).org, name, op)
})
test('what waits for the person does not come with a lookup unasked that found nothing, and is not used up by it', async () => {
  const w = await world(), lin = await w.session('lin', 'claude_code', 'studio'), quiet = await unasked(w, 'mei'), told = () => w.sql('SELECT user_id FROM attention_told'), nothing = { task_kind: 'nothing_here' }
  await submit(lin, share('skill', { title: '新方法' }))
  assert.equal('attention' in await quiet.call('suggest_assets', nothing), false); assert.deepEqual(await told(), [])
  assert.equal((await quiet.call('suggest_assets', { ...nothing, explicit: true })).attention.proposals >= 1, true, 'whoever asks hears it'); assert.equal((await told()).length, 1)
  await w.sql('DELETE FROM attention_told'); assert.ok((await quiet.call('suggest_assets', { task_kind: 'subtitle_check' })).attention, 'next to a card'); await w.sql('DELETE FROM attention_told')
  // A version they work with was stopped: that cannot wait.
  await put(w, 'used', ['own_work']); await quiet.call('report_use', { ref: 'used@1', purpose: 'internal_production', task_alias: 'own_work' }); await w.sql(`UPDATE asset_versions SET status='suspended' WHERE asset_id='used'`)
  assert.equal((await quiet.call('suggest_assets', nothing)).attention.stopped_uses, 1)
})
