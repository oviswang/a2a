/**
 * V9.2.3: who may do what with a method, the reports about it and the questions it leaves open. Nine people, every operation organization
 * learning uses, over every way in: the domain itself, HTTP, MCP with a session, and MCP as an ordinary client has it (one organization, no
 * session, the rest through run_read_tool and run_change_tool). Made-up people and content.
 *
 * Every call starts from the same state: it runs to its end and is then taken back. A row whose operation does not exist yet is reported as
 * open, and runs as soon as the operation is registered. FINAL is set at the end of V9.2.3; from then on an open row fails.
 */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { newId, newSecret, sha256 } from '#core/util.ts'
import type { Scope, Tx } from '#core/db.ts'
import { AppError } from '#core/errors.ts'
import { getOp } from '#domain/registry.ts'
import { startTestService } from '#service/testing.ts'
import { EVERYDAY } from '#service/tools.ts'
import type { Session } from '../harness.ts'
import { applicability, complete, judgeAll, LICENSE, share, submit, world } from './assets-fixtures.ts'

const FINAL = false

const w = await world(), s = await startTestService(w); after(() => s.close())
await judgeAll(w)
type Obj = Record<string, any>

/* ---------- a call that leaves nothing behind ---------- */
class TakenBack extends Error { readonly out: unknown; constructor(out: unknown) { super('taken back'); this.out = out } }
let taking = false
const real = w.env.db.tx.bind(w.env.db)
w.env.db.tx = <T>(scope: Scope, fn: (tx: Tx) => Promise<T>): Promise<T> => !taking ? real(scope, fn)
  : real<T>(scope, async (tx) => { const out = await fn(tx); await tx.run('SET CONSTRAINTS ALL IMMEDIATE'); throw new TakenBack(out) }).catch((e: unknown) => { if (e instanceof TakenBack) return e.out as T; throw e })
const takenBack = async <T>(work: () => Promise<T>): Promise<T> => { assert.ok(!taking); taking = true; try { return await work() } finally { taking = false } }

/* ---------- the people ---------- */
/** reader: a member who was given access. outsider: a member who was not. keeper maintains the method, other maintains something else, second belongs to another organization with a method of the same name. */
const ROLES = ['reader', 'outsider', 'asker', 'keeper', 'other', 'checker', 'owner', 'former', 'second'] as const
type Role = typeof ROLES[number]
const NAME: Record<Role, string> = { reader: 'rhea', outsider: 'odo', asker: 'askja', keeper: 'kim', other: 'otto', checker: 'chen', owner: 'mei', former: 'fay', second: 'sela' }
const id = (r: Role) => `user_${NAME[r]}`, orgOf = (r: Role) => (r === 'second' ? 'guild' : 'studio')
for (const r of ROLES) if (r !== 'owner') await w.join(NAME[r], orgOf(r), r === 'keeper' || r === 'other' ? ['member', 'maintainer'] : r === 'second' ? ['member', 'maintainer', 'owner'] : ['member'])
await w.join('nora', 'studio')

/* ---------- what there is ---------- */
const SEAL = 'STUDIO-SEAL', THEIRS = 'GUILD-SEAL', NOTE = 'ASKJA-NOTE', HIDDEN_CASE = 'STUDIO-HIDDEN-CASE'
const about = { ...applicability, task_kinds: ['subtitle_check', 'seal_check'] }
async function put(org: string, ref: string, over: Obj = {}): Promise<string> {
  const [asset, revision] = ref.split('@') as [string, string], kind = over['kind'] as keyof typeof complete ?? 'skill'
  const v = { title: `${asset} 的做法`, payload: complete[kind].payload, details: complete[kind].details, status: 'verified', scope: 'org', author: 'nora', keeper: 'mei', license: org === 'studio' ? LICENSE : 'guild-internal-demo', about, ...over }
  await w.sql('INSERT INTO assets(org_id,asset_id,kind,maintainer_id) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING', [org, asset, kind, `user_${v.keeper}`])
  await w.sql(`INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,export_allowed,payload,digest,applicability,status,verified_at,base_revision) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'r',$9,true,$10,$11,$12,$13,$14,$3::int-1)`,
    [org, asset, revision, kind, v.title, `user_${v.author}`, v.author, v.scope, v.license, v.payload, sha256(org + ref), v.about, v.status, v.status === 'candidate' ? null : w.clock])
  await w.sql('INSERT INTO asset_details(org_id,asset_id,revision,details) VALUES ($1,$2,$3,$4)', [org, asset, revision, v.details])
  return ref
}
const grant = (r: Role | 'nora', asset: string, actions: string[], revision: number | null = null) => w.sql(`INSERT INTO grants(org_id,grant_id,asset_id,revision,user_id,actions,purpose,created_by) VALUES ('studio',$1,$2,$3,$4,$5,'演练','user_mei')`, [newId('grant'), asset, revision, r === 'nora' ? 'user_nora' : id(r), actions])
const link = (org: string, src: string, dst: string, relation: string, requirement = 'optional', from = 'asset') => w.sql(`INSERT INTO links(org_id,link_id,src_type,src_id,src_rev,dst_type,dst_id,dst_rev,relation,requirement,basis,created_by) VALUES ($1,$2,$9,$3,$4,'asset',$5,$6,$7,$8,'演练','user_mei')`, [org, newId('link'), ...src.split('@'), ...dst.split('@'), relation, requirement, from])

