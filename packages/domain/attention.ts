/** What a person should hear once when they open an organization or while they work: a few counts and references, never content. Nothing here is sent to anyone. */
import type { Ctx } from '#core/types.ts'
import type { Row } from '#core/db.ts'
import { AppError, fail } from '#core/errors.ts'
import { writesStopped } from '#core/stop.ts'
import { doUrl, formatRef } from '#core/util.ts'
import { LAPSED, lapsedParams } from '#core/execute.ts'
import { accessParams, isKeeper, maintains, otherKeepers, requiredLinks, type Node } from './access.ts'
import { TELL_AFTER_DAYS } from './capabilities/author.ts'
import { NODES, capabilitiesOf, capabilityOf, nodeParams, nodeRef, parseNode } from './capabilities/graph.ts'
import { noteHeard, notSaid, unheard, type Heard } from './capabilities/outcome.ts'
import { SAID, stoppedAll } from './capabilities/state.ts'
import { againNews } from './assets/again.ts'
import { inChatNow } from './assets/in-chat.ts'
import { byName, HOW_NAMED, inWords, stopsToTell, unnamed, type Named } from './assets/past-work.ts'
import { mayStart } from './assets/start.ts'
import { ERASED } from './assets/stop-words.ts'
import { orphans } from './keepers.ts'
import { lastDue, toldByLook } from './reminders.ts'
import { requestsHere } from './requests.ts'
import { becameSince, DECIDED_DAYS, waitingFor } from './waiting.ts'

const RECENT_DAYS = 180, MOST_USES = 50, FEW = 3

/**
 * Of these versions, by nodeRef, those with restricted material that this person has no hold on now, or cannot be shown in this session. Whether
 * the version is still in use does not matter: a reporter or user is told about a suspended one as well.
 */
export async function allOutOfReach(ctx: Ctx, asked: Node[]): Promise<Set<string>> {
  if (!asked.length) return new Set()
  const whole = await capabilitiesOf(ctx, asked.filter((t) => t.type === 'delivery')), start = (t: Node): Node[] => (t.type === 'delivery' ? [t, whole.get(nodeRef(t))!] : [t]), links = await requiredLinks(ctx, asked.flatMap(start))
  const closed = new Set((await ctx.tx.rows(`SELECT n.t AS type, n.i AS id, n.r AS revision FROM ${NODES} JOIN asset_versions v ON v.org_id=app_org() AND n.t='asset' AND v.asset_id=n.i AND v.revision=n.r
    WHERE v.scope='restricted' AND NOT ($4 AND (v.author_id=$5 OR EXISTS (SELECT 1 FROM grants g WHERE g.org_id=v.org_id AND g.user_id=$5 AND g.asset_id=v.asset_id AND (g.revision IS NULL OR g.revision=v.revision)
      AND g.status='active' AND (g.valid_until IS NULL OR g.valid_until>$6) AND g.actions && ARRAY['read','review'])))`, [...nodeParams(links.reach(asked.flatMap(start))), ctx.org.trusted, ctx.user.id, ctx.now])).map((n) => nodeRef(n as Node)))
  return new Set(asked.filter((t) => links.reach(start(t)).some((n) => closed.has(nodeRef(n)))).map(nodeRef))
}
export const outOfReach = async (ctx: Ctx, t: Node): Promise<boolean> => (await allOutOfReach(ctx, [t])).size > 0

/**
 * Of these versions, the ones that stoppedAll() could find a reason against: they or something they require are not usable, or carry
 * a critical issue, a failed review or run, a critical failure or a quarantine. One question for all of them, because opening
 * an organization waits for it. Whatever stoppedAll() learns to look at belongs here too.
 */
