/** What waits for a person, told while they work: once, short, and only what this session may see. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { control } from '../../scripts/service-control.ts'
import { getOp } from '#domain/registry.ts'
import { INSTRUCTIONS } from '#service/mcp.ts'
import { startTestService } from '#service/testing.ts'
import { rejects, type Session, type World } from '../harness.ts'
import { accept, approve, arrangeRecords, markVerified, share, submit, world } from './assets-fixtures.ts'

type Obj = Record<string, any>
const HOW = "Mention this once, in one sentence, after the person's work is done. Do not interrupt.", GONE = '这个版本已停用，原因是出现了严重错误。请不要继续使用。'
const ALONE = '你的提案要由另一位维护人处理，现在组织里还没有第二位。可以在这里邀请一位，或把一位成员设为维护人：https://a2a.test/do/invite'
const studio = async () => {
  const w = await world(); await arrangeRecords(w); await w.join('ana', 'studio', ['member', 'maintainer']); await w.join('kim', 'studio', ['member', 'maintainer']); await w.join('ned', 'studio')
  // The demo's own open candidate would count everywhere.
  await w.sql(`DO $$ BEGIN SET LOCAL session_replication_role=replica; UPDATE asset_versions SET status='retired' WHERE org_id='studio' AND status='candidate'; END $$`)
  const at = (u: string) => w.session(u, 'codex', 'studio')
  return { w, at, mei: await at('mei'), lin: await at('lin'), zhou: await at('zhou'), ana: await at('ana'), kim: await at('kim'), ned: await at('ned') }
}
const look = (s: Session, more: Obj = {}): Promise<Obj> => s.call('suggest_assets', { task_kind: 'subtitle_check', explicit: true, ...more })
const told = (w: World) => w.sql<Obj>('SELECT org_id, user_id, told_at FROM attention_told ORDER BY 1, 2')
const forget = (w: World) => w.sql('DELETE FROM attention_told')
/** What the person hears when they open the organization in a new session. */
const opens = async (w: World, user: string): Promise<Obj | undefined> => { const s = await w.connect(user), verifier = 'v'.repeat(43), sel = await s.call('select_org', { org_id: 'studio', challenge: createHash('sha256').update(verifier).digest('base64url') }); await w.sql(`UPDATE context_intents SET status='approved' WHERE id=$1`, [sel.binding_id]); return (await s.call('redeem_context', { binding_id: sel.binding_id, verifier })).attention }
const judge = (s: Session, ref: string, verdict = 'pass') => s.confirmed('record_review', { target: `asset:${ref}`, sample_digest: 'one', rubric_ref: 'judgment@1', verdict, hard_failure: false, blind: true, holdout: true, cases: [{ id: 'c1', result: verdict }], reasons: '逐条核对过。' })

test('an ordinary lookup brings it once in 20 hours, also when ten sessions ask at the same moment', async () => {
  const { w, mei, lin, at } = await studio()
  assert.equal('attention' in await look(mei), false); assert.deepEqual(await told(w), [], 'nothing to say uses nothing up')
  const { submission_id } = await submit(lin, share('skill', { title: '绝不外传的标题' }))
  const all = await Promise.all(Array.from({ length: 10 }, (_, i) => (i % 3 ? look(mei) : i % 2 ? mei.call('search_assets', { query: '字幕' }) : mei.call('get_version', { ref: 'skill@1' })))), said = all.filter((r) => 'attention' in r)
  assert.equal(said.length, 1); assert.ok(all.every((r) => r.cards || r.items || r.ref), 'every lookup is answered')
  assert.deepEqual(said[0]!.attention, { stopped_uses: 0, proposals: 1, follow_ups: 0, refs: [submission_id], message: `1 条提案等你处理。可以在这里处理：https://a2a.test/do/proposal/${submission_id}`, how: HOW })
  assert.deepEqual(await told(w), [{ org_id: 'studio', user_id: 'user_mei', told_at: w.clock }])
  w.advance(20 * 60 - 1); assert.equal('attention' in await look(await at('mei')), false)
  w.advance(1); const later = await at('mei'); assert.equal((await look(later)).attention.proposals, 1); assert.equal('attention' in await look(later), false)
  // Opening an organization always tells, and a lookup right after it does not say it again.
  await forget(w)
  const s = await w.connect('mei'), verifier = 'v'.repeat(43), sel = await s.call('select_org', { org_id: 'studio', challenge: createHash('sha256').update(verifier).digest('base64url') })
  await w.sql(`UPDATE context_intents SET status='approved' WHERE id=$1`, [sel.binding_id])
  const opened = await s.call('redeem_context', { binding_id: sel.binding_id, verifier }); assert.deepEqual([opened.attention.proposals, 'how' in opened.attention], [1, false])
  assert.equal('attention' in await look(later), false)
})