// The method everything turns on, for some people only, its next version that waits for a check, and one of the same name elsewhere.
await put('studio', 'seal@1', { title: `${SEAL} 封条检查`, scope: 'restricted', author: 'nora', keeper: 'kim' })
await put('studio', 'seal@2', { title: `${SEAL} 封条检查二`, scope: 'restricted', author: 'nora', keeper: 'kim', status: 'candidate' })
await put('guild', 'seal@1', { title: `${THEIRS} 封条检查`, author: 'sela', keeper: 'sela' })
for (const r of ['reader', 'asker', 'keeper'] as const) await grant(r, 'seal', ['read'])
await grant('checker', 'seal', ['review'], 2)
// Methods for everybody: one that otto looks after, with a counterexample that only the readers may see; one that was stopped after use.
await put('studio', 'open@1', { keeper: 'otto', about: { ...applicability, task_kinds: ['open_check'] } }); await put('studio', 'gone@1', { keeper: 'otto' })
await put('studio', 'case@1', { kind: 'failure', title: HIDDEN_CASE, scope: 'restricted', keeper: 'kim', details: { ...complete.failure.details, reproducer_ref: 'open@1' } })
await grant('reader', 'case', ['read']); await grant('keeper', 'case', ['read']); await link('studio', 'open@1', 'case@1', 'contradicted_by')
// Two facts that contradict each other, one of them looked after by kim.
await put('studio', 'fact-a@1', { kind: 'knowledge', keeper: 'kim' }); await put('studio', 'fact-b@1', { kind: 'knowledge', keeper: 'mei' })
const issue = async (n: string, target: string, over: Obj = {}) => {
  const i: Obj = { type: 'boundary', status: 'open', by: [], ...over }, [asset, revision] = target.split('@')
  await w.sql(`INSERT INTO issues(org_id,issue_id,target_type,target_id,target_rev,issue_type,trait,severity,status,occurrences,resolution,follow_up_by,watch_until,closed_at,created_at,updated_at) VALUES ('studio',$1,'asset',$2,$3,$4,$5,'normal',$6,$7,$8,$9,$10,$11,$12,$12)`,
    [n, asset, revision, i.type, i.trait ?? '', i.status, Math.max(1, i.by.length), i.status === 'closed' ? '已经改过边界' : null, i.follow ?? null, i.follow ? new Date(+w.clock + 86_400_000) : null, i.status === 'closed' ? w.clock : null, w.clock])
  for (const [k, by] of i.by.entries()) await w.sql(`INSERT INTO learning_events(org_id,source,event_id,digest,issue_id,attempt_alias,detail,reported_by,created_at) VALUES ('studio','ci',$1,'d',$2,$3,'{"severity":"normal"}',$4,$5)`, [`${n}-${k}`, n, `try-${k}`, by, w.clock])
}
await issue('issue-open', 'open@1', { by: [id('asker'), id('reader')] })
await issue('issue-split', 'seal@1', { type: 'other_problem', by: [id('asker'), id('reader')] })
await issue('issue-closed', 'seal@1', { type: 'late_line', status: 'closed', by: [id('asker')], follow: NAME.reader })
await issue('clash-a', 'fact-a@1', { type: 'conflict', trait: 'pair' }); await issue('clash-b', 'fact-b@1', { type: 'conflict', trait: 'pair' })

/* ---------- the ways in ---------- */
type Way = 'domain' | 'http' | 'mcp' | 'plain'
interface Person { inside: Session; token: string; handle: string; plain: string }
const people = {} as Record<Role, Person>
for (const r of ROLES) {
  const long = await s.authorize({ user: NAME[r], clientName: 'Claude Code', scope: 'a2a a2a:session' }), one = await s.authorize({ user: NAME[r], clientName: 'Codex', singleOrg: orgOf(r) }), handle = newSecret()
  await w.sql(`INSERT INTO contexts(id,token_hash,connection_id,user_id,org_id,connection_epoch,membership_epoch,channel,expires_at) SELECT $1,$2,id,user_id,$3,1,1,'adapter',$5 FROM connections WHERE client_id=$4`, [newId('ctx'), sha256(handle), orgOf(r), long.clientId, new Date(+w.clock + 8 * 3600_000)])
  people[r] = { inside: await w.session(NAME[r], 'claude_code', orgOf(r)), token: long.accessToken, handle, plain: one.accessToken }
}

// What the asker did: used the method for a delivery, used one that is stopped now, wrote what went wrong, proposed two things, and has a preview open.
const asker = people.asker.inside
const { use_id } = await asker.call('report_use', { explicit: true, ref: 'seal@1', purpose: 'internal_production', task_alias: '第七集', delivery: { project: 'story-in-house', delivery_id: 'd-07', revision: 1 } })
await asker.call('report_use', { explicit: true, ref: 'gone@1', purpose: 'internal_production', task_alias: '第六集' }); await w.sql(`UPDATE asset_versions SET status='suspended' WHERE asset_id='gone'`)
const { feedback_id, issue_id } = await asker.call('give_feedback', { use_id, note: `${NOTE} 双语分栏被误报`, issue_type: 'false_alarm' })
const change = (more: Obj = {}, note = '') => ({ baseline_ref: 'seal@1', payload: { ...complete.skill.payload, steps: `${note} 双语分栏先看轨道，再比较起止` }, details: complete.skill.details, counterexample: { input: '双语分栏', expected: '不报告', observed: '报告重叠' },
  expected_change: '双语分栏不再误报', rollback_when: '同轨重叠漏报时', regression_refs: [], rollback_ref: 'seal@1', ...more })