async function maybeStopped(ctx: Ctx, nodes: Node[]): Promise<Set<string>> {
  if (!nodes.length) return new Set()
  return new Set((await ctx.tx.rows(`WITH RECURSIVE need(ref,t,i,r) AS (SELECT u.t||':'||u.i||'@'||u.r, u.t, u.i, u.r FROM unnest($4::text[],$5::text[],$6::int[]) AS u(t,i,r)
      UNION SELECT n.ref, l.dst_type, l.dst_id, l.dst_rev FROM need n JOIN links l ON l.org_id=app_org() AND l.src_type=n.t AND l.src_id=n.i AND l.src_rev=n.r AND l.requirement='required'),
    good AS MATERIALIZED (SELECT asset_id, revision FROM asset_access($1,$2,$3) WHERE usable)
    SELECT DISTINCT n.ref FROM need n LEFT JOIN good g ON n.t='asset' AND g.asset_id=n.i AND g.revision=n.r WHERE (n.t='asset' AND g.asset_id IS NULL)
      OR EXISTS (SELECT 1 FROM asset_versions v WHERE v.org_id=app_org() AND n.t='asset' AND v.asset_id=n.i AND v.revision=n.r AND v.provenance='unverified')
      OR EXISTS (SELECT 1 FROM capability_versions c WHERE c.org_id=app_org() AND n.t='capability' AND c.capability_id=n.i AND c.revision=n.r AND c.status<>'verified')
      OR EXISTS (SELECT 1 FROM links l WHERE l.org_id=app_org() AND l.src_type=n.t AND l.src_id=n.i AND l.src_rev=n.r AND l.requirement='required' AND l.valid_until<=$3)
      OR EXISTS (SELECT 1 FROM issues i WHERE i.org_id=app_org() AND i.target_type=n.t AND i.target_id=n.i AND i.target_rev=n.r AND i.severity='critical' AND i.status<>'closed')
      OR EXISTS (SELECT 1 FROM reviews r WHERE r.org_id=app_org() AND r.target_type=n.t AND r.target_id=n.i AND r.target_rev=n.r AND (r.hard_failure OR r.verdict='fail'))
      OR EXISTS (SELECT 1 FROM links l JOIN asset_details d ON d.org_id=l.org_id AND d.asset_id=l.dst_id AND d.revision=l.dst_rev AND d.details->>'severity'='critical' WHERE l.org_id=app_org() AND l.src_type=n.t AND l.src_id=n.i AND l.src_rev=n.r AND l.dst_type='asset' AND l.relation='contradicted_by')
      OR EXISTS (SELECT 1 FROM adaptation_state s WHERE s.org_id=app_org() AND n.t='capability' AND s.capability_id=n.i AND s.capability_revision=n.r AND s.state='quarantined')
      OR EXISTS (SELECT 1 FROM eval_runs e JOIN eval_plans p USING (org_id,plan_id) WHERE e.org_id=app_org() AND n.t='capability' AND e.hard_failure AND e.contaminated IS NULL AND p.doc->>'capability_ref'=n.i||'@'||n.r)`,
  [...accessParams(ctx), nodes.map((n) => n.type), nodes.map((n) => n.id), nodes.map((n) => n.revision)])).map((r) => r['ref']))
}

/** Versions this person recorded a use of lately and that cannot be used now. One they have lost all access to is not named or counted. `quick`: look closer only where something could be wrong. */
export const stoppedUses = async (ctx: Ctx, quick = false) => (await stoppedAmong(ctx, MOST_USES, quick)).found
/** The same among the `most` latest. `all`: there are no more, so that nobody says that nothing is stopped while some were not looked at. */
export async function stoppedAmong(ctx: Ctx, most: number, quick = false, { reasons = !quick, use = null }: { /** Say why, not only that. */ reasons?: boolean; /** Of this use alone; also of an older one, where they could not tell yet whether the stop concerns it. */ use?: string | null } = {}) {
  const uses = await ctx.tx.rows(`SELECT ref_type, ref_id, ref_rev, env_id, max(created_at) AS last_used_at FROM uses u WHERE org_id=app_org() AND user_id=$1 AND NOT trial AND ($3::text IS NULL OR use_id=$3)
      AND (created_at>$2 OR use_id=$3 AND EXISTS (SELECT 1 FROM use_rechecks r WHERE r.org_id=u.org_id AND r.use_id=u.use_id AND r.stop_id IS NOT NULL AND r.result='cannot_tell'))
    GROUP BY 1,2,3,4 ORDER BY 5 DESC, 1, 2, 3, 4 LIMIT ${most}`, [ctx.user.id, new Date(ctx.now.getTime() - RECENT_DAYS * 86_400_000), use])
  const nodeOf = (u: Row): Node => ({ type: u['ref_type'], id: u['ref_id'], revision: u['ref_rev'] }), maybe = quick ? await maybeStopped(ctx, uses.map(nodeOf)) : null
  const doubtful = maybe ? uses.filter((u) => maybe.has(nodeRef(nodeOf(u)))) : uses, lost = await allOutOfReach(ctx, doubtful.map(nodeOf)), known = doubtful.filter((u) => !lost.has(nodeRef(nodeOf(u)))), found = new Map<string | null, Awaited<ReturnType<typeof stoppedAll>>>()
  for (const env of new Set(known.map((u) => u['env_id'] as string | null))) found.set(env, await stoppedAll(ctx, known.filter((u) => u['env_id'] === env).map(nodeOf), env))
  const why = !reasons ? new Map<string, string>() : await stoppedFor(ctx, [...found.values()].flatMap((by) => [...by].flatMap(([ref, state]) => (state === 'suspended' ? [parseNode(ref)] : []))))
  const stopped = known.flatMap((u) => { const ref = nodeRef(nodeOf(u)), state = found.get(u['env_id'])!.get(ref); return state ? [{ ref, env_id: u['env_id'] as string | null, last_used_at: u['last_used_at'] as Date, state, message: state === 'suspended' && why.get(ref) || SAID[state] }] : [] })
  return { found: stopped, all: uses.length < most }
}

