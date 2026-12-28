import test from 'node:test'
import assert from 'node:assert/strict'
import { rejects, type World } from '../harness.ts'
import { estimateTokens } from '#domain/assets/find.ts'
import { drainOutbox } from '#domain/worker.ts'
import { accept, applicability, approve, complete, markVerified, share, submit, traces, world, judgeAll } from './assets-fixtures.ts'

interface Seeded { id: string; revision?: number; title: string; org?: string; owner?: string; scope?: string; license?: string; payload?: object; a?: object; at?: string; kind?: string }
/** Verified versions written directly, standing in for ones that were reviewed earlier. */
async function put(w: World, x: Seeded) {
  const org = x.org ?? 'studio', owner = x.owner ?? 'mei', kind = x.kind ?? 'skill'
  await w.sql('INSERT INTO assets VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING', [org, x.id, kind, `user_${owner}`])
  await w.sql(`INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,payload,digest,applicability,status,verified_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'r',$9,$10,$11,$12,'verified',$13)`,
    [org, x.id, x.revision ?? 1, kind, x.title, `user_${owner}`, owner, x.scope ?? 'org', x.license ?? `${org}-internal-demo`, x.payload ?? complete.skill.payload, `d-${x.id}-${x.revision ?? 1}`, x.a ?? applicability, x.at ?? '2026-12-20T00:00:00Z'])
}
const refs = (r: any) => r.items.map((i: any) => i.ref)

test('same names in two orgs: search, reading, downloads and page positions stay inside org, session and rights (S05, service part)', async () => {
  const w = await world(), a = await w.session('lin', 'claude_code', 'studio'), b = await w.session('lin', 'claude_code', 'guild', a), zhou = await w.session('zhou', 'codex', 'studio')
  await put(w, { id: 'shared-key', title: '同名键 工作室版' }); await put(w, { id: 'shared-key', title: '同名键 协会版', org: 'guild', owner: 'lin' })
  for (let i = 0; i < 20; i++) {
    const [x, y] = await Promise.all([a.call('search_assets', { query: '同名键' }), b.call('search_assets', { query: '同名键' })])
    assert.deepEqual([x.items.map((v: any) => v.title), y.items.map((v: any) => v.title)], [['同名键 工作室版'], ['同名键 协会版']])
  }
  assert.equal((await a.call('get_version', { ref: 'shared-key@1' })).title, '同名键 工作室版')
  assert(JSON.parse((await b.call('request_download', { ref: 'shared-key@1' })).content).title.endsWith('协会版'))

  for (let i = 0; i < 5; i++) await put(w, { id: `page-${i}`, title: `翻页条目 ${i}` })
  const q = { query: '翻页条目', limit: 2 }, p1 = await a.raw('search_assets', q)
  assert.equal((p1.data as any).items.length, 2); assert(p1.next_cursor)
  const p2 = await a.raw('search_assets', { ...q, cursor: p1.next_cursor }), p3 = await a.raw('search_assets', { ...q, cursor: p2.next_cursor })
  assert.deepEqual([...refs(p1.data), ...refs(p2.data), ...refs(p3.data)], ['page-0@1', 'page-1@1', 'page-2@1', 'page-3@1', 'page-4@1'])
  assert.equal(p3.next_cursor, undefined)
  const later = await w.session('lin', 'claude_code', 'studio', a), bad = { ...q, cursor: p1.next_cursor }
  for (const s of [b, zhou, later]) await rejects(s.call('search_assets', bad), 'INVALID')                 // other org, person, or session
  await rejects(a.call('search_assets', { ...bad, query: '别的' }), 'INVALID')
  await rejects(a.call('search_assets', { ...bad, cursor: 'xx' }), 'INVALID')
  await (await w.session('mei', 'codex', 'studio')).confirmed('suspend_version', { ref: 'page-3@1', reason: 'other' })
  await rejects(a.call('search_assets', bad), 'INVALID')                                                    // rights changed
})