const narrow = (await submit(asker, change({ audience: 'restricted', reader_ids: [id('reader')] }, NOTE), 'propose_change')).submission_id as string
const wide = (await submit(asker, share('skill', { title: `${NOTE} 新的做法` }))).submission_id as string
const waiting = await asker.call('prepare_share', share('skill', { title: '还没有确认的做法' })), agreed = await asker.call('prepare_share', share('skill', { title: '已经确认的做法' })); await asker.approve(agreed.intent_id)
await people.checker.inside.confirmed('record_review', { target: 'asset:seal@2', sample_digest: 'sample-1', rubric_ref: 'judgment@1', verdict: 'pass', hard_failure: false, blind: true, holdout: true, cases: [{ id: 'c1', result: 'pass' }], reasons: '逐条核对，内容可用。' })
await people.owner.inside.confirmed('remove_member', { user_id: id('former') })

// Two questions of the asker, once there are questions: one for the maintainers, one for the owners alone.
const QUESTION = 'ASKJA-QUESTION', questions = { maintainers: { question_id: 'question-1', version: 1 }, owners: { question_id: 'question-2', version: 1 } }
const ask = (audience: string, more: Obj = {}) => ({ task_kind: 'subtitle_check', text: '压制字幕怎么检查', audience, ...more })
if (getOp('leave_question')) for (const audience of ['maintainers', 'owners'] as const) {
  await asker.confirmed('leave_question', ask(audience, { text: `${QUESTION} 压制字幕怎么检查` }))
  questions[audience] = (await w.sql(`SELECT question_id, version FROM questions WHERE audience=$1`, [audience]))[0]
}

/* ---------- the table ---------- */
/** What came of a call. ok: done, and it holds what the row looks for. -: done, but nothing of it is there. own: the other organization got its own thing of that name. Otherwise the refusal. */
const CODES: Record<string, string> = { NOT_FOUND: 'nf', FORBIDDEN: 'no', ORG_NOT_SELECTED: 'org', UNTRUSTED_SESSION: 'page', UNAUTHENTICATED: 'org' }
interface Row {
  op: string; name?: string; input: Obj | ((r: Role) => Obj)
  /** Text that shows that the thing itself is in the answer. */
  see?: string
  /** One word per person, in the order of ROLES. `no/nf`: either refusal will do. */
  is: string
  /** The same call about something that never existed. Whoever is told that there is nothing must be told the same here, to the letter. */
  never?: Obj
  /** Only for some: it is not there at all for a client that cannot keep organizations apart. */
  some?: true
  /** Where an ordinary client is an exception to that. */
  plain?: Partial<Record<Role, string>>
  /** The row waits for this: an operation, or a field of one, that a later package adds. */
  waits?: () => boolean
  ways?: Way[]
}
const seal = { audience: 'restricted', reader_ids: [id('reader')] }
const sample = (target: string) => ({ target, sample_digest: 'sample-2', rubric_ref: 'judgment@1', verdict: 'pass', hard_failure: false, blind: true, holdout: true, cases: [{ id: 'c1', result: 'pass' }], reasons: '逐条核对，内容可用。' })
const event = (target: string) => ({ source: 'ci', event_id: 'event-9', target, issue_type: 'boundary', severity: 'normal', attempt_alias: 'try-9' })
const closing = (n: string) => ({ issue_id: n, changed: '边界改为左闭右开', follow_up_by: NAME.reader, watch_until: '2027-01-10T00:00:00Z' })
const access = (asset_id: string) => ({ asset_id, user_id: id('other'), actions: ['read'], purpose: '接手维护' })
const window = { from: '2026-12-01T00:00:00Z', until: '2027-01-01T00:00:00Z' }