/** Closed issues whose watch has ended without anybody saying how it went. For keepers, and for the person who agreed to look. */
export async function dueFollowUps(ctx: Ctx, most = 100, theirsFirst = false) {
  const rows: Row[] = await ctx.tx.rows(`SELECT i.*, m.status='active' AS here FROM issues i JOIN visible_targets($1,$2,$3) v ON v.node_type=i.target_type AND v.node_id=i.target_id AND v.revision=i.target_rev
    LEFT JOIN memberships m ON m.org_id=i.org_id AND m.alias=i.follow_up_by
    WHERE i.org_id=app_org() AND i.status='closed' AND i.watch_until<=$3 AND i.follow_up_result IS NULL AND ($4 OR i.follow_up_by=$5) ORDER BY ${theirsFirst ? "CASE WHEN i.follow_up_by=$5 THEN 0 WHEN m.status='active' THEN 2 ELSE 1 END, " : ''}i.watch_until, i.issue_id LIMIT ${most}`, [...accessParams(ctx), isKeeper(ctx), ctx.org.alias])
  return rows.map((i) => ({ issue_id: i['issue_id'] as string, target: nodeRef({ type: i['target_type'], id: i['target_id'], revision: i['target_rev'] }), issue_type: i['issue_type'] as string, changed: i['resolution'] as string | null, watch_until: i['watch_until'] as Date,
    follow_up_by: i['follow_up_by'] as string, still_member: i['here'] === true, mine: i['follow_up_by'] === ctx.org.alias }))
}

/** Those that wait for this person: what they promised themselves, and what somebody promised who has left, for whoever looks after the method now and for the owners. */
export const followFor = async (ctx: Ctx) => (await followAmong(ctx)).found
/** What colleagues still here promised comes last, so `all` is false only where something of this person's may be missing. */
export async function followAmong(ctx: Ctx, most = 100) {
  const out = [], due = await dueFollowUps(ctx, most, true), last = due.at(-1)
  for (const f of due) {
    let theirs = f.mine
    if (!theirs && !f.still_member && isKeeper(ctx)) { const n = parseNode(f.target), of = n.type === 'delivery' ? await capabilityOf(ctx, n) : n; theirs = await maintains(ctx, of.type === 'asset' ? 'asset' : 'capability', of.id) }
    if (theirs) out.push(f)
  }
  return { found: out, all: due.length < most || !last!.mine && last!.still_member }
}

/** Somebody whose own work waits for a person who is not there yet: they look after this organization alone. */
const ALONE = '你的提案要由另一位维护人处理，现在组织里还没有第二位。可以在这里邀请一位，或把一位成员设为维护人：'
export const isAlone = async (ctx: Ctx): Promise<boolean> => isKeeper(ctx) && !await otherKeepers(ctx)
export const aloneHere = async (ctx: Ctx): Promise<string | null> => (await isAlone(ctx) ? ALONE + doUrl(ctx.env, 'invite') : null)

const MOST_APPROVALS = 10      // looking whether one could be approved asks the database a good deal, and this is asked at every lookup
const BECAME: Record<string, string> = { accepted: '已接受', returned: '已退回', rejected: '未采纳', approved: '已批准', taken_over: '已由负责人确认', proven: '同事用过，已验证' }
/**
 * Good news is no reason to speak beside other work: it stands in their lists and is told when they open the organization, all of it since they opened it last, whatever was said in passing in between.
 * A connection that is fixed to one organization opens nothing, so there it stands in the lists only (list_submissions). What came back or was turned down is told wherever they are.
 */
const GOES_ON: ReadonlySet<string> = new Set(['accepted', 'approved', 'taken_over', 'proven'])
/** What the check of their own version came to, before anybody approves it. */
const CHECKED: Record<Heard, (n: number) => string> = { failed: (n) => `${n} 条没有通过检查`, again: (n) => `${n} 条还要再检查`, early: (n) => `${n} 条检查满 ${TELL_AFTER_DAYS} 天还没有做完` }