test('[K04] an optional resource nobody granted shows no title or summary, and the ordinary steps still work', async () => {
  const w = await world(), zhou = await w.session('zhou', 'codex', 'studio'), lin = await w.session('lin', 'claude_code', 'studio'), mei = await w.session('mei', 'codex', 'studio')
  // Lin offers it to nobody but herself, mei approves it and links it to the method and to the capability.
  const r = complete.resource, { ref } = await accept(mei, (await submit(lin, share('resource', { title: '机密音源目录', audience: 'restricted', reader_ids: ['user_lin'], payload: { ...r.payload, resource_ref: '仓库甲', allowed_use: '仅限导演' } }))).submission_id)
  await approve(mei, mei, ref)
  const secret = ref.split('@')[0], words = ['机密音源', secret, '仓库甲', '仅限导演']
  for (const src of ['asset:skill@1', 'capability:subtitle-check@1']) await mei.call('link_assets', { src, dst: `asset:${ref}`, relation: 'uses_resource', requirement: 'optional', basis: '配音时可以参考' })
  await w.sql(`UPDATE asset_versions SET verified_at=now()+interval '1 day' WHERE org_id='studio' AND asset_id='skill' AND revision=1`)     // first in line for a card
  const seen = [await zhou.call('search_assets', { query: '机密音源目录 导演' }), await zhou.call('search_assets', {}), await zhou.call('suggest_assets', { task_kind: 'subtitle_check', explicit: true }),
    await zhou.call('get_version', { ref: 'skill@1' }), await zhou.call('get_capability', { capability_id: 'subtitle-check', revision: 1 }), await zhou.call('discover_candidates', { summary: '机密音源目录给导演', consent: { allow_remote_dedupe: true } })]
  for (const s of seen) for (const word of words) assert(!JSON.stringify(s).includes(word), word)
  assert((await lin.call('search_assets', { query: '机密音源目录' })).items.some((x: any) => x.ref === ref), 'someone allowed to read it does find it')
  assert.deepEqual((await mei.call('get_capability', { capability_id: 'subtitle-check', revision: 1 })).items[0].optional.map((o: any) => o.ref), ['resource@1', ref], 'and the keeper sees where it belongs')
  assert.equal(seen[3].payload.steps, '先校验起止，再比较 max(start) <= min(end)')
  const [cap] = seen[4].items
  assert.deepEqual([cap.available, cap.method.find((m: any) => m.ref === 'skill@1').content.steps, cap.optional.map((o: any) => o.ref)], [true, seen[3].payload.steps, ['resource@1']])
  assert(seen[2].cards.some((c: any) => c.ref === 'skill@1'), 'a missing optional item does not block the method')
  const hidden = await rejects(zhou.call('get_version', { ref }), 'NOT_FOUND'), missing = await rejects(zhou.call('get_version', { ref: 'no-such-thing@1' }), 'NOT_FOUND')
  assert.deepEqual([hidden.message, hidden.details], [missing.message, missing.details])
})

test('[C13] hidden, expired and foreign matches are removed before ranking and cutting, and leave no number or name behind', async () => {
  const w = await world(), zhou = await w.session('zhou', 'codex', 'studio')
  await w.sql(`INSERT INTO licenses(org_id,license_id,label,purposes,can_read,valid_from,valid_until,created_by) VALUES ('studio','old','old','{internal_production}',true,'2026-01-01T00:00:00Z','2026-12-01T00:00:00Z','user_mei')`)
  const words = '接缝毛刺缺口'
  for (const [i, x] of [{ scope: 'restricted' }, { license: 'old' }, { org: 'guild', owner: 'lin' }].entries()) for (let n = 0; n < 4; n++)
    await put(w, { id: `trap-${i}-${n}`, title: `${words} 诱饵`, payload: { ...complete.skill.payload, steps: words.repeat(3) }, at: '2026-12-23T00:00:00Z', ...x })
  await put(w, { id: 'plain-a', title: '接缝毛刺', at: '2026-12-01T00:00:00Z' }); await put(w, { id: 'plain-b', title: '接缝毛刺', at: '2026-12-02T00:00:00Z' })
  const r = await zhou.raw('search_assets', { query: words, limit: 2 })
  // Cutting before filtering would return an empty first page, because twelve traps score higher.
  assert.deepEqual(refs(r.data), ['plain-b@1', 'plain-a@1'])
  assert.equal(r.next_cursor, undefined); assert.deepEqual(Object.keys(r.data as object), ['org', 'items'])
  const s = await zhou.call('suggest_assets', { task_kind: 'subtitle_check', explicit: true }), d = await zhou.call('discover_candidates', { summary: words, consent: { allow_remote_dedupe: true } })
  for (const out of [r, s, d]) assert(!/诱饵|trap-/.test(JSON.stringify(out)))
  // The answers are the same as in a world where the traps never existed.
  await w.sql(`DELETE FROM nodes WHERE node_id LIKE 'trap-%'`); await w.sql(`DELETE FROM asset_versions WHERE asset_id LIKE 'trap-%'`)
  assert.deepEqual((await zhou.raw('search_assets', { query: words, limit: 2 })).data, r.data)
  assert.deepEqual(await zhou.call('suggest_assets', { task_kind: 'subtitle_check', explicit: true }), s)
})