const ROWS: Row[] = [
  // Finding and reading.                                                                                     reader outsider asker keeper other checker owner former second
  { op: 'suggest_assets', input: { task_kind: 'seal_check', explicit: true }, see: SEAL, some: true, is: 'ok     -        ok    ok     -     -       -     org    own' },
  { op: 'search_assets', input: { query: '封条检查' }, see: SEAL, some: true, is:                                   'ok     -        ok    ok     -     -       -     org    own' },
  { op: 'search_assets', name: 'by reference', input: { ref: 'seal@1' }, see: SEAL, some: true, never: { ref: 'never@1' }, is: 'ok     -        ok    ok     -     -       -     org    own' },
  { op: 'get_version', input: { ref: 'seal@1' }, see: SEAL, some: true, never: { ref: 'never@1' }, is:              'ok     nf       ok    ok     nf    nf      nf    org    own' },
  { op: 'get_version', name: 'not checked yet', input: { ref: 'seal@2' }, see: SEAL, some: true, never: { ref: 'never@2' }, is: 'nf     nf       nf    ok     nf    ok      nf    org    nf' },
  { op: 'get_version', name: 'for everybody', input: { ref: 'open@1' }, see: 'open@1', never: { ref: 'never@1' }, is: 'ok     ok       ok    ok     ok    ok      ok    org    nf' },
  { op: 'request_download', input: { ref: 'seal@1' }, some: true, never: { ref: 'never@1' }, is:                    'no     nf       no    no     nf    nf      nf    org    ok' },
  { op: 'get_capability', input: { capability_id: 'subtitle-check' }, see: 'subtitle-check', never: { capability_id: 'never' }, is: 'ok     ok       ok    ok     ok    ok      ok    org    nf' },
  { op: 'list_licenses', input: {}, see: LICENSE, is:                                                               'ok     ok       ok    ok     ok    ok      ok    org    -' },
  // Using it, and saying what went wrong.
  { op: 'report_use', input: { explicit: true, ref: 'seal@1', purpose: 'internal_production', task_alias: '第八集' }, some: true, never: { explicit: true, ref: 'never@1', purpose: 'internal_production', task_alias: '第八集' }, is: 'ok     nf       ok    ok     nf    nf      nf    org    ok' },
  { op: 'give_feedback', input: { use_id, note: '还是误报' }, never: { use_id: 'use_never', note: '还是误报' }, is: 'nf     nf       ok    nf     nf    nf      nf    org    nf' },
  // Whoever used a version may still report on it when they no longer see it. That names nothing they did not name themselves.
  { op: 'record_learning_event', input: event('asset:seal@1'), some: true, plain: { asker: 'ok' }, never: event('asset:never@1'), is:                   'ok     nf       ok    ok     nf    nf      nf    org    ok' },
  { op: 'my_feedback_receipts', input: {}, see: issue_id, is:                                                       '-      -        ok    -      -     -       -     org    -' },
  { op: 'my_affected_uses', input: {}, see: 'gone@1', is:                                                           '-      -        ok    -      -     -       -     org    -' },
  { op: 'get_my_contributions', input: {}, is:                                                                      'ok     ok       ok    ok     ok    ok      ok    org    ok' },
  { op: 'set_contribution_preferences', input: { notices: true }, is:                                               'ok     ok       ok    ok     ok    ok      ok    org    ok' },
  // Dealing with it.
  { op: 'list_issues', input: { target: 'asset:seal@1' }, see: issue_id, some: true, never: { target: 'asset:never@1' }, is:    'ok     -        ok    ok     -     -       -     org    -' },
  { op: 'list_feedback', input: {}, see: NOTE, some: true, is:                                                      'no     no       no    ok     -     no      -     org    -' },
  { op: 'list_feedback', name: 'by its id', input: { feedback_id }, see: NOTE, some: true, never: { feedback_id: 'fb_never' }, is: 'no     no       no    ok     -     no      -     org    -' },
  { op: 'close_issue', input: closing(issue_id), some: true, never: closing('issue-never'), is:                     'no     no       no    ok     nf    no      nf    org    nf' },
  { op: 'close_issue', name: 'about what otto looks after', input: closing('issue-open'), never: closing('issue-never'), is: 'no     no       no    no     ok    no      ok    org    nf' },
  { op: 'split_issue', input: { issue_id: 'issue-split', events: [{ source: 'ci', event_id: 'issue-split-1' }], issue_type: 'second_problem', reason: '这是另一个问题' }, some: true,
    never: { issue_id: 'issue-never', events: [{ source: 'ci', event_id: 'issue-split-1' }], issue_type: 'second_problem', reason: '这是另一个问题' }, is: 'no     no       no    ok     nf    no      nf    org    nf' },
  { op: 'record_follow_up', input: { issue_id: 'issue-closed', result: 'recurred', note: '第八集又出现了' }, some: true, never: { issue_id: 'issue-never', result: 'recurred', note: '第八集又出现了' }, is: 'ok     nf       nf    ok     nf    nf      nf    org    nf' },
  { op: 'resolve_conflict', input: { issue_ids: ['clash-a'], keep_ref: 'fact-a@1', reason: '以交付规格为准' }, is:  'no     no       no    ok     no    no      ok    org    nf' },
  { op: 'correction_summary', input: window, is:                                                                    'no     no       no    ok     ok    no      ok    org    ok' },
  { op: 'list_affected', input: {}, is:                                                                             'no     no       no    ok     ok    no      ok    org    ok' },
  { op: 'list_due_reviews', input: {}, is:                                                                          'ok     ok       ok    ok     ok    ok      ok    org    ok' },
  { op: 'get_deliveries', input: {}, is:                                                                            'no     no       no    ok     ok    no      ok    org    ok' },
  // Changing a method.
  // kim sees that a newer version waits, and is asked to start from it.
  { op: 'propose_change', input: (r) => change(r === 'second' ? {} : seal), some: true, never: change({ baseline_ref: 'never@1', ...seal }), is: 'ok     nf       ok    BASELINE_CONFLICT    nf    nf      nf    org    ok' },
  { op: 'prepare_share', input: (r) => share('skill', r === 'second' ? { license_id: 'guild-internal-demo', origin: { org_id: 'guild' } } : {}), is: 'ok     ok       ok    ok     ok    ok      ok    org    ok' },
  { op: 'cancel_share', input: { intent_id: waiting.intent_id }, never: { intent_id: 'intent_never' }, is:          'nf     nf       ok    nf     nf    nf      nf    org    nf' },
  { op: 'commit_share', input: { intent_id: agreed.intent_id }, never: { intent_id: 'intent_never' }, ways: ['domain'], is: 'nf     nf       ok    nf     nf    nf      nf    org    nf' },
  { op: 'list_submissions', input: {}, see: narrow, some: true, is:                                                 '-      -        ok    ok     -     -       -     org    -' },
  { op: 'list_submissions', name: 'open to everybody', input: {}, see: wide, is:                                    '-      -        ok    ok     ok    -       ok    org    -' },
  { op: 'get_submission', input: { submission_id: narrow }, see: NOTE, some: true, never: { submission_id: 'sub_never' }, is: 'nf     nf       ok    ok     nf    nf      nf    org    nf' },
  { op: 'withdraw_submission', input: { submission_id: narrow }, some: true, never: { submission_id: 'sub_never' }, is: 'nf     nf       ok    no     nf    nf      nf    org    nf' },
  { op: 'resolve_submission', input: { submission_id: narrow, expected_version: 1, decision: 'accept', reason: '内容完整，进入复验' }, some: true, never: { submission_id: 'sub_never', expected_version: 1, decision: 'accept', reason: '内容完整，进入复验' }, is: 'nf     nf       no    ok     nf    nf      nf    org    nf' },
  { op: 'record_review', input: sample('asset:seal@2'), some: true, never: sample('asset:never@2'), is:             'nf     nf       nf    ok     nf    ok      nf    org    nf' },
  { op: 'approve_version', input: { ref: 'seal@2', reason: '独立复验通过' }, some: true, never: { ref: 'never@2', reason: '独立复验通过' }, is: 'no     no       no    ok     nf    no      nf    org    nf' },
  { op: 'suspend_version', input: { ref: 'seal@1', reason: 'wrong_content' }, some: true, never: { ref: 'never@1', reason: 'wrong_content' }, is: 'no     no       no    ok     nf    no      nf    org    ok' },
  // Who looks after it, and who gets it.
  { op: 'list_access', input: { asset_id: 'seal' }, some: true, never: { asset_id: 'never' }, is:                   'no     no       no    ok     nf    no      nf    org    ok' },
  { op: 'grant_access', input: access('seal'), some: true, never: access('never'), is:                              'no     no       no    ok     nf    no      nf    org    nf' },
  // An owner decides about what an owner can see. Something for some people only stays with whoever maintains it, as long as somebody does.
  { op: 'assign_maintainer', input: { type: 'asset', id: 'seal', user_id: id('other') }, never: { type: 'asset', id: 'never', user_id: id('other') }, is: 'no     no       no    no     no    no      nf    org    nf' },
  { op: 'assign_maintainer', name: 'of a method for everybody', input: { type: 'asset', id: 'open', user_id: id('keeper') }, never: { type: 'asset', id: 'never', user_id: id('keeper') }, is: 'no     no       no    no     no    no      ok    org    nf' },
  { op: 'list_members', input: {}, see: NAME.keeper, is:                                                            'ok     ok       ok    ok     ok    ok      ok    org    -' },
  { op: 'remove_member', input: { user_id: id('asker') }, is:                                                       'no     no       no    no     no    no      ok    org    nf' },
  { op: 'request_export', input: { scope: 'all' }, is:                                                              'no     no       no    no     no    no      ok    org    ok' },
  // Questions without a method, and looking at old work again. Later packages bring them.                     reader outsider asker keeper other checker owner former second
  { op: 'leave_question', input: ask('maintainers'), is:                                                            'ok     ok       ok    ok     ok    ok      ok    org    ok' },
  { op: 'leave_question', name: 'about a method for some people only', input: ask('maintainers', { about_ref: 'seal@1' }), never: ask('maintainers', { about_ref: 'never@1' }), is: 'nf     nf       nf    nf     nf    nf      nf    org    ok' },
  { op: 'list_questions', input: {}, see: questions.maintainers.question_id, is:                                    'no/nf  no/nf    no/nf ok     ok    no/nf   ok    org    -' },
  { op: 'list_questions', name: 'for owners only', input: {}, see: questions.owners.question_id, is:                'no/nf  no/nf    no/nf -      -     no/nf   ok    org    -' },
  { op: 'handle_question', input: { ...questions.maintainers, action: 'claim' }, never: { question_id: 'question-never', version: 1, action: 'claim' }, is: 'no/nf  no/nf    no/nf ok     ok    no/nf   ok    org    nf' },
  { op: 'handle_question', name: 'for owners only', input: { ...questions.owners, action: 'claim' }, never: { question_id: 'question-never', version: 1, action: 'claim' }, is: 'no/nf  no/nf    no/nf nf     nf    no/nf   ok    org    nf' },
  { op: 'withdraw_question', input: { question_id: questions.maintainers.question_id }, never: { question_id: 'question-never' }, is: 'nf     nf       ok    nf     nf    nf      nf    org    nf' },
  { op: 'my_feedback_receipts', name: 'about a question', input: {}, see: questions.maintainers.question_id, waits: () => !!getOp('leave_question'), is: '-      -        ok    -      -     -       -     org    -' },
  { op: 'record_follow_up', name: 'about a use of one\'s own', input: { use_id, result: 'no_impact', note: '第七集重新看过' }, never: { use_id: 'use_never', result: 'no_impact', note: '第七集重新看过' },
    waits: () => 'use_id' in (getOp('record_follow_up')!.input['properties'] as Obj), is:                           'nf     nf       ok/PRECONDITION nf nf nf nf    org    nf' },
]
const titleOf = (r: Row) => (r.name ? `${r.op}, ${r.name}` : r.op)
const there = (r: Row) => (r.waits ? r.waits() : !!getOp(r.op))

