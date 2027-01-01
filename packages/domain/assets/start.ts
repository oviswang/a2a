/**
 * Ordinary methods that still wait, from before methods were used first or because somebody wished for a look: their author or a maintainer puts them
 * in use with one press on a page. They then stand where every new method stands: marked as new, proven by use, held by one word against them.
 */
import { defineOp, type Ctx, type Op } from '#core/types.ts'
import type { Row } from '#core/db.ts'
import { fail, notFound } from '#core/errors.ts'
import { refuseWhenPaused } from '#core/stop.ts'
import { doUrl, formatRef, parseRef, plainTitle, type Json } from '#core/util.ts'
import type { Kind } from '#contracts/kinds.ts'
import { runsUnasked } from '#contracts/content-checks.mjs'
import { assetVersion, isKeeper, maintains } from '../access.ts'
import { lockGraph } from '../capabilities/graph.ts'
import { confirmedAs } from './confirmed.ts'
import { keeperConfirms, NEW_METHOD, PROVEN, startUse, usedFirst } from './first-use.ts'
import { input, REF, bodyFor, refOf, type Obj } from './common.ts'
import { movedOn } from './accept.ts'
import { endAgainst, onlyAgainst, OVER, replacedAmong, takesPlaceOf, type Against } from './conflicts.ts'
import { otherwise, standsNow } from './find.ts'
import { askOrGoOn, digestNow, holdYes, noteYes, onlyOnPage, SAID, shownAs, talks, type Before, type OnPage, type Said } from './in-chat.ts'
import { readiness } from './share.ts'
import { fromWhen, holdsNow, holdsToday, inForce, startsOn, stopVersion, TAKE_BACK, tookPlace, undoOf } from './stop.ts'
import { PAST_WORDS, pastOf } from './stop-words.ts'