test('[C14] four usable versions over budget: at most three whole cards, fewer when the budget is smaller, and reading and using are recorded apart', async () => {
  const w = await world(), zhou = await w.session('zhou', 'codex', 'studio'), a = { ...applicability, task_kinds: ['dub_check'] }
  for (let i = 0; i < 4; i++) await put(w, { id: `dub-${i}`, title: `配音检查 ${i}`, a, at: `2026-12-${20 - i}T00:00:00Z` })
  const ask = (more = {}) => zhou.call('suggest_assets', { task_kind: 'dub_check', language: 'zh', explicit: true, ...more })
  const full = await ask()
  assert.deepEqual(full.cards.map((c: any) => c.ref), ['dub-0@1', 'dub-1@1', 'dub-2@1'])
  for (const c of full.cards) assert(c.why.length && c.limits.length && c.est_tokens.total > c.est_tokens.body && c.payload === undefined)
  const one = full.cards[0].est_tokens.total, cost = (r: any) => r.cards.reduce((n: number, c: any) => n + c.est_tokens.total, 0)
  for (const [budget, cards] of [[1200, 3], [one * 2 + 5, 2], [one + 5, 1], [one - 5, 0]] as const) {
    const r = await ask({ budget_tokens: budget })
    assert.equal(r.cards.length, cards, String(budget)); assert(cost(r) <= budget); assert.equal(r.reduced_by_budget, cards < 3)
    for (const c of r.cards) assert.deepEqual(c.limits, full.cards[0].limits, 'limits are never trimmed')
  }
  // What the estimate promises really covers the card and the body the reader gets.
  const v = await zhou.call('get_version', { ref: 'dub-0@1' })
  assert(estimateTokens(JSON.stringify(full.cards[0]) + JSON.stringify({ payload: v.payload, details: v.details })) <= full.cards[0].est_tokens.total)
  await put(w, { id: 'dub-huge', title: '配音检查 长文', a, payload: { ...complete.skill.payload, steps: '很长的步骤'.repeat(400) }, at: '2026-12-22T00:00:00Z' })
  const skipped = await ask()
  assert.deepEqual([skipped.cards.map((c: any) => c.ref), skipped.reduced_by_budget], [['dub-0@1', 'dub-1@1', 'dub-2@1'], true])
  await rejects(ask({ budget_tokens: 5000 }), 'INVALID')

  const log = async (action: string) => (await w.sql(`SELECT count(*)::int AS n FROM audit_log WHERE action=$1 AND object_ref='dub-0@1'`, [action]))[0].n
  const uses = async () => (await w.sql(`SELECT count(*)::int AS n FROM uses`))[0].n
  assert.deepEqual([await log('asset.suggested') > 0, await log('asset.read'), await uses()], [true, 1, 0])
  await zhou.call('report_use', { explicit: true, ref: 'asset:dub-0@1', purpose: 'internal_production', task_alias: 'episode' })
  assert.deepEqual([await log('asset.read'), await uses()], [1, 1])
})

test('suggestions need the person\'s agreement and the org switch, or an explicit request, and follow defaults, environment and conditions', async () => {
  const w = await world(), plain = await w.session('zhou', 'codex', 'studio'), zhou = await w.session('zhou', 'codex', 'studio', await w.connect('zhou', 'codex', { autoLookup: true }))
  const ask = async (more = {}) => (await zhou.call('suggest_assets', { task_kind: 'subtitle_check', explicit: true, ...more })).cards.map((c: any) => c.ref)
  await rejects(zhou.call('suggest_assets', { task_kind: 'subtitle_check' }), 'PRECONDITION')
  await w.sql(`UPDATE orgs SET auto_suggest=true WHERE id='studio'`)
  assert((await zhou.call('suggest_assets', { task_kind: 'subtitle_check' })).cards.length > 0)
  await rejects(plain.call('suggest_assets', { task_kind: 'subtitle_check' }), 'PRECONDITION')
  assert.deepEqual([await ask({ market: 'other' }), await ask({ language: 'en' }), await ask({ task_kind: 'unknown' }), await ask({ purpose: 'resale' })], [[], [], [], []])
  await rejects(ask({ env_id: 'missing' }), 'NOT_FOUND')

  // Two verified versions: without a default the newest counts, with one the pointer decides.
  await w.sql(`INSERT INTO environments(org_id,env_id,provider,model,client,confidence,fingerprint,reported_by) VALUES ('studio','env-1','p','m','c','reported','f1','user_mei'),('studio','env-2','p','m2','c','reported','f2','user_mei')`)
  await w.sql(`INSERT INTO capabilities VALUES ('studio','cap','user_mei')`)
  for (const revision of [1, 2]) {
    await put(w, { id: 'method', revision, title: '方法', a: { ...applicability, task_kinds: ['pin_check'] } })
    await w.sql(`INSERT INTO capability_versions(org_id,capability_id,revision,title,scope,author_id,status) VALUES ('studio','cap',$1,'c','s','user_mei','verified')`, [revision])
    await w.sql(`INSERT INTO links(org_id,link_id,src_type,src_id,src_rev,dst_type,dst_id,dst_rev,relation,requirement,basis,created_by) VALUES ('studio',$2,'capability','cap',$1,'asset','method',$1,'depends_on','required','t','user_mei')`, [revision, `l${revision}`])
  }
  const pin = (status: string) => w.sql(`INSERT INTO defaults(org_id,capability_id,task_scope,env_id,capability_revision,status,updated_by) VALUES ('studio','cap','pin_check','env-1',1,$1,'user_mei') ON CONFLICT (org_id,capability_id,task_scope,env_id) DO UPDATE SET status=$1`, [status])
  const adapt = (state: string) => w.sql(`INSERT INTO adaptation_state(org_id,capability_id,capability_revision,task_scope,env_id,state) VALUES ('studio','cap',2,'pin_check','env-2',$1) ON CONFLICT (org_id,capability_id,capability_revision,task_scope,env_id) DO UPDATE SET state=$1`, [state])
  const pinned = (env_id?: string) => ask({ task_kind: 'pin_check', ...(env_id ? { env_id } : {}) })
  assert.deepEqual([await pinned(), await pinned('env-1')], [['method@2'], ['method@2']])
  await pin('active')
  assert.deepEqual([await pinned('env-1'), await pinned('env-2')], [['method@1'], ['method@2']])
  await pin('suspended')
  assert.deepEqual(await pinned('env-1'), [], 'a suspended default is not replaced by another version')
  await adapt('verified')
  const card = (await zhou.call('suggest_assets', { task_kind: 'pin_check', explicit: true, env_id: 'env-2' })).cards[0]
  assert(card.why.includes('已在当前环境验证') && !card.limits.includes('尚未在当前环境验证'))
  await adapt('quarantined')
  assert(!(await pinned('env-2')).includes('method@2'))
})