/* ---------- one call, and what came of it ---------- */
interface Got { error: string | null; body: Obj }
/** The whole answer without the number of the request, which is new each time. */
const told = ({ request_id: _, ...body }: Obj): Obj => body
async function mcp(token: string, name: string, args: Obj, handle?: string): Promise<Got> {
  const res = await fetch(`${s.origin}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}`, ...(handle ? { 'a2a-context': handle } : {}) }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) })
  const answer = await res.json() as Obj, body = answer['result']?.structuredContent ?? answer
  return { error: answer['result'] && !answer['result'].isError ? null : body['code'] ?? 'BROKEN', body: told(body) }
}
const CALL: Record<Way, (p: Person, op: string, input: Obj) => Promise<Got>> = {
  domain: async (p, op, input) => { try { return { error: null, body: told(await p.inside.raw(op, input) as Obj) } } catch (e) { if (!(e instanceof AppError)) throw e; return { error: e.code, body: { code: e.code, message: e.message, ...(e.details ? { details: e.details } : {}) } } } },
  http: async (p, op, input) => { const r = await s.http(p.token, op, { input }, { 'a2a-context': p.handle }); return { error: r.status === 200 ? null : r.body['code'], body: told(r.body) } },
  mcp: (p, op, input) => mcp(p.token, op, { ...input, ...(getOp(op)!.write ? { idempotency_key: newSecret() } : {}) }, p.handle),
  plain: (p, op, input) => {
    const args = { ...input, ...(getOp(op)!.write ? { idempotency_key: newSecret() } : {}) }
    return (EVERYDAY as readonly string[]).includes(op) ? mcp(p.plain, op, args) : mcp(p.plain, getOp(op)!.write ? 'run_change_tool' : 'run_read_tool', { tool: op, arguments_json: JSON.stringify(args) })
  },
}
const WAYS = Object.keys(CALL) as Way[]