/** The proposal, if it is of a kind that is used first, nobody was asked by name to look at it and this person may decide on it. `confirmed`: they look after it and answer for it, also where it changes what is in use. `page`: as the page of it would have it, whoever asks. */
async function proposed(ctx: Ctx, id: string, lock = false, page = !ctx.connection.id): Promise<{ s: Row; confirmed: boolean; against?: Against } | null> {
  const s = await ctx.tx.one(`SELECT * FROM submissions WHERE org_id=app_org() AND submission_id=$1 AND status='submitted'${lock ? ' FOR UPDATE' : ''}`, [id])
  if (!s?.['content']?.payload || s['submitter_id'] !== ctx.user.id && !isKeeper(ctx)) return null
  if (!await ctx.tx.one(`SELECT 1 FROM memberships WHERE org_id=app_org() AND user_id=$1 AND status='active'`, [s['submitter_id']])) return null
  const c = s['content'], { problems, unverified } = await readiness(ctx, { kind: s['kind'], content: c }), own = s['submitter_id'] === ctx.user.id
  const p = { kind: s['kind'] as Kind, audience: s['audience'], regression_refs: s['regression_refs'], asset_id: s['asset_id'], base_revision: s['base_revision'], reviewer_id: s['reviewer_id'], content: c }, found = { ready: !problems.length && !unverified, copy: false, runs: runsUnasked(JSON.stringify([c.payload, c.details])) }
  if (!s['base_revision'] && await usedFirst(ctx, p, found)) return { s, confirmed: false }
  // In a conversation they hear both, and one yes puts the new one in its place. On a page each of the two is read and decided by itself, but for one's own: nobody can take that in themselves, so it would wait for ever.
  const against = !s['base_revision'] && s['kind'] === 'knowledge' && (talks(ctx) || own && page) ? await onlyAgainst(ctx, { asset_id: s['asset_id'], payload: c.payload, details: c.details, applicability: c.applicability }) : undefined
  return await keeperConfirms(ctx, { ...p, ...(own && s['approval_first'] ? { review_first: true as const } : {}) }, found, against?.ends) ? { s, confirmed: true, ...(against ? { against } : {}) } : null
}
/** The same for one that was accepted and never approved. Whatever somebody found wrong with it is for the check to settle. `over`: the contradictions that end with the same press, and what is stopped then. */
export interface Settled { traits: string[]; loses: string[] }
async function accepted(ctx: Ctx, id: string, revision: number, lock = false, over?: Settled): Promise<{ confirmed: boolean; v: Row } | null> {
  const v = await ctx.tx.one(`SELECT v.*, s.reviewer_id, s.approval_first FROM asset_versions v LEFT JOIN submissions s ON s.org_id=v.org_id AND s.submission_id=v.submission_id WHERE v.org_id=app_org() AND v.asset_id=$1 AND v.revision=$2 AND v.status='candidate' AND v.first_use_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM asset_versions w WHERE w.org_id=v.org_id AND w.asset_id=v.asset_id AND (w.verified_at IS NOT NULL OR w.revision>v.revision))
    AND NOT EXISTS (SELECT 1 FROM reviews r WHERE r.org_id=v.org_id AND r.target_type='asset' AND r.target_id=v.asset_id AND r.target_rev=v.revision AND (r.verdict='fail' OR r.hard_failure))
    AND NOT EXISTS (SELECT 1 FROM issues i WHERE i.org_id=v.org_id AND i.target_type='asset' AND i.target_id=v.asset_id AND i.target_rev=v.revision AND i.status<>'closed' AND (i.issue_type<>'conflict' OR i.trait<>ALL($3)))${lock ? ' FOR UPDATE OF v' : ''}`, [id, revision, over?.traits ?? []])
  if (!v || v['author_id'] !== ctx.user.id && !isKeeper(ctx) || v['provenance'] === 'unverified') return null
  const { details } = (await ctx.tx.one('SELECT details FROM asset_details WHERE org_id=app_org() AND asset_id=$1 AND revision=$2', [id, revision])) ?? { details: {} }
  const p = { kind: v['kind'] as Kind, audience: v['scope'], asset_id: id, base_revision: 0, reviewer_id: v['reviewer_id'], content: { payload: v['payload'], details, applicability: v['applicability'] } }, found = { ready: true, copy: false, runs: runsUnasked(JSON.stringify([v['payload'], details])) }
  if (await usedFirst(ctx, p, found)) return { confirmed: false, v: { ...v, details } }
  return await maintains(ctx, 'asset', id) && await keeperConfirms(ctx, { ...p, ...(v['author_id'] === ctx.user.id && v['approval_first'] ? { review_first: true as const } : {}) }, found, over?.loses) ? { confirmed: true, v: { ...v, details } } : null
}
/** Puts such a one in force. Undefined: it still takes a check and an approval. The caller holds the lock of the graph. `inChat`: on a yes in the conversation, which an agent wrote down. */
export async function startAccepted(ctx: Ctx, id: string, revision: number, inChat = false): Promise<{ confirmed: boolean } | undefined> {
  const x = await accepted(ctx, id, revision, true); if (!x) return undefined
  await ctx.tx.run(`UPDATE asset_versions SET status='verified', verified_at=$3, first_use_at=$3, confirmed_by=$4 WHERE org_id=app_org() AND asset_id=$1 AND revision=$2`, [id, revision, ctx.now, x.confirmed ? ctx.user.id : null])
  await ctx.audit(x.confirmed ? 'version.confirmed' : 'version.used_first', formatRef(id, revision), inChat ? { by_chat: true } : { by_page: true })
  return x
}
/** Whether this person could put it in use now, for the page about it: as a new method, or by confirming what they look after. `what`: a proposal by its number, or a version. */
export const mayStart = async (ctx: Ctx, what: { submission: string } | { id: string; revision: number; over?: Settled }): Promise<'first' | 'confirm' | false> => { const x = await ('submission' in what ? proposed(ctx, what.submission) : accepted(ctx, what.id, what.revision, false, what.over)); return x ? x.confirmed ? 'confirm' : 'first' : false }