test('[C15] an ordinary new version only shows a difference while the task keeps its version; revoking the license blocks it at once', async () => {
  const w = await world(), zhou = await w.session('zhou', 'codex', 'studio'), mei = await w.session('mei', 'codex', 'studio'); await judgeAll(w)
  await mei.confirmed('manage_license', { action: 'create', license_id: 'project-x', label: 'project x', purposes: ['internal_production'], can_read: true })
  const lin = await w.session('lin', 'claude_code', 'studio'), a = { ...applicability, task_kinds: ['colour_check'] }
  const first = await accept(mei, (await submit(lin, share('skill', { title: '方法', license_id: 'project-x', export_allowed: false, applicability: a }))).submission_id), method = first.ref.split('@')[0], v1 = `${method}@1`, v2 = `${method}@2`
  await approve(mei, mei, v1)
  const poll = () => zhou.call('suggest_assets', { task_kind: 'colour_check', explicit: true, in_progress_ref: v1 })
  assert.deepEqual((await poll()).in_progress, { ref: v1, blocked: false, newer_version: null })
  // Published the ordinary way: proposed, accepted, reviewed and approved. Until then the task hears nothing of it.
  const second = await accept(mei, (await submit(lin, share('skill', { asset_id: method, base_revision: 1, title: '方法', export_allowed: false, applicability: a, payload: { ...complete.skill.payload, steps: '改进后的步骤' } }))).submission_id)
  assert.equal(second.ref, v2); assert.equal((await poll()).in_progress.newer_version, null)
  await approve(mei, mei, v2)
  const during = await poll()
  assert.deepEqual([during.in_progress.blocked, during.in_progress.newer_version], [false, { ref: v2, changed_fields: ['payload.steps'] }])
  assert.match(during.in_progress.notice, /保持原版本/)
  assert(!during.cards.some((c: any) => c.ref.startsWith(`${method}@`)), 'the update is a notice, not a replacement')
  const v = await zhou.call('get_version', { ref: v1 })
  assert.deepEqual([v.payload.steps, v.newer_version.ref, v.usable], [complete.skill.payload.steps, v2, true])
  assert.ok((await zhou.call('report_use', { explicit: true, ref: `asset:${v1}`, purpose: 'internal_production', task_alias: 't' })).use_id, 'the task goes on with the version it began with')

  await mei.call('manage_license', { action: 'revoke', license_id: 'project-x' })
  const after = await poll()
  assert.deepEqual([after.in_progress.blocked, after.in_progress.newer_version], [true, undefined])
  assert.match(after.in_progress.notice, /重新选择/)
  assert.match((await rejects(zhou.call('get_version', { ref: v1 }), 'NOT_FOUND')).message, /重新.*选择/)
  await rejects(zhou.call('request_download', { ref: v1 }), 'NOT_FOUND')
  await rejects(zhou.call('report_use', { explicit: true, ref: `asset:${v1}`, purpose: 'internal_production', task_alias: 't' }), 'NOT_FOUND')
  assert((await poll()).cards.some((c: any) => c.ref === v2), 'the new version can now be chosen')
})