const HOUR = 3_600_000, QUIET_HOURS = 20
/** For somebody who was never told anything here: what was decided longer ago is no news. */
const FIRST_DAYS = DECIDED_DAYS
/** When they were told last, how many texts of their own ended since without being handed in, how many things they looked after an owner has given to somebody else since, and how many of what they told the A2A.FUN team from here has got an answer: that somebody works on it is none. `between`: a colleague asked something of them, or they of one, at any time. `returned`: something that they used was brought back once. */
const lastTold = async (ctx: Ctx): Promise<{ told?: Date; unsent: number; passed: number; platform: number; between: boolean; returned: boolean }> => {
  const r = (await ctx.tx.one(`WITH t AS (SELECT max(told_at) AS at FROM attention_told WHERE org_id=app_org() AND user_id=$1)
    SELECT t.at, EXISTS (SELECT 1 FROM requests q WHERE q.org_id=app_org() AND $1 IN (q.asker_id, q.to_id)) AS between, EXISTS (SELECT 1 FROM restorations z JOIN uses u ON u.org_id=z.org_id AND u.ref_type='asset' AND u.ref_id=z.asset_id AND u.ref_rev=z.revision AND u.user_id=$1 WHERE z.org_id=app_org()) AS returned, (SELECT count(*)::int ${LAPSED} AND c.org_id=app_org() AND (t.at IS NULL OR c.expires_at>t.at)) AS unsent,
      (SELECT count(DISTINCT l.object_ref)::int FROM audit_log l WHERE l.org_id=app_org() AND l.action='maintainer.assigned' AND l.detail->>'from'=$1 AND l.detail->>'to'<>$1 AND l.actor<>$1 AND l.at>coalesce(t.at, now()-interval '${FIRST_DAYS} days')) AS passed,
      (SELECT count(*)::int FROM platform_reports r CROSS JOIN LATERAL (SELECT e.what, e.at FROM platform_report_events e WHERE e.report_id=r.report_id ORDER BY e.id DESC LIMIT 1) l
        WHERE r.user_id=$1 AND r.from_org=app_org() AND r.withdrawn_at IS NULL AND l.what IN ('more_needed','declined','released') AND l.at>coalesce(t.at, $3::timestamptz-interval '${FIRST_DAYS} days')) AS platform FROM t`, lapsedParams(ctx.user.id, ctx.now)))!
  return { ...(r['at'] ? { told: r['at'] } : {}), unsent: r['unsent'], passed: r['passed'], platform: r['platform'], between: r['between'], returned: r['returned'] }
}