type What = { submission: string } | { id: string; revision: number }
interface Look extends Before { /** The proposal, if it is one. */ s?: Row; confirmed: boolean; own: boolean; /** Why it is decided on the page all the same. */ page: OnPage | null; /** Another rule that it contradicts and that ends with it. */ against?: Against; /** What ends with it, and why, as the colleague who sent it wrote. */ stops?: { ref: string; why: string; past_work?: 'look_again' | 'not_affected' } }
/**
 * What would hold after this, next to what holds now, for somebody who decides it in a conversation. Null: it is not for them to put in force alone.
 * Who sent it stays unsaid until they have decided, as everywhere else: they judge what it says.
 */
async function look(ctx: Ctx, what: What, lock = false): Promise<Look | null> {
  const x = 'submission' in what ? await proposed(ctx, what.submission, lock) : await accepted(ctx, what.id, what.revision, lock); if (!x) return null
  const s = 's' in x ? x.s : undefined, against = 'against' in x ? x.against : undefined, v = 'v' in x ? x.v : undefined, { confirmed } = x, kind = (s ?? v!)['kind'] as Kind, c = s ? s['content'] : v!, own = (s ? s['submitter_id'] : v!['author_id']) === ctx.user.id
  const newest = s?.['base_revision'] ? await assetVersion(ctx, s['asset_id'], s['base_revision'], 'can_see') : undefined, old = newest && await holdsNow(ctx, newest), holds = old?.['status'] === 'verified', on = startsOn(ctx, kind, c.payload)
  // Where the newest is only planned, people go by the one before it until that day, and by none if there is none. The plan is what this takes the place of, and nobody has worked by it.
  const planned = old && holds ? startsOn(ctx, old['kind'], old['payload']) : null, today = planned ? await holdsToday(ctx, old!) : old, inUse = planned ? !!today : holds
  // The colleague who sent it said that the one before is wrong. Whoever looks after both reads that and takes it on, so those who worked with it hear of it, as when the keeper corrects it alone.
  const why = c.stops_base, stops = why && on === null && holds && (why.of ?? s!['base_revision']) === old!['revision'] && confirmed && isKeeper(ctx) ? { ...why, ...(planned ? { past_work: 'not_affected' as const } : {}), ref: refOf(old!) } : undefined
  const read = (v: NonNullable<typeof old>) => ({ title: v['title'], ...bodyFor(ctx, v), applicability: v['applicability'] }), before = old && read(today ?? old), now = { title: c.title, payload: c.payload, details: c.details, applicability: c.applicability }, shown = shownAs(kind, c)
  const beside = against && takesPlaceOf(ctx, { asset_id: '', payload: c.payload, details: c.details, applicability: c.applicability }, against), words = said(why?.why, c.change)
  // What stands side by side above is not said twice. Of something new all of it is shown, also under which license. That its origin is not known stands on the page under the technical details, of a new one as of a change, and not here: hardly any agent can give it, so it would be said every time and mean nothing.
  const more = before ? otherwise(kind, before, now) : [], license = old ? null : (await ctx.tx.one('SELECT label FROM licenses WHERE org_id=app_org() AND license_id=$1', [(s ?? v!)['license_id']]))?.['label']
  return { ...(s ? { s } : {}), confirmed, own, page: await onlyOnPage(ctx, (s ?? v!) as never, old), ...(against ? { against } : {}), ...(stops ? { stops } : {}), bound: [s ? [s['submission_id'], s['version'], s['digest'], c] : [refOf(v!), v!['digest']], old ? [refOf(newest!), refOf(old), old['status'], old['digest'], planned ? today?.['digest'] ?? null : null] : null, against ? [against.ends, against.v['digest']] : null],
    preview: {
      ...(beside ? { 现在用的: beside.now } : {}), ...(today ? { 现在用的: { ...shownAs(kind, before!, refOf(today)), ...(holds ? {} : { 说明: '已经停用' }) } } : {}), ...(planned ? { 原来打算换成: shownAs(kind, read(old!), refOf(old!)), 原来打算从哪天起: planned } : {}), [old ? '换成' : '要用起来的']: before ? shown : { ...shown, payload: c.payload, details: c.details, applicability: c.applicability }, ...(more.length ? { 差异: more } : {}), ...(license ? { 许可: license } : {}),
      谁提出的: own ? '本人自己' : '一位同事，名字在决定以后才显示', ...(words ? { '对方说旧的哪里不对（原话）': words } : {}), ...(beside ? { 说明: beside.note, ...(beside.less ? { 提醒: beside.less } : {}) } : {}), 什么时候能用: fromWhen(on, inUse), ...(stops || beside ? { 同时停用: stops?.ref ?? beside!.stops } : {}), ...(beside ? { 以前的工作: beside.past } : {}),
      ...(why ? { 以前的工作: planned ? PAST_WORDS.not_affected : stops ? why.past_work === 'not_affected' ? FINE_THEY_SAY : PAST_WORDS[pastOf('wrong_content', why.past_work)!] : '旧的没有停用，所以不会请同事回头看以前的工作。' } : {}), 同事会看到: confirmed ? confirmedAs(own) : NEW_METHOD,
    } as Record<string, Json> }
}
/** Why the old one is wrong, in the words of whoever sent the change: a sentence, or the example that they gave, what they expect of the new one and when to go back. */
const said = (why: string | undefined, change: { counterexample: Json; expected_change: string; rollback_when?: string } | undefined): Json | undefined => (change ? { ...(why ? { why } : {}), counterexample: change.counterexample, expected_change: change.expected_change, ...(change.rollback_when ? { rollback_when: change.rollback_when } : {}) } : why)
const STEP = 'start_use', STOP_THEIRS = '不想让同事再用它，就用 suspend_version 停用它。它是同事写的，所以本人要在网页上确认一次。'
const LOOK_THERE: Record<OnPage, string> = { marked: '提交的人写明了要先审批，例如它是合同，或者是对客户的承诺。请本人在网页上看过再决定。', other_terms: '它的许可、可见范围或者能不能导出，和现在用的不一样。请本人在网页上看过再决定。', exports: '它允许带出组织。请本人在网页上看过再决定。' }
/** That is the view of whoever sent it, and it decides who hears of the change. */
const FINE_THEY_SAY = '对方认为以前的工作不用回头看，所以不会请用过它的同事再看。'
/** What ends with the same press, for the page: another rule of theirs that their own new one stands against, or what was planned for a later day. The person reads that one as well. `refs`: the rules that the press is for. */
export async function endsWith(ctx: Ctx, submission: string): Promise<{ refs: string; shown: Record<string, Json> } | undefined> {
  const x = await look(ctx, { submission }); if (!x) return undefined
  if (!x.against) { const { 现在用的: now, 原来打算换成: plan, 原来打算从哪天起: from } = x.preview; return plan === undefined ? undefined : { refs: '', shown: { ...(now ? { 现在用的: now } : {}), 原来打算换成: plan, 原来打算从哪天起: from! } } }
  const { 现在用的: now, 说明: note, 提醒: less, 同时停用: stops, 以前的工作: past } = x.preview; return { refs: x.against.ends.join(), shown: { 现在用的: now!, 说明: note!, ...(less ? { 提醒: less } : {}), 同时停用: stops!, 以前的工作: past! } }
}
/** The title of the rule of theirs that this proposal contradicts, where one answer of theirs settles both: of their own on its page, of a colleague's in the conversation. Nobody else is asked about that. */
export async function theirsToSettle(ctx: Ctx, submission: string): Promise<string | undefined> {
  const x = await proposed(ctx, submission, false, true); return x?.against && await keeps(ctx, x.against) ? plainTitle(x.against.v['title']) : undefined
}
/** Whether they look after it themselves. An owner may decide on it too, but then somebody else is asked as well. */
export const keeps = async (ctx: Ctx, { v }: Against): Promise<boolean> => !!await ctx.tx.one('SELECT 1 FROM assets WHERE org_id=app_org() AND asset_id=$1 AND maintainer_id=$2', [v['asset_id'], ctx.user.id])
/** The other answer, where it goes back to a colleague. */
const backWith = (s: Row): IfNo => ({ run: 'send_reply', input: { to: 'proposal', id: s['submission_id'], version: s['version'] as number, ...(s['purpose'] === 'change' ? { reason_code: 'other' } : {}) } })
/** The same for one that can only go back. Undefined: it is their own, or not for them to decide. */
export async function sendBack(ctx: Ctx, submission: string): Promise<IfNo | undefined> {
  const s = isKeeper(ctx) ? await ctx.tx.one(`SELECT submission_id, version, purpose FROM submissions WHERE org_id=app_org() AND submission_id=$1 AND status='submitted' AND audience='org' AND submitter_id<>$2`, [submission, ctx.user.id]) : undefined; return s && backWith(s)
}
/** What an agent needs to settle one of these in the conversation: the input, and what the person is told with its digest. */
export async function startInChat(ctx: Ctx, submission: string): Promise<{ input: Record<string, string>; digest: string; preview: Before['preview']; if_no?: IfNo; /** It contradicts a rule that they look after themselves. */ theirs?: boolean } | null> {
  const x = await look(ctx, { submission }); if (!x || x.page) return null
  // Of their own there is nobody to send it back to.
  const if_no = x.own ? undefined : backWith(x.s!)
  return { input: { submission_id: submission }, digest: digestNow(ctx, STEP, x), preview: x.preview, ...(if_no ? { if_no } : {}), ...(x.against ? { theirs: await keeps(ctx, x.against) } : {}) }
}