test('[D01] contradicting specifications: both sources and dates are shown side by side, and neither is recommended until a maintainer decides', async () => {
  const w = await world(), lin = await w.session('lin', 'claude_code', 'studio'), zhou = await w.session('zhou', 'codex', 'studio'), mei = await w.session('mei', 'codex', 'studio'); await judgeAll(w)
  const spec = (title: string, source: string, from: string, statement: string, more = {}) => share('knowledge', { title, payload: { source, valid_from: from, scope: '竖屏样片交付规格' }, details: { statement, source_digest: 'b'.repeat(64) }, ...more })
  const forSpec = async () => (await zhou.call('suggest_assets', { task_kind: 'spec', explicit: true })).cards.map((c: any) => c.ref)
  const only = { applicability: { ...applicability, task_kinds: ['spec'] } }
  const one = await accept(mei, (await submit(lin, spec('规格甲', '客户邮件甲', '2026-12-01T00:00:00+08:00', '帧率固定为二十五', only))).submission_id)
  await approve(mei, mei, one.ref)
  // A method that rests on the first specification.
  const { ref: method } = await accept(mei, (await submit(lin, share('skill', { title: '导出方法', ...only }))).submission_id)
  await mei.call('link_assets', { src: `asset:${method}`, dst: `asset:${one.ref}`, relation: 'depends_on', requirement: 'required', basis: '按这份规格导出' })
  await approve(mei, mei, method)
  assert.deepEqual((await forSpec()).sort(), [one.ref, method].sort())
  const p = await lin.call('prepare_share', spec('规格乙', '客户邮件乙', '2026-12-15T00:00:00+08:00', '帧率固定为三十', only))
  assert.deepEqual(p.preview.contradicts, [one.ref], 'the submitter is told before confirming')
  await lin.approve(p.intent_id)
  const two = await accept(mei, (await lin.call('commit_share', { intent_id: p.intent_id })).submission_id)
  assert.equal(two.conflicts[0].with, one.ref)
  const blocked = await rejects(approve(mei, mei, two.ref), 'NOT_READY')                                  // a good review does not get it past the contradiction
  assert.deepEqual((blocked.details!['reasons'] as any[]).map((r) => r.code), ['conflict'])

  const sides = [[one.ref, two.ref], [two.ref, one.ref]] as const, facts: Record<string, any> = {}
  for (const [ref, other] of sides) {
    const v = await mei.call('get_version', { ref })
    assert.deepEqual([v.usable, v.reason, v.conflicts.length, v.conflicts[0].other.ref], [false, 'conflict', 1, other])
    facts[other] = v.conflicts[0].other
  }
  assert.deepEqual([facts[one.ref].source, facts[one.ref].valid_from, facts[two.ref].source, facts[two.ref].valid_from], ['客户邮件甲', '2026-12-01T00:00:00+08:00', '客户邮件乙', '2026-12-15T00:00:00+08:00'])
  assert.deepEqual(await forSpec(), [], 'neither the specifications nor the method resting on one of them')
  const seen = await zhou.call('get_version', { ref: one.ref })
  assert.deepEqual([seen.usable, seen.conflicts, seen.reason], [false, undefined, undefined])

  const issue_ids = two.conflicts[0].issue_ids, decide = { issue_ids, keep_ref: two.ref, reason: '客户确认以后一份为准' }
  await rejects(zhou.call('resolve_conflict', decide), 'FORBIDDEN')
  await rejects(mei.call('resolve_conflict', { ...decide, keep_ref: 'skill@1' }), 'INVALID')
  await rejects(mei.call('resolve_conflict', { ...decide, issue_ids: ['issue_none'] }), 'NOT_FOUND')
  assert.deepEqual(await mei.call('resolve_conflict', decide), { kept: two.ref, suspended: [one.ref], usable: false })
  await mei.confirmed('approve_version', { ref: two.ref, reason: '矛盾已处理，复验通过' })
  assert.deepEqual(await forSpec(), [two.ref], 'the method still rests on the suspended specification')
  // Different scope, dates or conditions are not a contradiction.
  for (const input of [spec('规格丙', '丙', '2026-12-15T00:00:00Z', '帧率二十四', { ...only, payload: { source: '丙', valid_from: '2026-12-15T00:00:00Z', scope: '横屏样片' } }), spec('规格丁', '丁', '2026-12-15T00:00:00Z', '帧率二十四', { applicability: { ...only.applicability, markets: ['elsewhere'] } })])
    assert.deepEqual((await accept(mei, (await submit(lin, input)).submission_id)).conflicts, [])
})