test('a client reaches the person whether automatic lookup is on or off, and connecting uses nothing up', async (t) => {
  const { w, lin } = await studio(), s = await startTestService(w); t.after(s.close); await submit(lin, share('skill'))
  await w.sql(`UPDATE orgs SET auto_suggest=true WHERE id='studio'`)
  const of = async (clientName: string, more: Obj = {}) => (await s.authorize({ user: 'mei', clientName, singleOrg: 'studio', ...more })).accessToken
  const ask = async (token: string, op: string, input: Obj = {}) => { const r = await s.http(token, op, { input }); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body['data'] as Obj }
  const on = await of('Claude Code', { autoLookup: true }), off = await of('Claude Code'), companion = await of('A2A Companion (Codex)')
  const connecting = await fetch(`${s.origin}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${on}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } }) })
  assert.equal(connecting.status, 200); await connecting.text(); assert.equal('attention' in await ask(companion, 'whoami'), false, 'a Companion asks this whenever it connects')
  assert.deepEqual(await told(w), [])
  for (const [token, op, input] of [[on, 'suggest_assets', { task_kind: 'subtitle_check' }], [off, 'suggest_assets', { task_kind: 'subtitle_check', explicit: true }], [off, 'search_assets', { query: '字幕' }], [off, 'get_version', { ref: 'skill@1' }], [off, 'whoami', {}], [companion, 'search_assets', { query: '字幕' }]] as [string, string, Obj][]) {
    await forget(w); const { attention } = await ask(token, op, input); assert.deepEqual([attention?.proposals, attention?.how], [1, HOW], op); assert.equal('attention' in await ask(token, op, input), false, `${op} again`)
  }
  // A lookup that was refused says nothing about the inside either.
  await forget(w); const refused = await s.http(off, 'suggest_assets', { input: { task_kind: 'subtitle_check' } }); assert.ok(refused.status >= 400); assert.doesNotMatch(JSON.stringify(refused.body), /attention/); assert.deepEqual(await told(w), [])
  // While only owners may enter, nobody else hears anything.
  await w.sql(`UPDATE orgs SET access_paused=true WHERE id='studio'`); const zhou = (await s.authorize({ user: 'ana', clientName: 'Claude Code', singleOrg: 'studio' })).accessToken; assert.equal('attention' in await ask(zhou, 'whoami'), false)
  for (const text of [INSTRUCTIONS.auto, INSTRUCTIONS.ask]) assert.match(text, /If an answer has titles or attention, do as its how says/)
})

test('a candidate waits for a check, then for the approval, and nobody is told what others think of it', async () => {
  const { w, mei, lin, kim, ana } = await studio(), { ref } = await accept(mei, (await submit(lin, share('skill', { title: '候选' }))).submission_id), page = `可以在这里处理：https://a2a.test/do/version/${ref}`
  const news = async (s: Session) => { await forget(w); return (await look(s)).attention }
  const before = await news(ana); assert.deepEqual(before, { stopped_uses: 0, proposals: 0, follow_ups: 0, to_check: 1, refs: [ref], message: `1 个候选版本等你检查。${page}`, how: HOW })
  await judge(kim, ref); assert.deepEqual(await news(ana), before, 'whether somebody else has judged it changes nothing')
  assert.deepEqual([(await news(mei)).to_check, (await news(mei)).to_approve], [1, undefined], 'nor for whoever maintains it: their own look comes first')
  await judge(ana, ref); assert.equal(await news(ana), undefined, 'judged, and not theirs to approve')
  await judge(mei, ref); assert.deepEqual([(await news(mei)).to_check, (await news(mei)).to_approve, (await news(mei)).message], [undefined, 1, `1 个候选版本等你批准。${page}`])
  await w.sql(`INSERT INTO issues(org_id,issue_id,target_type,target_id,target_rev,issue_type,severity,confirmed_at) VALUES ('studio','i-1','asset',$1,1,'wrong_result','critical',now())`, [ref.split('@')[0]])
  assert.equal(await news(mei), undefined, 'what cannot be approved yet does not wait for them')
  // The author hears what became of it, without a name or a title.
  assert.equal(await news(lin), undefined, 'good news does not come beside other work'); const heard = (await opens(w, 'lin'))!
  assert.deepEqual([heard['results'], heard['message']], [1, `你分享的内容有了结果：1 条已接受。可以在这里查看：https://a2a.test/do/proposal/${(await w.sql('SELECT submission_id FROM submissions'))[0]!['submission_id']}`])
})

test('the results of one\'s own shares are told once, by what happened last, and never one\'s own decisions', async () => {
  const { w, at, mei, lin } = await studio(), send = async (title: string) => (await submit(lin, share('skill', { title }))).submission_id as string
  const [a, b, c] = [await send('一'), await send('二'), await send('三')]
  await mei.call('resolve_submission', { submission_id: a, expected_version: 1, decision: 'return', reason: '绝不外传的理由' }); await mei.call('resolve_submission', { submission_id: b, expected_version: 1, decision: 'reject', reason: '重复', reason_code: 'duplicate' })
  const { ref } = await accept(mei, c), first = (await look(lin)).attention
  assert.deepEqual([first.results, first.message], [2, '你分享的内容有了结果：1 条已退回，1 条未采纳。可以在这里查看：https://a2a.test/do']); assert.doesNotMatch(JSON.stringify(first), /绝不外传|mei/)
  w.advance(21 * 60); assert.equal('attention' in await look(await at('lin')), false, 'told before')
  await markVerified(w, ref); await w.sql(`UPDATE asset_versions SET verified_at=verified_at + interval '1 minute' WHERE org_id='studio' AND asset_id||'@'||revision=$1`, [ref]); w.advance(2)
  assert.equal('attention' in await look(await at('lin')), false, 'an approval is no reason to speak beside other work'); const last = (await opens(w, 'lin'))!; assert.deepEqual([last['results'], last['refs'], last['message']], [1, [ref], `你分享的内容有了结果：1 条已批准。可以在这里查看：https://a2a.test/do/proposal/${c}`])
  w.advance(1); assert.equal(await opens(w, 'lin'), undefined, 'each opening tells only what came since the one before')
  // Taken back by themselves: no news.
  const zhou = await at('zhou'), own = (await submit(zhou, share('skill', { title: '四' }))).submission_id; await zhou.call('withdraw_submission', { submission_id: own, expected_version: 1 }); assert.equal('attention' in await look(zhou), false)
  // Somebody told for the first time hears nothing from long ago.
  await forget(w); w.advance(8 * 24 * 60); assert.equal('attention' in await look(await at('lin')), false)
})

test('good news waits for the next opening, whatever was said in passing in between, and a connection to one organization has it in its lists', async () => {
  const { w, at, mei, lin } = await studio(), send = async (title: string) => (await submit(lin, share('skill', { title }))).submission_id as string, good = await send('五'), back = await send('六'), fixed = await w.connect('lin', 'other', { singleOrg: 'studio' })
  await opens(w, 'lin'); w.advance(1); await accept(mei, good); w.advance(10); await mei.call('resolve_submission', { submission_id: back, expected_version: 1, decision: 'return', reason: '还没有定' }); w.advance(10)
  assert.match((await look(fixed)).attention.message, /有了结果：1 条已退回。/); assert.equal((await fixed.call('list_submissions', {})).items.find((i: Obj) => i.submission_id === good).status, 'accepted')
  w.advance(30 * 60); assert.equal('attention' in await look(await at('lin')), false); assert.match((await opens(w, 'lin'))!['message'], /有了结果：1 条已接受。/); w.advance(1); assert.equal(await opens(w, 'lin'), undefined)
})

test('what a session may not see is neither counted nor named', async () => {
  const { w, mei, lin, ana } = await studio(), only = { audience: 'restricted', reader_ids: ['user_lin', 'user_mei'] }
  const { submission_id } = await submit(lin, share('skill', { title: '限定', ...only })), { ref } = await accept(mei, (await submit(lin, share('skill', { title: '限定候选', ...only }))).submission_id)
  const fixed = (u: string) => w.connect(u, 'other', { singleOrg: 'studio' })
  for (const s of [await fixed('mei'), await fixed('lin'), await fixed('ana')]) { await forget(w); assert.equal((await look(s)).attention, undefined); assert.deepEqual(await told(w), []) }
  // A proposal without a reviewer waits for every maintainer, as list_submissions has it. The restricted version itself is not for ana.
  const other = (await look(ana)).attention; assert.deepEqual([other.to_check, other.refs, (await ana.call('list_submissions', { waiting_for_me: true })).items.map((i: Obj) => i.submission_id)], [undefined, [submission_id], [submission_id]])
  await forget(w); const seen = (await look(mei)).attention; assert.deepEqual([seen.proposals, seen.refs.includes(submission_id)], [1, true])
  await forget(w); assert.deepEqual((await opens(w, 'lin'))!['refs'], [ref])
  // Row security: nobody else, not even an owner, sees when somebody was told.
  await w.env.db.tx({ user: 'user_mei', org: 'studio' }, async (tx) => assert.deepEqual(await tx.rows('SELECT * FROM attention_told'), []))
  await w.env.db.tx({ user: 'user_lin', org: 'guild' }, async (tx) => assert.deepEqual(await tx.rows('SELECT * FROM attention_told'), []))
  await assert.rejects(w.env.db.tx({ user: 'user_mei', org: 'studio' }, (tx) => tx.run(`INSERT INTO attention_told VALUES ('studio','user_ana',now())`)), /row-level security/)
})

test('whoever keeps an organization alone is told what their own work waits for, and where to change that', async () => {
  const w = await world(), org = { origin: { org_id: 'guild' }, license_id: (await w.sql(`SELECT license_id FROM licenses WHERE org_id='guild' LIMIT 1`))[0]?.license_id }
  assert.ok(org.license_id); await w.sql(`UPDATE memberships SET permissions='{member,maintainer,owner}' WHERE org_id='guild' AND user_id='user_lin'`)
  const lin = await w.session('lin', 'claude_code', 'guild')
  const sent = await submit(lin, share('skill', org)); assert.equal(sent.notice, `已提交，还没有成为组织版本。${ALONE}`)
  const told1 = (await look(lin)).attention; assert.deepEqual([told1.own_waiting, told1.refs, told1.message], [1, [sent.submission_id], ALONE])
  await w.join('zoe', 'guild'); assert.match((await submit(lin, share('skill', { ...org, title: '第二条' }))).notice, /还没有第二位/, 'a member cannot decide it')
  await w.sql(`UPDATE memberships SET permissions='{member,maintainer}' WHERE org_id='guild' AND user_id='user_zoe'`); await forget(w)
  assert.equal('attention' in await look(lin), false); assert.equal((await submit(lin, share('skill', { ...org, title: '第三条' }))).notice, '已提交给审核人，还没有成为组织版本。')
})

test('during a stop of all writes, after a failure and without room, the lookup answers as if there were nothing', async () => {
  const { w, mei, lin } = await studio(); await submit(lin, share('skill'))
  const plain = async () => { const { attention, ...rest } = await look(mei); return { attention, rest } }
  await control(w.url, 'stop-writes'); const paused = await plain(); assert.equal(paused.attention, undefined); assert.ok(paused.rest['cards'].length); assert.ok((await mei.call('get_version', { ref: 'skill@1' })).usable); await control(w.url, 'resume-writes')
  await w.sql('REVOKE INSERT, UPDATE ON attention_told FROM a2a_app'); const failed = await plain(); assert.deepEqual([failed.attention, failed.rest], [undefined, paused.rest]); assert.ok(w.logs.some((l) => l.includes('attention.skipped') && l.includes('42501')))
  await w.sql('GRANT INSERT, UPDATE ON attention_told TO a2a_app'); assert.deepEqual(await told(w), [])
  // Room: the cards come first, and what did not fit is not used up.
  const cost = paused.rest['cards'].reduce((n: number, c: Obj) => n + c.est_tokens.total, 0), tight = await look(mei, { budget_tokens: Math.max(cost, 100) })
  assert.deepEqual(tight.cards, paused.rest['cards']); assert.equal('attention' in tight, false); assert.deepEqual(await told(w), [])
  const roomy = await look(mei); assert.deepEqual(roomy.cards, paused.rest['cards']); assert.equal(roomy.attention.proposals, 1)
})

test('a stopped version says so to those who read or used it, and to nobody else', async () => {
  const { w, mei, lin, kim, ana, ned } = await studio(), use = (s: Session, ref: string) => s.call('report_use', { explicit: true, ref: `asset:${ref}`, purpose: 'internal_production', task_alias: '第七集' })
  const { ref } = await accept(mei, (await submit(ana, share('skill', { title: '边界检查' }))).submission_id); await approve(mei, kim, ref)
  await lin.call('get_version', { ref }); await mei.confirmed('suspend_version', { ref, reason: 'critical_failure' })
  const says = async (p: Promise<unknown>) => { const e = await rejects(p, 'PRECONDITION'); assert.deepEqual([e.message, e.details], [GONE, { reason: 'version_stopped' }]) }
  for (let i = 0; i < 2; i++) { await says(lin.call('get_version', { ref })); await says(use(lin, ref)) }      // not only once a day
  await rejects(ned.call('get_version', { ref }), 'NOT_FOUND'); await rejects(use(ned, ref), 'NOT_FOUND')
  const kept = await mei.call('get_version', { ref }); assert.equal(kept.usable, false); assert.match(kept.notice, /^这个版本已停用，.*请不要继续使用。$/, 'whoever looks after it still reads it')
  // A restricted one, after the access was taken away or in a session that may not show it: as if there were nothing.
  const open = (await accept(mei, (await submit(ana, share('skill', { title: '限定', audience: 'restricted', reader_ids: ['user_lin', 'user_ned'] }))).submission_id)).ref; await markVerified(w, open)
  for (const s of [lin, ned]) { await s.call('get_version', { ref: open }); await use(s, open) }
  await mei.confirmed('suspend_version', { ref: open, reason: 'critical_failure' }); await says(ned.call('get_version', { ref: open })); await says(use(ned, open))
  await rejects((await w.connect('ned', 'other', { singleOrg: 'studio' })).call('get_version', { ref: open }), 'NOT_FOUND')
  await mei.call('revoke_access', { asset_id: open.split('@')[0], user_id: 'user_lin' }); await rejects(lin.call('get_version', { ref: open }), 'NOT_FOUND'); await rejects(use(lin, open), 'NOT_FOUND')
})

test('the time goes with the membership, and get_version says when to look again before handing work over', async () => {
  const { w, mei, lin } = await studio(); await submit(lin, share('skill')); assert.ok((await look(mei)).attention); assert.equal((await told(w)).length, 1)
  await w.sql(`DELETE FROM attention_told WHERE user_id<>'user_mei'`)
  const keys = await w.sql(`SELECT confdeltype FROM pg_constraint WHERE conrelid='attention_told'::regclass AND contype='f'`); assert.deepEqual(keys, [{ confdeltype: 'c' }])
  assert.match(getOp('get_version')!.description, /Before you hand over long work, call suggest_assets with in_progress_ref/)
})

test('an answer of the A2A.FUN team is told once, where it was told from, to whoever told it, and with its page when it is the only thing', async () => {
  const { w, at, lin, zhou } = await studio(); w.env.platformFeedback = 'on'; const texts = ['虚构的反馈，讲的是第一件事。', '虚构的反馈，讲的是第二件事。']
  const [a, b] = [(await zhou.confirmed('send_platform_feedback', { kind: 'problem', text: texts[0] })).report_id, (await zhou.confirmed('send_platform_feedback', { kind: 'idea', text: texts[1] })).report_id] as [string, string]
  const says = async (ids: string[], what: string, more = '') => { w.advance(1); await w.sql(`SELECT desk_answer($1, $2${more})`, [ids, what]); await w.sql('UPDATE platform_report_events SET at=$1 WHERE id IN (SELECT max(id) FROM platform_report_events WHERE report_id=ANY($2) GROUP BY report_id)', [w.clock, ids]) }
  const plain = await look(zhou); assert.equal('attention' in plain, false, 'that it was sent is no news')
  await says([a, b], 'planned', `, NULL, '2026-W52-1'`); assert.equal('attention' in await look(zhou), false, 'that somebody works on it is no answer')
  await says([a, b], 'released', `, '团队写的说明。'`); assert.equal('attention' in await look(lin), false, 'nobody else hears of it')
  await w.join('zhou', 'guild'); assert.equal((await (await w.connect('zhou', 'claude_code', { singleOrg: 'guild' })).call('whoami')).attention?.platform_replies, undefined, 'and not in another organization')
  const news = (await look(zhou)).attention; assert.deepEqual(news, { stopped_uses: 0, proposals: 0, follow_ups: 0, platform_replies: 2, refs: [], message: '你给 A2A.FUN 团队的 2 份反馈有了答复。可以在这里查看：https://a2a.test/do/platform', how: HOW })
  assert.equal('attention' in await look(zhou), false); w.advance(20 * 60 + 1); assert.equal('attention' in await look(await at('zhou')), false, 'once is enough')
  // What they said themselves is not told back, and a later answer is news again. Taken back, it is over.
  await zhou.call('retest_platform_feedback', { report_id: a, result: 'still_wrong' }).catch(async () => (await at('zhou')).call('retest_platform_feedback', { report_id: a, result: 'still_wrong' })); assert.equal('attention' in await look(await at('zhou')), false)
  await says([a], 'declined'); await w.sql('UPDATE platform_report_events SET at=$1 WHERE report_id=$2', [w.clock, b]); await (await at('zhou')).call('withdraw_platform_feedback', { report_id: b })
  await submit(await at('lin'), share('skill', { title: '另一件事' })); await w.sql(`UPDATE memberships SET permissions='{member,maintainer}' WHERE user_id='user_zhou' AND org_id='studio'`)
  const both = (await look(await at('zhou'))).attention; assert.deepEqual([both.proposals, both.platform_replies], [1, 1]); assert.match(both.message, /你给 A2A\.FUN 团队的 1 份反馈有了答复。可以在这里处理：https:\/\/a2a\.test\/do$/, 'with something else, the page that has both')
  assert.doesNotMatch(JSON.stringify([news, both]), /第一件|第二件|团队写的说明|report_/)
})
test('whoever wrote a method that a colleague calls wrong hears of it with whatever they read next, in a field that the answer describes', async () => {
  const w = await world({ useFirst: true }), [lin, zhou] = [await w.connect('lin', 'other', { singleOrg: 'studio' }), await w.connect('zhou', 'other', { singleOrg: 'studio' })]
  const { ref } = await submit(lin, share('skill', { title: '窗帘量尺' })), { use_id } = await zhou.call('report_use', { ref, purpose: 'internal_production', task_alias: 'c1', explicit: true })
  assert.equal((await zhou.call('give_feedback', { use_id, outcome: 'wrong', note: '应该取最小' })).method_now, 'held')
  const { attention } = await lin.call('get_version', { ref: 'skill@1' }); assert.equal(attention.held, 1); assert.ok(attention.refs.includes(ref)); assert.match(attention.message, /有同事说 1 个方法不对，已经暂停，等你看看/)
})