const MAY: Record<Role, string[]> = { reader: ['member'], outsider: ['member'], asker: ['member'], keeper: ['member', 'maintainer'], other: ['member', 'maintainer'], checker: ['member'], owner: ['member', 'maintainer', 'owner'], former: [], second: ['member', 'maintainer', 'owner'] }
/** What the table says, for one person and one way. An ordinary client gets nothing that is for some people only, and nothing sensitive runs there. */
function expected(row: Row, r: Role, way: Way): string {
  const all = row.is.trim().split(/\s+/), is = all[ROLES.indexOf(r)]!, op = getOp(row.op)!
  if (way !== 'plain' || is === 'org') return is
  if (!(op.allow ?? ['member']).some((x) => MAY[r].includes(x))) return is
  if (op.sensitive) return 'page'
  return row.plain?.[r] ?? (row.some && r !== 'second' ? (all.includes('-') ? '-' : 'nf') : is)
}
const outcome = (row: Row, got: Got): string => got.error ? CODES[got.error] ?? got.error
  : !row.see || JSON.stringify(got.body).includes(row.see) ? 'ok' : JSON.stringify(got.body).includes(THEIRS) ? 'own' : '-'

/** Words that may not reach this person this way, whatever they call and whatever comes of it. */
function secrets(row: Row, r: Role, way: Way): string[] {
  if (r === 'second' || r === 'former') return ['STUDIO', 'ASKJA', 'askja', 'studio', '工作室', 'nora']
  const reads = way !== 'plain' && (r === 'reader' || r === 'asker' || r === 'keeper'), keeps = r === 'keeper' || r === 'other' || r === 'owner'
  return [
    ...(reads || way !== 'plain' && r === 'checker' ? [] : [SEAL]), ...(way !== 'plain' && (r === 'reader' || r === 'keeper') ? [] : [HIDDEN_CASE, 'case@1']),
    ...(r === 'asker' || keeps ? [] : [NOTE, QUESTION]),
    // Who asked, reported or proposed is told to nobody. These lists name everybody they are about, and do not say what somebody asked or reported.
    ...(r === 'asker' || ['list_members', 'remove_member', 'list_access'].includes(row.op) ? [] : ['askja']),
  ]
}

test('nobody gets more than their part of a method, of the reports about it and of a question, by any way in', async (t) => {
  for (const row of ROWS) {
    if (!there(row)) {
      await t.test(`${titleOf(row)}: open, the operation does not exist yet`, FINAL ? {} : { todo: 'a later package adds it' }, () => assert.fail('no such operation yet'))
      continue
    }
    await t.test(titleOf(row), async () => {
      const wrong: string[] = [], input = (r: Role) => (typeof row.input === 'function' ? row.input(r) : row.input)
      assert.equal(row.is.trim().split(/\s+/).length, ROLES.length)
      await takenBack(() => Promise.all(ROLES.map(async (r) => { for (const way of row.ways ?? WAYS) {
        const got = await CALL[way](people[r], row.op, input(r)), is = outcome(row, got), should = expected(row, r, way), said = JSON.stringify(got.body)
        if (!should.split('/').includes(is)) wrong.push(`${r} by ${way}: ${is}, not ${should}${got.error ? ` ${said.slice(0, 300)}` : ''}`)
        for (const x of secrets(row, r, way)) if (said.includes(x)) wrong.push(`${r} by ${way} is told ${x}: ${said.slice(Math.max(0, said.indexOf(x) - 150), said.indexOf(x) + 60)}`)
        if (row.never && ['nf', '-'].includes(is)) {
          const none = await CALL[way](people[r], row.op, row.never)
          if (JSON.stringify(none) !== JSON.stringify(got)) wrong.push(`${r} by ${way} can tell it from what never existed: ${said.slice(0, 200)} / ${JSON.stringify(none.body).slice(0, 200)}`)
        }
      } })))
      assert.deepEqual(wrong, [])
    })
  }
})