test('approving a newer fact marks what rests on the old one for another look, and leaves it usable', async () => {
  const w = await world(), lin = await w.session('lin', 'claude_code', 'studio'), zhou = await w.session('zhou', 'codex', 'studio'), mei = await w.session('mei', 'codex', 'studio')
  await put(w, { id: 'export-method', title: '导出方法', a: { ...applicability, task_kinds: ['export'] } })
  await w.sql(`INSERT INTO links(org_id,link_id,src_type,src_id,src_rev,dst_type,dst_id,dst_rev,relation,requirement,basis,created_by) VALUES ('studio','dep','asset','export-method',1,'asset','knowledge',1,'depends_on','required','t','user_mei')`)
  await put(w, { id: 'cites-it', title: '只引用规格' })
  await w.sql(`INSERT INTO links(org_id,link_id,src_type,src_id,src_rev,dst_type,dst_id,dst_rev,relation,requirement,basis,created_by) VALUES ('studio','cite','asset','cites-it',1,'asset','knowledge',1,'governed_by','evidence','t','user_mei')`)
  const state = async () => { await drainOutbox(w.env); const { cards } = await zhou.call('suggest_assets', { task_kind: 'export', explicit: true }); return [cards.map((c: any) => c.ref), cards[0].limits.filter((l: string) => l.includes('待复核')), (await mei.call('list_affected', {})).recorded.filter((r: any) => r.cause === 'superseded').map((r: any) => [r.ref, r.cause_ref])] }
  const before = await state()
  assert.deepEqual(before, [['export-method@1'], [], []])
  const { ref } = await accept(mei, (await submit(lin, share('knowledge', { asset_id: 'knowledge', base_revision: 1, title: '规格第二版' }))).submission_id)
  assert.deepEqual([ref, await state()], ['knowledge@2', before], 'a candidate nobody approved marks nothing')
  // Under the service's own role, as every operation that approves a version runs.
  await w.env.db.tx({ user: 'user_mei', org: 'studio' }, (tx) => tx.run(`UPDATE asset_versions SET status='verified', verified_at=now() WHERE org_id='studio' AND asset_id='knowledge' AND revision=2`))
  const [cards, notes, marked] = await state()
  assert.deepEqual([cards, notes], [['export-method@1'], ['依据 knowledge@1 已有新版本 knowledge@2，待复核']])
  assert(marked.some((m: string[]) => m[0] === 'asset:export-method@1' && m[1] === 'asset:knowledge@1'))
  assert(marked.some((m: string[]) => m[0]!.startsWith('capability:')), 'capabilities that require it are marked too')
  assert(!marked.some((m: string[]) => m[0]!.startsWith('asset:knowledge')))
  assert(marked.some((m: string[]) => m[0] === 'asset:cites-it@1'), 'what only cites it is marked as well')
  // One that itself cannot be used, because of something it requires, replaces nothing: the next best is named, or none.
  await put(w, { id: 'dep', kind: 'knowledge', title: '前提' }); await put(w, { id: 'knowledge', kind: 'knowledge', revision: 3, title: '规格第三版' })
  await w.sql(`INSERT INTO links(org_id,link_id,src_type,src_id,src_rev,dst_type,dst_id,dst_rev,relation,requirement,basis,created_by) VALUES ('studio','needs','asset','knowledge',3,'asset','dep',1,'depends_on','required','t','user_mei')`)
  assert.deepEqual((await state())[1], ['依据 knowledge@1 已有新版本 knowledge@3，待复核'])
  await mei.confirmed('suspend_version', { ref: 'dep@1', reason: 'other' })
  assert.deepEqual((await state())[1], ['依据 knowledge@1 已有新版本 knowledge@2，待复核'])
  await w.sql(`UPDATE asset_versions SET status='suspended' WHERE asset_id='knowledge' AND revision=3`)
  await mei.confirmed('suspend_version', { ref: 'knowledge@2', reason: 'other' })
  assert.deepEqual((await state())[2], [], 'once the newer one is stopped nothing is outdated')
  assert.deepEqual(await w.sql(`SELECT 1 FROM impact WHERE cause='superseded'`), [])
})

test('two contradicting facts accepted at the same moment still find each other', async () => {
  const w = await world(), lin = await w.session('lin', 'claude_code', 'studio'), mei = await w.session('mei', 'codex', 'studio')
  const subs = []
  for (const s of ['甲说法', '乙说法', '丙说法']) subs.push((await submit(lin, share('knowledge', { title: s, details: { ...complete.knowledge.details, statement: s } }))).submission_id)
  const done = await Promise.all(subs.map((id) => accept(mei, id)))
  assert.equal(done.reduce((n, d) => n + d.conflicts.length, 0), 3)
  const [a, b, c] = done.map((d) => d.ref), pair = (await mei.call('get_version', { ref: a })).conflicts
  await mei.call('resolve_conflict', { issue_ids: pair.map((x: any) => x.issue_id), keep_ref: a, reason: '甲是最新依据' })
  assert.deepEqual((await w.sql(`SELECT count(*)::int AS n FROM issues WHERE status<>'closed'`)), [{ n: 0 }], 'suspended sides stop contradicting each other as well')
  for (const ref of [b, c]) assert.equal((await mei.call('get_version', { ref })).status, 'suspended')
})