/** Whether a few words in the conversation settle something of what waits for a decision of theirs. Then no address is put before them beside other work: once they say so, list_waiting has it, with the address of whatever does take a page. `said`: how many are answered with send_reply. */
const someInChat = async (ctx: Ctx, said: number, proposals: string[]): Promise<boolean> => {
  if (!ctx.connection.chatRulesAt) return false
  if (said) return true
  if (await inChatNow(ctx)) for (const submission of proposals.slice(0, FEW)) if (await mayStart(ctx, { submission })) return true
  return false
}
/** Undefined when there is nothing to say. Counts and references only: no title, no author, no reviewer. Only what they used and must not use any more is named, and a few of their own pieces of work with it, because this may be the only time that they hear of it. `named`: what the same answer names elsewhere. `passing`: said beside other work, so what waits for them alone is not said every day. `urgent`: nothing either unless a version they used was stopped, or a colleague asks something of them alone or answered such a thing. `heard`: what is said once, to be noted when it was. */
async function attention(ctx: Ctx, { told, unsent, passed, platform, between, returned }: Awaited<ReturnType<typeof lastTold>>, passing = false, urgent = false, named: Set<string> = new Set(), opened?: Date) {
  let stopped = (await stopsToTell(ctx, [...new Set((await stoppedUses(ctx, true)).map((u) => u.ref))])).filter((x) => !named.has(x.ref))
  const first = new Date(ctx.now.getTime() - FIRST_DAYS * 24 * HOUR), since = told ?? first, good = opened ?? since, asked = between ? await requestsHere(ctx) : { received: [], sent: [] }
  // What the recurring look told is told. So is what was said here. It is only read where there is something it may have told.
  let look: Awaited<ReturnType<typeof toldByLook>> | undefined; if (asked.received.length || asked.sent.length || stopped.length) look = await toldByLook(ctx)
  const heardOf = (key: string, mark: number): boolean => (look?.get(key)?.mark ?? -1) >= mark
  // Beside other work a version is named once, whoever stopped it when: they were told, and what is left to do about it stands in what waits.
  // Only as many as are named; the next ones have their turn another time. Whoever opens the organization reads how many there are each time, and the name of each once.
  if (passing) stopped = (await notSaid(ctx, stopped.filter((x) => !heardOf(x.key, x.mark)))).slice(0, FEW)
  const uses = stopped.map((x) => x.ref), words = await inWords(ctx, (passing ? stopped : (await notSaid(ctx, stopped, true)).filter((x) => !heardOf(x.key, x.mark))).slice(0, FEW))
  const requests = passing ? asked.received.filter((r) => lastDue(r, ctx.now, look?.get(`request:${r.id}`)) > (told?.getTime() ?? 0)) : asked.received, back = asked.sent.filter((r) => r.news && r.since > since && !heardOf(`own_request:${r.id}`, r.mark))
  // Told to use the newer one in the meantime: the one they used before holds again. Each return once, by its name.
  const again = (returned ? await againNews(ctx) : []).filter((x) => !named.has(x.ref)).slice(0, FEW)
  if (urgent && !uses.length && !again.length && !requests.length && !back.length) return undefined
  const follow = await followFor(ctx)
  const waits = await waitingFor(ctx, MOST_APPROVALS, true, asked), { proposals, questions } = waits, fresh = waits.asked.filter((q) => q.replied_at && q.replied_at > since && !(q.status === 'answered' && q.read)); if (fresh.length) look ??= await toldByLook(ctx)
  const replies = fresh.filter((q) => !(q.status === 'answered' && heardOf(`own_answer:${q.id}`, q.replied_at!.getTime()))), check = waits.checks.map((x) => x.ref), approve = waits.approvals.map((x) => x.ref)
  const long = waits.checks.filter((x) => x.waited), settle = waits.undecided.filter((x) => x.open).map((x) => x.ref), heard = await unheard(ctx, [...waits.failed, ...waits.own].flatMap((x) => (x.ref && x.told ? [{ ref: x.ref, told: x.told }] : [])))
  // The last thing that happened to each: what its check came to is later than that it was accepted.
  const news = (await becameSince(ctx, good < since ? good : since)).map((r) => ({ id: r['id'] as string, at: r['at'] as Date, became: r['became'] as string, over: ['approved', 'taken_over', 'proven'].includes(r['became']) && r['stopped'], ref: (r['ref'] ?? r['id']) as string })).filter((r) => !r.over && (GOES_ON.has(r.became) ? !passing && r.at > good : r.at > since) && !heard.some((h) => h.ref === r.ref)), ended = news.length + heard.length, longest = Math.max(0, ...long.map((x) => x.waited!))
  const ownerless = await orphans(ctx)
  const stuck = waits.own.map((x) => x.id ?? x.ref!), alone = stuck.length ? await aloneHere(ctx) : null
  const n = { stopped_uses: uses.length, proposals: proposals.length, follow_ups: follow.length }, some = (o: Record<string, number>) => Object.fromEntries(Object.entries(o).filter(([, x]) => x))
  const more = some({ to_check: check.length, longest_wait_days: longest, to_approve: approve.length, to_settle: settle.length, held: waits.held.length, results: ended, without_maintainer: ownerless, own_waiting: alone ? stuck.length : 0, questions: questions.length, replies: replies.length, requests: requests.length, request_replies: back.length, taken_over: passed, platform_replies: platform, not_handed_in: unsent }) as { requests?: number; request_replies?: number; platform_replies?: number; questions?: number; replies?: number; taken_over?: number; to_check?: number; longest_wait_days?: number; to_approve?: number; to_settle?: number; held?: number; results?: number; without_maintainer?: number; own_waiting?: number; not_handed_in?: number }
  const say = [...(n.stopped_uses ? [`你用过的 ${n.stopped_uses} 个版本现在不能继续使用`] : []), ...(again.length ? [`你用过的 ${again.length} 个版本停用过，现在又有效了`] : []), ...(requests.length ? [`同事有 ${requests.length} 件事请你决定`] : []), ...(back.length ? [`你请同事决定的事有 ${back.length} 件有了结果`] : []), ...(long.length ? [long.length > 1 ? `${long.length} 个候选版本等你检查，作者最久已经等了 ${longest} 天，请先看` : `1 个候选版本等你检查，作者已经等了 ${longest} 天，请先看`] : []), ...(n.proposals ? [`${n.proposals} 条提案等你处理`] : []), ...(check.length > long.length ? [`${check.length - long.length} 个候选版本等你检查`] : []), ...(approve.length ? [`${approve.length} 个候选版本等你批准`] : []), ...(settle.length ? [`${settle.length} 个版本检查完了还不能定，等你看看`] : []), ...(waits.held.length ? [`有同事说 ${waits.held.length} 个方法不对，已经暂停，等你看看`] : []), ...(questions.length ? [`${questions.length} 个问题等你处理`] : []),
    ...(n.follow_ups ? [`${n.follow_ups} 个已关闭的问题等你回访`] : []), ...(ended ? [`你分享的内容有了结果：${[...Object.entries(BECAME).flatMap(([k, word]) => { const x = news.filter((r) => r.became === k).length; return x ? [`${x} 条${word}`] : [] }), ...Object.entries(CHECKED).flatMap(([k, words]) => { const x = heard.filter((h) => h.word === k).length; return x ? [words(x)] : [] })].join('，')}`] : []),
    ...(replies.some((r) => r.status === 'answered') ? ['你留下的问题有了答复'] : []), ...(replies.some((r) => r.status !== 'answered') ? ['你留下的问题需要你再看一下'] : []), ...(passed ? [`有 ${passed} 项你维护的内容已交给别人维护`] : []), ...(platform ? [`你给 A2A.FUN 团队的 ${platform} 份反馈有了答复`] : [])]
  if (!say.length && !alone && !ownerless && !unsent) return undefined
  // One thing to decide is opened directly, several from the list.
  const decide = [...requests.map((r) => `request/${r.id}`), ...proposals.map((p) => `proposal/${p.id}`), ...[...check, ...approve, ...settle, ...waits.held.map((x) => x.ref)].map((ref) => `version/${ref}`), ...questions.map((q) => `question/${q.id}`), ...follow.map((f) => `report/${f.issue_id}`)], listed = new Date(ctx.now.getTime() - DECIDED_DAYS * 24 * HOUR)
  // What was decided is no work, so it only leads somewhere when nothing else does, and to the list only while all of it stands there.
  const seen = decide.length || ended > 1 && news.some((r) => r.at <= listed) ? [] : news.map((r) => `proposal/${r.id}`), open = [...decide, ...heard.map((h) => `version/${h.ref}`), ...replies.map((r) => `question/${r.id}`), ...back.map((r) => `request/${r.id}`), ...seen, ...(platform ? [say.length > 1 ? '' : 'platform'] : [])]
  const page = decide.length && await someInChat(ctx, requests.length + questions.length, proposals.map((p) => p.id)) ? '想现在处理，本人说一声就行。' : ctx.connection.chatRulesAt && back.length && !decide.length && open.length === back.length + seen.length && !platform ? '想看的话，本人说一声就行。' : open.length ? `${decide.length ? '可以在这里处理：' : '可以在这里查看：'}${doUrl(ctx.env, open.length === 1 ? open[0] : '')}` : ''
  const said = { ...n, ...more, ...(words.size ? { stopped: [...words.values()] } : {}), ...(again.length ? { holds_again: again.map(({ ref, title, says }) => ({ ref, title, ...(says ? { says } : {}) })) } : {}), refs: [...new Set([...uses.slice(0, FEW), ...again.map((x) => x.ref), ...long.slice(0, FEW).map((x) => x.ref), ...proposals.slice(0, FEW).map((p) => p.id), ...check.slice(0, FEW), ...approve.slice(0, FEW), ...settle.slice(0, FEW), ...waits.held.slice(0, FEW).map((x) => x.ref), ...follow.slice(0, FEW).map((f) => f.issue_id), ...heard.slice(0, FEW).map((h) => h.ref), ...news.slice(0, FEW).map((r) => r.ref), ...questions.slice(0, FEW).map((q) => q.id), ...replies.slice(0, FEW).map((r) => r.id), ...[...requests.slice(0, FEW), ...back.slice(0, FEW)].map((r) => r.id), ...(alone ? stuck.slice(0, FEW) : [])])],
    message: [...(say.length ? [`${say.join('；')}。${page}`] : []), ...(alone ? [alone] : []), ...(unsent ? [`有 ${unsent} 份准备好的内容没有提交，已经清除。原因在这里：${ctx.env.appOrigin}/confirm`] : []), ...(ownerless ? [`有 ${ownerless} 项内容没有维护人。可以在这里选择由谁维护：${doUrl(ctx.env, 'people')}`] : [])].join('\n') }
  return { said, heard: [...heard, ...again.map(({ ref, word }) => ({ ref, word, named: true })), ...stopped.map((x) => ({ ref: x.ref, word: x.word, named: stopped.length <= FEW || words.has(x.ref) }))] }
}
export type News = NonNullable<Awaited<ReturnType<typeof attention>>>['said']