/* ---------- hidden, and not there at all ---------- */
/** One person in organizations that look the same to them: `bare` holds a method for everybody and nothing else, the others also hold what this person may not see. */
const TWINS = ['bare', 'quiet', 'stirring'] as const
test('somebody from whom everything is hidden gets, to the letter, what somebody gets for whom there is nothing', async (t) => {
  for (const org of TWINS) {
    await w.sql(`INSERT INTO orgs(id,name,created_by,auto_suggest,created_at) VALUES ($1,'同名组织','user_mei',true,$2)`, [org, w.clock])
    for (const [n, may] of [['una', ['member']], ['omar', ['member', 'maintainer']], ['mei', ['member', 'maintainer', 'owner']], ['kay', ['member', 'maintainer']], ['nora', ['member']], ['zoe', ['member']]] as const) await w.join(n, org, [...may])
    await w.sql(`INSERT INTO licenses(org_id,license_id,label,purposes,can_read,can_modify,can_download,can_export,valid_from,created_by) VALUES ($1,'house','house','{internal_production,internal_review}',true,true,true,true,'2026-12-01T00:00:00Z','user_mei')`, [org])
    await put(org, 'open@1', { license: 'house', about: { task_kinds: ['open_check'] } })
    await w.sql(`INSERT INTO capabilities(org_id,capability_id,maintainer_id,created_at) VALUES ($1,'opening','user_mei',$2)`, [org, w.clock])
    await w.sql(`INSERT INTO capability_versions(org_id,capability_id,revision,title,scope,author_id,applicability,status,created_at) VALUES ($1,'opening',1,'开场检查','字幕','user_mei',$2,'verified',$3)`, [org, { task_kinds: ['open_check'] }, w.clock])
    await link(org, 'opening@1', 'open@1', 'depends_on', 'required', 'capability')
  }
  const into = async (org: string, scope: 'restricted' | 'org', status: 'verified' | 'candidate') => {
    const v = { license: 'house', scope, status, keeper: 'kay' }
    await put(org, 'seal@1', { ...v, title: `${SEAL} 封条检查` }); await put(org, 'case@1', { ...v, kind: 'failure', title: HIDDEN_CASE, details: { ...complete.failure.details, reproducer_ref: 'open@1' } })
    await put(org, 'fact@1', { ...v, kind: 'knowledge' }); await put(org, 'rule@1', { ...v, kind: 'judgment' }); await put(org, 'flow@1', { ...v, kind: 'workflow' })
    // What stands beside the method that everybody may read, and beside the capability built on it: a counterexample, a standard and a fact. None of them is required.
    await link(org, 'open@1', 'case@1', 'contradicted_by'); await link(org, 'open@1', 'rule@1', 'governed_by', 'evidence'); await link(org, 'open@1', 'fact@1', 'derived_from', 'evidence')
    await link(org, 'opening@1', 'case@1', 'contradicted_by', 'evidence', 'capability'); await link(org, 'opening@1', 'rule@1', 'governed_by', 'optional', 'capability')
    for (const [k, target] of ['seal@1', 'case@1'].entries()) await w.sql(`INSERT INTO issues(org_id,issue_id,target_type,target_id,target_rev,issue_type,severity,status,created_at,updated_at) VALUES ($1,$2,'asset',split_part($3,'@',1),1,'boundary','critical','open',$4,$4)`, [org, `${org}-${k}`, target, w.clock])
    await w.sql(`INSERT INTO uses(org_id,use_id,ref_type,ref_id,ref_rev,user_id,connection_id,client_kind,task_alias,purpose,created_at) VALUES ($1,$2,'asset','seal',1,'user_nora','c','codex','第七集','internal_production',$3)`, [org, `${org}-use`, w.clock])
    await w.sql(`INSERT INTO feedback(org_id,feedback_id,use_id,note,author_id,created_at) VALUES ($1,$2,$3,$4,'user_nora',$5)`, [org, `${org}-fb`, `${org}-use`, NOTE, w.clock])
    await w.sql(`INSERT INTO submissions(org_id,submission_id,submitter_id,purpose,asset_id,kind,base_revision,content,audience,license_id,digest,confirmation_id,submitted_at) VALUES ($1,$2,'user_zoe','change','seal','skill',1,$3,$4,'house','d',$2,$5)`, [org, `${org}-sub`, JSON.stringify({ title: SEAL, payload: complete.skill.payload, details: {}, applicability: about, reader_ids: [] }), scope, w.clock])
  }
  await into('quiet', 'restricted', 'verified')              // even maintainers and owners do not see it
  await into('stirring', 'org', 'candidate')                 // members do not see it before somebody checked it

  const draft = (kind: 'skill' | 'knowledge', more: Obj = {}) => share(kind, { license_id: 'house', origin: undefined, applicability: about, ...more })
  const CALLS: [string, Obj][] = [
    ['suggest_assets', { task_kind: 'seal_check' }], ['suggest_assets', { task_kind: 'seal_check', explicit: true }], ['suggest_assets', { task_kind: 'subtitle_check', language: 'zh', market: 'demo', explicit: true }], ['suggest_assets', { task_kind: 'open_check', explicit: true }],
    ['suggest_assets', { task_kind: 'nothing_like_it', explicit: true }], ['suggest_assets', { task_kind: 'open_check', explicit: true, in_progress_ref: 'seal@1' }], ['suggest_assets', { task_kind: 'open_check', explicit: true, in_progress_ref: 'open@1' }],
    ['search_assets', {}], ['search_assets', { query: '封条检查' }], ['search_assets', { query: SEAL }], ['search_assets', { query: 'zzz-nothing' }], ['search_assets', { ref: 'seal@1' }], ['search_assets', { ref: 'open@1' }], ['search_assets', { kinds: ['failure'] }],
    ['get_version', { ref: 'seal@1' }], ['get_version', { ref: 'case@1' }], ['get_version', { ref: 'open@1' }], ['request_download', { ref: 'seal@1' }], ['request_download', { ref: 'open@1' }],
    ['get_capability', {}], ['get_capability', { capability_id: 'opening' }], ['get_capability', { task_kind: 'seal_check' }], ['get_capability', { query: '封条检查' }], ['check_workflow', { ref: 'flow@1', next_step: 'deliver' }],
    ['report_use', { explicit: true, ref: 'seal@1', purpose: 'internal_production', task_alias: '第八集' }], ['record_learning_event', event('asset:seal@1')], ['give_feedback', { use_id: 'quiet-use', note: '误报' }],
    ['list_issues', {}], ['list_issues', { target: 'asset:seal@1' }], ['list_submissions', {}], ['get_submission', { submission_id: 'quiet-sub' }], ['get_submission', { submission_id: 'stirring-sub' }], ['list_due_reviews', {}], ['list_licenses', {}],
    ['my_feedback_receipts', {}], ['my_affected_uses', {}], ['get_my_contributions', {}],
    ['discover_candidates', { summary: `${SEAL} 封条检查`, consent: { allow_remote_dedupe: true } }], ['prepare_share', draft('skill', { title: `${SEAL} 封条检查` })], ['prepare_share', draft('knowledge', { details: { statement: '帧率固定为二十四', source_digest: 'b'.repeat(64) } })],
    ['prepare_share', draft('skill', { asset_id: 'seal', base_revision: 1 })], ['prepare_share', draft('skill', { asset_id: 'seal' })], ['prepare_share', draft('skill', { source_ref: 'seal@1' })],
    ['propose_change', { ...change({ baseline_ref: 'seal@1' }) }], ['propose_change', { ...change({ baseline_ref: 'open@1', rollback_ref: 'open@1' }) }], ['propose_change', { ...change({ baseline_ref: 'open@1', rollback_ref: 'open@1', regression_refs: ['case@1'] }) }],
    ['leave_question', ask('maintainers', { about_ref: 'seal@1' })],
  ]
  const KEEPS: [string, Obj][] = [['list_feedback', {}], ['list_feedback', { feedback_id: 'quiet-fb' }], ['list_affected', {}], ['correction_summary', window], ['close_issue', closing('quiet-0')], ['suspend_version', { ref: 'seal@1', reason: 'other' }],
    ['link_assets', { src: 'asset:open@1', dst: 'asset:seal@1', relation: 'derived_from', requirement: 'evidence', basis: '参考' }], ['list_access', { asset_id: 'seal' }], ['resolve_conflict', { issue_ids: ['quiet-0'], keep_ref: 'seal@1', reason: '以规格为准' }], ['list_questions', {}]]
  const at = async (user: string, org: string): Promise<Person> => {
    const long = await s.authorize({ user, clientName: 'Claude Code', scope: 'a2a a2a:session' }), one = await s.authorize({ user, clientName: 'Codex', singleOrg: org, autoLookup: true }), handle = newSecret(), inside = await w.session(user, 'claude_code', org)
    await w.sql(`UPDATE connections SET auto_lookup_at=$2 WHERE user_id=$1`, [`user_${user}`, w.clock])
    await w.sql(`INSERT INTO contexts(id,token_hash,connection_id,user_id,org_id,connection_epoch,membership_epoch,channel,expires_at) SELECT $1,$2,id,user_id,$3,1,1,'adapter',$5 FROM connections WHERE client_id=$4`, [newId('ctx'), sha256(handle), org, long.clientId, new Date(+w.clock + 8 * 3600_000)])
    return { inside, token: long.accessToken, handle, plain: one.accessToken }
  }
  /** Numbers made up for each call, and the name in the database of the organization itself. Nothing else may differ. */
  const same = (org: string, got: Got) => JSON.stringify(got).replaceAll(org, 'ORG').replace(/\b([a-z]+)_[0-9a-f]{24}\b/g, '$1_N').replace(/\b[0-9a-f]{64}\b/g, 'DIGEST')
  const RUNS = [['una', 'a member', ['quiet', 'stirring'], CALLS], ['omar', 'a maintainer', ['quiet'], [...CALLS, ...KEEPS]], ['mei', 'an owner', ['quiet'], [...CALLS, ...KEEPS]]] as const, windows: Record<string, Person> = {}
  for (const [user, , hides] of RUNS) for (const org of ['bare', ...hides]) windows[`${user} ${org}`] = await at(user, org)
  await takenBack(() => Promise.all(RUNS.map(([user, who, hides, calls]) => t.test(`for ${who}`, async () => {
    const wrong: string[] = []
    for (const [op, input] of calls) if (getOp(op)) for (const way of WAYS) {
      // An owner decides on a license and is told how many versions are under it, in a session that keeps organizations apart. That number counts what is for some people only.
      if (user === 'mei' && op === 'list_licenses' && way !== 'plain') continue
      const [nothing, ...others] = await Promise.all(['bare', ...hides].map(async (org) => same(org, await CALL[way](windows[`${user} ${org}`]!, op, input))))
      for (const [n, hidden] of others.entries()) if (hidden !== nothing) {
        let k = 0; while (hidden[k] === nothing![k]) k++
        wrong.push(`${op} ${JSON.stringify(input).slice(0, 80)} by ${way} in ${hides[n]}: ${hidden.slice(Math.max(0, k - 80), k + 120)} / ${nothing!.slice(Math.max(0, k - 80), k + 120)}`)
      }
    }
    assert.deepEqual(wrong, [])
  }))))
})

/* ---------- known, and planned ---------- */
test('who wrote a method is told to maintainers and owners alone, unless it is one\'s own', FINAL ? {} : { todo: 'known: L4 of V9.2.3 (point 7) hides the name; today every reader gets it' }, async () => {
  const wrong: string[] = []
  await takenBack(async () => {
    for (const r of ['reader', 'outsider', 'keeper', 'owner'] as const) for (const way of WAYS) for (const [op, input] of [['get_version', { ref: 'open@1' }], ['search_assets', { ref: 'open@1' }], ['get_capability', { capability_id: 'subtitle-check' }]] as const) {
      const named = /"author":"\w+"/.test(JSON.stringify((await CALL[way](people[r], op, input)).body))
      if (named !== (r === 'keeper' || r === 'owner')) wrong.push(`${r} by ${way}: ${op}`)
    }
  })
  assert.deepEqual(wrong, [])
})