test('[D03] asking for the next delivery step before the frame rate is confirmed lists what is open and how to resume, and delivers nothing', async () => {
  const w = await world(), lin = await w.session('lin', 'claude_code', 'studio'), zhou = await w.session('zhou', 'codex', 'studio'), mei = await w.session('mei', 'codex', 'studio')
  const { ref } = await accept(mei, (await submit(lin, share('workflow', { applicability: { ...applicability, task_kinds: ['handover'] } }))).submission_id)
  await markVerified(w, ref)
  const snapshot = async () => JSON.stringify([await w.sql('SELECT count(*) FROM uses'), await w.sql('SELECT count(*) FROM delivery_current'), await w.sql('SELECT count(*) FROM receipt_events'), await w.sql('SELECT count(*) FROM idempotency WHERE actor=$1', ['user_zhou'])]), before = await snapshot()
  const r = await zhou.call('check_workflow', { ref, next_step: 'deliver' })
  assert.deepEqual([r.can_continue, r.pending, r.resume_point, r.recovery], [false, [{ check: 'deliver', confirm: '成片帧率与母版一致', by: '剪辑师' }], 'master', '帧率不符时回到核对母版'])
  assert.deepEqual(await zhou.call('check_workflow', { ref, next_step: 'master' }), { can_continue: true, pending: [] })
  assert.deepEqual(await zhou.call('check_workflow', { ref, next_step: 'deliver', confirmed: ['deliver'] }), { can_continue: true, pending: [] })
  // Older versions only have a sentence, so the person always has to look.
  const old = await zhou.call('check_workflow', { ref: 'workflow@1', next_step: '交付', confirmed: ['human_gate'] })
  assert.deepEqual([old.can_continue, old.pending[0].confirm, old.recovery], [false, '反转镜头人工复审', '帧率不符重新核对母版'])
  await rejects(zhou.call('check_workflow', { ref, next_step: 'skip-ahead' }), 'INVALID')
  assert.equal(await snapshot(), before)
  const [card] = (await zhou.call('suggest_assets', { task_kind: 'handover', explicit: true })).cards
  assert.equal(card.ref, ref); assert(card.limits.some((l: string) => l.includes('成片帧率与母版一致')))
})

test('reading and searching change nothing but the log, and a query never reaches the log', async () => {
  const w = await world(), zhou = await w.session('zhou', 'codex', 'studio')
  await zhou.call('search_assets', { query: '独角兽关键词' }); await zhou.call('get_version', { ref: 'skill@1' })
  assert.deepEqual(await traces(w, '独角兽关键词'), [])
  assert.deepEqual(await w.sql('SELECT count(*)::int AS n FROM uses'), [{ n: 0 }])
  await rejects(zhou.call('get_version', { ref: 'skill@latest' }), 'INVALID')
  const single = await w.connect('zhou', 'chatgpt', { singleOrg: 'studio' })
  await put(w, { id: 'limited', title: '限定内容', scope: 'restricted' }); await w.sql(`INSERT INTO grants VALUES ('studio','g','limited',NULL,'user_zhou','{read}','p',NULL,1,'active','user_mei')`)
  assert.deepEqual([refs(await zhou.call('search_assets', { query: '限定内容' })), refs(await single.call('search_assets', { query: '限定内容' }))], [['limited@1'], []])
})