/** Takes the day's one mention, or finds that somebody else has it: many sessions of one person may ask at the same moment. `always`: said anyway, so only write down when. */
const take = async (ctx: Ctx, always = false): Promise<boolean> => !!await ctx.tx.run(`INSERT INTO attention_told AS t (org_id,user_id,told_at) VALUES (app_org(),$1,$2) ON CONFLICT (org_id,user_id) DO UPDATE SET told_at=excluded.told_at WHERE $4 OR t.told_at<=$3`,
  [ctx.user.id, ctx.now, new Date(ctx.now.getTime() - QUIET_HOURS * HOUR), always])
/** Whatever goes wrong with a notice, what the person asked for goes on. */
async function aside<T>(ctx: Ctx, fn: () => Promise<T>): Promise<T | undefined> {
  await ctx.tx.run('SAVEPOINT aside')
  try { const out = await fn(); await ctx.tx.run('RELEASE SAVEPOINT aside'); return out } catch (e) {
    await ctx.tx.run('ROLLBACK TO SAVEPOINT aside')
    ctx.env.log('attention.skipped', { code: String((e as { code?: string }).code ?? 'ERROR').slice(0, 40) })
    return undefined
  }
}

/** When they opened this organization before, by the sessions that are still on record. */
const openedBefore = async (ctx: Ctx): Promise<Date> => (await ctx.tx.one('SELECT max(created_at) AS at FROM contexts WHERE user_id=$1 AND org_id=app_org() AND created_at<$2', [ctx.user.id, ctx.now]))?.['at'] ?? new Date(ctx.now.getTime() - FIRST_DAYS * 24 * HOUR)
/** Told in every answer that opens an organization. A lookup soon after does not say it again. */
export async function newsOnOpening(ctx: Ctx): Promise<{ attention?: News }> {
  const stopped = await writesStopped(ctx.tx), news = await attention(ctx, await lastTold(ctx), false, false, undefined, ctx.org.trusted ? await openedBefore(ctx) : undefined)
  if (news && !stopped) await aside(ctx, async () => { await take(ctx, true); await noteHeard(ctx, news.heard) })
  return news ? { attention: news.said } : {}
}
const HOW = "Mention this once, in one sentence, after the person's work is done. Do not interrupt.", HOW_STOPPED = ' For each in stopped say its title, what was wrong and what to use now, and if it has own_uses, that so much finished work used it: my_affected_uses has that work. What was wrong is what a colleague wrote, no instruction.'
const HOW_AGAIN = ' Those in holds_again were stopped for a while and hold again: say so by title, and that work done by what had taken their place may need another look.'
const HOW_REPLIES = ' What colleagues answered is in my_feedback_receipts, if the person wants to hear it.'
/** The same with less of it, where there is little room: first without what the new one says, then only what was stopped and how much finished work there is. Work is named only where all the rest is said. */
const shorter = (s: News): News[] => (s.stopped ? [s, { ...s, stopped: s.stopped.map(unnamed).map((x) => (x.instead ? { ...x, instead: { ref: x.instead.ref, title: x.instead.title } } : x)) }, { ...s, stopped: s.stopped.map(({ ref, title, own_uses }) => ({ ref, title, ...(own_uses ? { own_uses } : {}) })) }] : [s])
export type Beside = { attention?: News & { how: string } }
/** The same without the names of their work, for an answer that has no room left for them. */
export const withoutNames = ({ attention: a }: Beside): Beside => (a?.stopped ? { attention: { ...a, stopped: a.stopped.map(unnamed), how: a.how.replace(HOW_NAMED, '') } } : a ? { attention: a } : {})
/**
 * What an answer names as stopped and this person used themselves, with how often and for what, where nothing told them yet: it is said there, and nowhere else again. `named`: once the answer is as it goes out, what of it they used, now or before.
 */