export interface IfNo { run: string; input: Record<string, string | number> }
interface Start extends Said { ref?: string; submission_id?: string }
const IN_USE = '同事现在就能用。它标为新方法，还没有经过验证。'
/** Where somebody put it in force before, perhaps the same person: what holds of it now, for whoever could have done that. Undefined: it still waits, or it is not for them. */
async function already(ctx: Ctx, i: Start): Promise<Obj | undefined> {
  const s = i.submission_id ? await ctx.tx.one(`SELECT asset_id||'@'||result_revision AS ref FROM submissions WHERE org_id=app_org() AND submission_id=$1 AND status='accepted' AND (submitter_id=$2 OR $3)`, [i.submission_id, ctx.user.id, isKeeper(ctx)]) : undefined, ref = s?.['ref'] as string | undefined ?? i.ref, at = ref ? parseRef(ref) : null
  const v = at && await assetVersion(ctx, at.id, at.revision, 'can_see').catch(() => undefined); if (!v || !['verified', 'suspended'].includes(v['status'])) return undefined
  if (v['status'] === 'suspended' || (await replacedAmong(ctx, [ref!])).size) return fail('CONFLICT', OVER)
  if (!v['first_use_at']) return fail('CONFLICT', '已批准。')
  const { usable, why } = await standsNow(ctx, ref!), confirmed = !!v['confirmed_by'], seen = confirmed ? confirmedAs(v['confirmed_by'] === v['author_id']) : v['proven_at'] ? PROVEN : undefined; if (!usable && (v['held_at'] || startsOn(ctx, v['kind'], v['payload']) === null)) return fail('CONFLICT', why!)
  return { ref, status: 'in_use', confirmed, ...(seen ? await inForce(ctx, ref!, seen) : { notice: IN_USE }) }
}
const pageOf = (i: Record<string, unknown>): string => (parseRef(String(i['ref'])) ? `version/${i['ref']}` : typeof i['submission_id'] === 'string' && /^\w{1,80}$/.test(i['submission_id']) ? `proposal/${i['submission_id']}` : '')
const start = defineOp<Start, unknown>({
  name: STEP, title: '把还在等的用起来', scope: 'org', write: true, sensitive: true, byYes: true, nothingDone: ['yes_in_chat'], page: pageOf,
  description: 'Use to put in use what still waits for an approval it does not need: an ordinary way of working, by its author or a keeper, or a fact, price or rule, by its maintainer, also a correction that a colleague sent. It is then marked as new, or as confirmed by that one person, not as approved. Give the ref of a version or the submission_id of a proposal. yes_in_chat: nothing is done yet; do as next says. Without that agreement of the person they press once on its page. Contracts, promises to customers and restricted content still need an approval.',
  input: input({ ref: REF, submission_id: { type: 'string', maxLength: 80 }, ...SAID }),
  handler: async (ctx, i) => {
    const no = async () => fail('PRECONDITION', i.submission_id && isKeeper(ctx) && await movedOn(ctx, i.submission_id) || '这份内容不能这样直接使用，仍然要先检查和批准。')
    if (!i.ref === !i.submission_id) return fail('INVALID', '请只写一项：版本或者提案。')
    const at = i.ref ? parseRef(i.ref) ?? notFound() : null, inChat = talks(ctx, i), page = doUrl(ctx.env, pageOf({ ...i }))
    if (inChat) await holdYes(ctx)
    await lockGraph(ctx)
    await refuseWhenPaused(ctx.tx, ctx.org.id)      // an owner may have done that while this waited
    if (at) await assetVersion(ctx, at.id, at.revision, 'can_see')
    const x = await look(ctx, at ?? { submission: i.submission_id! }, true); if (!x) return await already(ctx, i) ?? await no()
    const { s, confirmed, own, against } = x, stops = x.stops ?? (against && { ref: refOf(against.v), why: '' })
    // Only an agent whose person agreed to that gets here without a trusted session, see core/execute.ts.
    if (inChat && x.page) return fail('CONFIRMATION_REQUIRED', LOOK_THERE[x.page], { page })
    const asks = inChat && await askOrGoOn(ctx, STEP, i, x, page); if (asks) return asks
    const ref = s ? formatRef(s['asset_id'], (await startUse(ctx, s, confirmed))['result_revision']) : i.ref!
    if (!s) await startAccepted(ctx, at!.id, at!.revision, inChat)
    if (against) { await endAgainst(ctx, against.ends); await ctx.audit('conflict.resolved', ref) }
    else if (stops && await ctx.tx.one(`SELECT 1 FROM asset_versions WHERE org_id=app_org() AND asset_id=$1 AND revision=$2 AND status='verified' FOR UPDATE`, [s!['asset_id'], parseRef(stops.ref)!.revision])) await stopVersion(ctx, s!['asset_id'], parseRef(stops.ref)!.revision, 'wrong_content', { why: stops.why, past_work: stops.past_work, swapped: true })
    await tookPlace(ctx, parseRef(ref)!.id, parseRef(ref)!.revision)
    if (inChat) await noteYes(ctx, 'started', ref, against?.ends ?? (stops ? [stops.ref] : []))
    return { ref, status: 'in_use', confirmed, ...(confirmed ? await inForce(ctx, ref, confirmedAs(own)) : { notice: IN_USE }), ...(inChat ? { ...(stops ? { stopped: stops.ref } : {}), next: confirmed ? TAKE_BACK(against ? refOf(against.v) : await undoOf(ctx, ref)) : own ? '不想让同事再用它，本人随时说一声就行：用 suspend_version 停用它。' : STOP_THEIRS } : {}) }
  },
})
export const startOps: Op[] = [start]