test('search puts what is verified in the given environment first, then fit, then the latest verification, over every page', async () => {
  const w = await world(), zhou = await w.session('zhou', 'codex', 'studio'), mei = await w.session('mei', 'codex', 'studio')
  await w.sql(`INSERT INTO environments(org_id,env_id,provider,model,client,confidence,fingerprint,reported_by) VALUES ('studio','env-1','p','m','c','reported','f1','user_mei'),('studio','env-2','p','m2','c','reported','f2','user_mei'),('guild','env-3','p','m','c','reported','f3','user_lin')`)
  const a = { ...applicability, task_kinds: ['rank_check'] }, any = { ...a, markets: ['*'] }, title = '排序条目'
  const seed = [['good', '2026-12-01', a, 'verified'], ['bad', '2026-12-20', a, 'quarantined'], ['again', '2026-12-19', a, 'retest'], ['plain-new', '2026-12-18', a, null], ['plain-old', '2026-12-02', a, null], ['wide', '2026-12-21', any, null]] as const
  const proven = async (id: string, revision: number, state: string, task = 'rank_check') => {
    await w.sql(`INSERT INTO capabilities VALUES ('studio',$1,'user_mei') ON CONFLICT DO NOTHING`, [`cap-${id}`])
    await w.sql(`INSERT INTO capability_versions(org_id,capability_id,revision,title,scope,author_id,status) VALUES ('studio',$1,$2,'c','s','user_mei','verified')`, [`cap-${id}`, revision])
    await w.sql(`INSERT INTO links(org_id,link_id,src_type,src_id,src_rev,dst_type,dst_id,dst_rev,relation,requirement,basis,created_by) VALUES ('studio',$1,'capability',$2,$3,'asset',$4,$3,'depends_on','required','t','user_mei')`, [`l-${id}-${revision}`, `cap-${id}`, revision, id])
    await w.sql(`INSERT INTO adaptation_state(org_id,capability_id,capability_revision,task_scope,env_id,state) VALUES ('studio',$1,$2,$3,'env-1',$4)`, [`cap-${id}`, revision, task, state])
  }
  for (const [id, day, on, state] of seed) { await put(w, { id, title, a: on, at: `${day}T00:00:00Z` }); if (state) await proven(id, 1, state) }
  const q = { query: title, task_kind: 'rank_check', market: 'demo', env_id: 'env-1' }, all = await zhou.call('search_assets', q)
  assert.deepEqual(all.items.map((x: any) => [x.ref, x.environment, x.usable]), [['good@1', 'verified', true], ['plain-new@1', 'unknown', true], ['plain-old@1', 'unknown', true], ['wide@1', 'unknown', true], ['bad@1', 'blocked', false], ['again@1', 'blocked', false]])
  const paged: string[] = []; let cursor: string | undefined
  do { const p = await zhou.raw('search_assets', { ...q, limit: 1, ...(cursor ? { cursor } : {}) }); paged.push(...refs(p.data)); cursor = p.next_cursor } while (cursor)
  assert.deepEqual(paged, refs(all))
  assert.equal((await mei.call('search_assets', q)).items.at(-1).reason, 'blocked_in_environment')
  // Nothing carries over to another environment or task, and without one nothing is claimed.
  const others = [await zhou.call('search_assets', { ...q, env_id: 'env-2' }), await zhou.call('search_assets', { query: title, env_id: undefined })]
  assert.deepEqual([[...new Set(others[0].items.map((x: any) => x.environment))], others[0].items.at(-1).ref, others[1].items.some((x: any) => 'environment' in x)], [['unknown'], 'wide@1', false])
  for (const env_id of ['missing', 'env-3']) await rejects(zhou.call('search_assets', { ...q, env_id }), 'NOT_FOUND')
  // A newer version nobody tried here does not hide the one that works here; a reviewer looking for candidates still sees the newest.
  await put(w, { id: 'good', revision: 2, title, a, at: '2026-12-22T00:00:00Z' })
  const first = async (more = {}) => refs(await mei.call('search_assets', { ...q, ...more })).find((r: string) => r.startsWith('good@'))
  assert.deepEqual([await first(), await first({ env_id: 'env-2' }), await first({ include_candidates: true })], ['good@1', 'good@2', 'good@2'])
  // Naming the environment must not lose a match: when only the newer version has the words, that one is shown, without a claim.
  await put(w, { id: 'good', revision: 3, title: '改名后的检查', a, at: '2026-12-23T00:00:00Z' })
  const renamed = async (more = {}) => (await zhou.call('search_assets', { query: '改名后', ...more })).items.map((x: any) => [x.ref, x.environment])
  assert.deepEqual([await renamed(), await renamed({ env_id: 'env-1' })], [[['good@3', undefined]], [['good@3', 'unknown']]])
})

test('search finds words in every script the website speaks, in capitals and accents too, and does not mix up other words', async () => {
  const w = await world(), zhou = await w.session('zhou', 'codex', 'studio')
  const cases: [id: string, title: string, query: string][] = [
    ['ru', 'ПРОВЕРКА субтитров перед сдачей', 'проверка'], ['ko', '납품 전 자막 검사 방법', '자막을 검사'], ['ja', '納品前の字幕チェック手順', 'チェック'], ['th', 'วิธีตรวจคำบรรยายก่อนส่งงาน', 'คำบรรยาย'],
    ['ar', 'فحص ترجمة الفيديو قبل التسليم', 'فحص'], ['ur', 'سب ٹائٹل کی جانچ', 'جانچ'], ['hi', 'उपशीर्षक की जाँच', 'उपशीर्षक'], ['bn', 'সাবটাইটেল যাচাই', 'যাচাই'],
    ['vi', 'Kiểm tra PHỤ ĐỀ trước khi giao', 'phụ đề'], ['fr', 'Contrôle des sous-titres ÉTALONNÉS', 'étalonnés'], ['tr', 'Altyazı ölçüm kılavuzu', 'ÖLÇÜM'], ['pl', 'Sprawdzanie napisów', 'napisów'], ['zh', '交付前检查字幕', '字幕检查'],
  ]
  for (const [id, title] of cases) await put(w, { id: `lang-${id}`, title })
  for (const [id, , query] of cases) assert.equal(refs(await zhou.call('search_assets', { query }))[0], `lang-${id}@1`, `${id}: ${query}`)
  assert.deepEqual(refs(await zhou.call('search_assets', { query: 'несуществующее' })), [])
})