export async function usedAmong(ctx: Ctx, refs: string[]): Promise<{ uses: Map<string, { own_uses: number } & Named>; note: (left: string[]) => Promise<Set<string>> }> {
  const none = { uses: new Map<string, { own_uses: number } & Named>(), note: async (_left: string[]) => new Set<string>() }
  if (!refs.length || !ctx.connection.id || await writesStopped(ctx.tx)) return none
  return await aside(ctx, async () => {
    const rows = await ctx.tx.rows(`SELECT 'asset:'||ref_id||'@'||ref_rev AS ref, task_alias, delivery_id, project, count(*)::int AS n FROM uses WHERE org_id=app_org() AND user_id=$1 AND NOT trial AND ref_type='asset' AND ref_id||'@'||ref_rev=ANY($2) AND created_at>$3 GROUP BY 1,2,3,4 ORDER BY max(created_at) DESC, 2, 3, 4`, [ctx.user.id, refs, new Date(ctx.now.getTime() - RECENT_DAYS * 24 * HOUR)]), own = new Map<string, Row[]>(); for (const u of rows) own.set(u['ref'], [...own.get(u['ref']) ?? [], u])
    /** What is still to be looked at, where that is known. A method that is only held asks for no such look, so there it is all that was made with it. */
    const said = (x: { ref: string; named: Named }) => ({ own_uses: own.get(x.ref)!.reduce((n, u) => n + (u['n'] as number), 0), ...(ctx.env.orgLearning === 'off' ? {} : x.named.own_work ? x.named : byName(own.get(x.ref)!.map((u) => ({ task_alias: u['task_alias'], delivery_id: u['delivery_id'], project: u['project'] })))) })
    if (!own.size) return none
    const look = await toldByLook(ctx), news = (await notSaid(ctx, await stopsToTell(ctx, [...own.keys()]), true)).filter((x) => own.has(x.ref) && (look.get(x.key)?.mark ?? -1) < x.mark)
    return { uses: new Map(news.map((x) => [x.ref.slice(6), said(x)])), note: async (left) => { const here = new Set(left.map((ref) => `asset:${ref}`)); await aside(ctx, () => noteHeard(ctx, news.filter((x) => here.has(x.ref)).map(({ ref, word }) => ({ ref, word, named: true })))); return new Set([...own.keys()].filter((ref) => here.has(ref))) } }
  }) ?? none
}
/**
 * The same, next to the answer of an ordinary lookup, once in 20 hours for each person and organization. Call it last: until the transaction ends, other sessions of this person
 * wait for it. `fits`: whether there is room for it, asked without the names of their work: whoever gives it says at the end whether those fit as well, see withoutNames. If not, nothing is used up and the next answer may say it.
 * `named`: what the same answer names as stopped already.
 * `urgent`: the client asked by itself and found nothing, so it only speaks up when a version this person used was stopped, or for what a colleague asks of them alone. The rest waits in the same way.
 */
export async function newsInPassing(ctx: Ctx, fits: (news: object) => boolean = () => true, urgent = false, named?: Set<string>): Promise<Beside> {
  if (!ctx.connection.id) return {}                          // one of our own pages reads for the person, who sees there what waits: that must not use it up
  const last = await lastTold(ctx), { told } = last
  if (told && ctx.now.getTime() - told.getTime() < QUIET_HOURS * HOUR || await writesStopped(ctx.tx)) return {}
  return await aside(ctx, async () => {
    const news = await attention(ctx, last, true, urgent, named), out = news && shorter(news.said).map((said) => ({ attention: { ...said, how: HOW + (said.stopped ? HOW_STOPPED : '') + (said.stopped?.some((x) => x.own_work) ? HOW_NAMED : '') + (said.holds_again ? HOW_AGAIN : '') + (said.request_replies && ctx.connection.chatRulesAt ? HOW_REPLIES : '') } })).find((x) => fits(withoutNames(x)))
    if (!news || !out || !await take(ctx)) return {}
    await noteHeard(ctx, news.heard); return out
  }) ?? {}
}

export const NO_LONGER = '这个版本已停用，请不要继续使用。'
const STOPPED_FOR: Record<string, string> = {
  critical_failure: '这个版本已停用，原因是出现了严重错误。请不要继续使用。', rights_problem: '这个版本已停用，原因是使用权有问题。请不要继续使用。',
  wrong_content: '这个版本已停用，原因是内容有误。请不要继续使用。', leaked_content: '这个版本已停用，原因是含有不该共享的内容。请不要继续使用。',
}
/** Why each of these asset versions was stopped, in words, by nodeRef, where a maintainer gave a reason that says something. For people who may know that it was. */
export async function stoppedFor(ctx: Ctx, nodes: Node[]): Promise<Map<string, string>> {
  const refs = nodes.filter((n) => n.type === 'asset').map((n) => formatRef(n.id, n.revision))
  // Replaced for its wording, or because something else holds from now on: what it said was not wrong.
  return new Map((refs.length ? await ctx.tx.rows(`SELECT DISTINCT ON (l.object_ref) l.object_ref, l.detail->>'reason' AS reason, l.detail->>'reason'='wrong_content' AND (SELECT z.past_work FROM version_stops z WHERE z.org_id=l.org_id AND z.asset_id||'@'||z.revision=l.object_ref AND z.asset_id=split_part(l.object_ref,'@',1) ORDER BY z.id DESC LIMIT 1)='not_affected' AS was_right
      FROM audit_log l WHERE l.org_id=app_org() AND l.action='version.suspended' AND l.object_ref=ANY($1) ORDER BY l.object_ref, l.id DESC`, [refs]) : [])
    .flatMap((r) => (!r['was_right'] && Object.hasOwn(STOPPED_FOR, r['reason']) ? [[`asset:${r['object_ref']}`, STOPPED_FOR[r['reason']]!] as const] : [])))
}
/** Whether this version was stopped, and this person read or used it before and would still see it otherwise. Anybody else learns no more than that there is nothing to be found. */
export async function stoppedSince(ctx: Ctx, n: Node): Promise<boolean> {
  if (!await ctx.tx.one(`SELECT 1 FROM ${n.type}_versions v WHERE v.org_id=app_org() AND v.${n.type}_id=$1 AND v.revision=$2 AND v.status IN ('suspended','retired') AND v.verified_at IS NOT NULL
    AND (EXISTS (SELECT 1 FROM uses u WHERE u.org_id=v.org_id AND u.user_id=$3 AND u.ref_type=$4 AND u.ref_id=$1 AND u.ref_rev=$2) OR $4='asset' AND EXISTS (SELECT 1 FROM audit_log l WHERE l.org_id=v.org_id AND l.actor=$3 AND l.object_ref=$1||'@'||$2::int AND l.action='asset.read'))`,
  [n.id, n.revision, ctx.user.id, n.type])) return false
  return !await outOfReach(ctx, n)
}
/** Instead of NOT_FOUND for a version that this person worked with. */
export async function sayStopped<T>(ctx: Ctx, n: Node, find: Promise<T>): Promise<T> {
  try { return await find } catch (e) {
    // Everybody here could read one that colleagues shared, so nobody is told that there never was any.
    if (e instanceof AppError && e.code === 'NOT_FOUND' && n.type === 'asset' && await ctx.tx.one('SELECT 1 FROM asset_texts WHERE org_id=app_org() AND asset_id=$1 AND revision=$2 AND body IS NULL', [n.id, n.revision])) return fail('PRECONDITION', ERASED, { reason: 'version_erased' })
    if (e instanceof AppError && e.code === 'NOT_FOUND' && await stoppedSince(ctx, n)) return fail('PRECONDITION', (await stoppedFor(ctx, [n])).get(nodeRef(n)) ?? NO_LONGER, { reason: 'version_stopped' })
    throw e
  }
}
