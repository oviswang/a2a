/**
 * What clients see of the operations. A Companion works from the full list. Every other connection gets the everyday tools and three
 * helpers that find and run the rest: many clients send every listed tool to the model with each message.
 */
import type { Tool } from '@modelcontextprotocol/sdk/types.js'
import type { Op } from '#core/types.ts'
import { validate } from '#core/execute.ts'
import { fail } from '#core/errors.ts'
import { canFillIn, doUrl, insteadOf, forThePerson, manageUrl, oneOrg, PREPARED_STEP, SEND_REPLY, UNTRUSTED } from '#core/util.ts'
import { promised, tell } from './answers.ts'
import { MESSAGES } from './messages.ts'
import { TOO_DEEP, tooDeep } from './respond.ts'
import { englishTitle, titleOf } from './tool-titles.ts'

const INTENT = { type: 'string', maxLength: 100, description: 'Only after the person approved on confirm_url: the intent_id returned by the first call. The stored content counts, whatever else is sent.' }
const KEY = { type: 'string', minLength: 1, maxLength: 200, description: 'A new random value each time. After a lost reply send the same again.' }

/** The result envelope, shared by MCP and OpenAPI. */
export function resultSchema(op: Op): Record<string, unknown> {
  if (!op.output) throw new Error(`${op.name}: no output schema`)
  return { type: 'object', required: ['data', 'request_id'], properties: { data: promised(op.output), request_id: { type: 'string' }, next_cursor: { type: 'string', description: 'Send it as cursor for the next page. Missing on the last one.' } } }
}

// Clients check structured errors against the same schema, so it has to describe both outcomes.
const ERROR = { code: { type: 'string' }, message: { type: 'string' }, retryable: { type: 'boolean' }, details: { type: 'object' } }

/** Where a yes in the conversation does for a part of it. */
const FIRST = "Often needs the person's yes: the first call then only returns a preview, with yes_in_chat or confirm_url."
export function toolFor(op: Op): Tool {
  const properties = (op.input['properties'] ?? {}) as Record<string, unknown>
  for (const k of [...(op.confirm ? ['intent_id'] : []), ...(op.write ? ['idempotency_key'] : [])]) if (k in properties) throw new Error(`${op.name}: input must not define ${k}`)
  return {
    name: op.name, title: titleOf(op),
    // Where the person's yes comes along with the first call, only somebody who did not agree to that gets a page, and the answer says so.
    description: !op.confirm || (op.input['required'] as string[] | undefined)?.includes('person_said_yes') ? op.description : op.nothingDone?.includes('yes_in_chat') && op.confirmSometimes ? `${op.description} ${FIRST}` : op.confirmSometimes ? `${op.description} Often needs the person's approval: the first call then only returns a preview and confirm_url.` : `${op.description} Needs the person's approval: the first call only returns a preview and confirm_url.`,
    inputSchema: { ...op.input, type: 'object', properties: { ...properties, ...(op.confirm ? { intent_id: INTENT } : {}), ...(op.write && !op.repeatable ? { idempotency_key: KEY } : {}) },
      ...(op.write && !op.repeatable ? { required: [...(op.input['required'] as string[] | undefined ?? []), 'idempotency_key'] } : {}) } as Tool['inputSchema'],
    outputSchema: { type: 'object', required: ['request_id'], properties: { ...resultSchema(op)['properties'] as object, ...ERROR } } as Tool['outputSchema'],
    // Told from what it does, not from who approves it. Every write needs a key or sets one state, so sent again as it was it does nothing more. It reaches nothing but the organization itself.
    annotations: { title: titleOf(op), readOnlyHint: !op.write, destructiveHint: op.effect === 'changes' || op.effect === 'removes', idempotentHint: true, openWorldHint: false },
    // Lets the Companion decide what it must show the person itself before anything leaves the machine.
    _meta: { 'a2a/confirm': !op.confirm ? 'never' : op.confirmSometimes ? 'sometimes' : 'always', 'a2a/write': op.write },
  }
}

export const EVERYDAY = ['suggest_assets', 'search_assets', 'get_version', 'report_use', 'give_feedback', 'prepare_share', 'keep_document', 'commit_share', 'cancel_share',
  'list_waiting', 'list_submissions', 'whoami', 'list_invites', 'stop_automatic_lookup'] as const
/** What these say besides while whole tables and long texts can be kept, each in the place of what it says otherwise; words-to-agents.test.ts holds that it is found there. */
export const WITH_DOCUMENTS: Record<string, [was: string, is: string]> = {
  prepare_share: [' Another kind: call it', ' Whole tables and long texts: keep_document. Another kind: call it'],
  get_version: ['which method of which organization you use. Before', 'which method of which organization you use. A table or long text comes whole, as it is now: work from it, not from an older file, and it needs no report_use. Before'],
  prepare_step: [', export the organization\'s content or close the organization.', ', export the organization\'s content, close the organization, or erase for good a table or text that colleagues share (erase_document: ref).'],
  suggest_assets: [' omitted names more that fits. With titles, do as its how says. narrow_by too.', ' documents: tables and long texts kept here, the current ones. With titles, do as its how says.'],
}
/** Loaded at once by clients that otherwise show the model only names. Only where the agent is meant to look things up by itself. */
const AT_ONCE: ReadonlySet<string> = new Set(['suggest_assets', 'get_version', 'report_use', ...(process.env['A2A_TRIAL_KEEP_AT_ONCE'] === 'on' ? ['keep_document'] : [])])      // the last one only for a trial: afterwards it goes or stays without the variable
/** Not for the helpers. The first belong to sessions of the Companion: any other connection has one organization for good. The last sends a text that the Companion shows the person first. */
const SESSIONS: ReadonlySet<string> = new Set(['select_org', 'context_status', 'close_context']), COMPANION_ONLY: ReadonlySet<string> = new Set([...SESSIONS, 'discover_candidates'])
/** An input as the everyday list shows it: without what tells a model nothing, and without `origin`, which only a Companion can truthfully fill in. What is accepted stays the same: execute() goes by op.input. */
const plain = (input: Tool['inputSchema']): Tool['inputSchema'] => JSON.parse(JSON.stringify({ ...input, properties: { ...input.properties, origin: undefined } }, (k, v) => ((k === 'minLength' && v === 1) || (k === 'required' && !v.length) ? undefined : v)))
const WHERE = MESSAGES[UNTRUSTED]!

export { COMPANION_NAME, isCompanion } from '#core/util.ts'

const helper = (name: string, title: string, reads: boolean, description: string, properties: Record<string, unknown>, required: string[] = []): Tool => ({
  name, title, description, inputSchema: { type: 'object', additionalProperties: false, properties, required } as Tool['inputSchema'],
  annotations: { title, readOnlyHint: reads, destructiveHint: !reads, idempotentHint: true, openWorldHint: false }, _meta: { 'a2a/confirm': reads ? 'never' : 'sometimes', 'a2a/write': !reads },
})
/** Neither listed nor found while KEEP_DOCUMENTS is off. Called by name all the same, the first says that it is off. What is there can still be erased, as it can still be read: by name, and on its page. */
const DOCUMENTS: ReadonlySet<string> = new Set(['keep_document', 'erase_document'])
/** What an answer may hold of them, and not told either then: the one that is read, and those found with what to do with them. */
const OF_THEM: Record<string, readonly string[]> = { document: ['document'], documents: ['documents', 'more_documents', 'how'] }
/** Nor does what an answer may hold speak of them then, nor the step that an agent can fill in. Filled in all the same, it is taken. */
const unnamed = (t: Tool): Tool => {
  const { step, ref: _r, ...others } = (t.inputSchema.properties ?? {}) as { step?: { enum?: string[] }; ref?: unknown }
  if (t.name === PREPARED_STEP) return { ...t, inputSchema: { ...t.inputSchema, properties: { step: { ...step, enum: step!.enum!.filter((x) => !DOCUMENTS.has(x)) }, ...others } } }
  const data = t.outputSchema?.properties?.['data'] as { properties?: Record<string, unknown> } | undefined, out = Object.entries(OF_THEM).flatMap(([k, all]) => (data?.properties?.[k] ? all : []))
  return !out.length ? t : { ...t, outputSchema: { ...t.outputSchema!, properties: { ...t.outputSchema!.properties, data: { ...data, properties: Object.fromEntries(Object.entries(data!.properties!).filter(([k]) => !out.includes(k))) } } } }
}
/** Not said while ORG_LEARNING is off, because find_tools does not lead there then. */
const QUESTION = 'a question to leave for the maintainers, '
/** Not said unless PLATFORM_FEEDBACK is on, for the same reason. */
const TEAM = 'something to tell the A2A.FUN team, '
const helpers = (origin: string): Tool[] => {
  const which = (more = '') => ({ tool: { type: 'string', minLength: 1, maxLength: 60, description: 'The exact name, as find_tools gives it.' }, arguments_json: { type: 'string', description: `Its arguments as one JSON object in a string, following input_schema from find_tools${more}. Leave out if it takes none.` } })
  return [
    helper('find_tools', 'Find other operations / 查找其他操作', true, `Call this when the person wants something from A2A.FUN that no listed tool does, such as members, invitations, creating or leaving an organization, ${QUESTION}${TEAM}connected clients, reviews, known issues, licenses, downloads, business results or exports, or when a text names an operation that is not listed. Returns the best matches with their input schemas, and the names of all others. Then call run_read_tool or run_change_tool, as run_with says. It says nothing about the organization.`,
      { query: { type: 'string', maxLength: 200, description: 'A few English or Chinese words, or the exact name of one operation.' } }),
    helper('run_read_tool', 'Run a query / 执行一项查询', true, `Runs one operation that only reads, named by find_tools. All operations are also described at ${origin}/v1/openapi.json.`, which(), ['tool']),
    helper('run_change_tool', 'Make a change / 执行一项更改', false, "Runs one operation that changes something, named by find_tools. Only for what the person asked for. Some need the person's yes: the first call then only returns a preview. Do as next says.", which(', idempotency_key and intent_id included'), ['tool']),
  ]
}

/** Nothing but a refusal while the service allows no real evaluation, and what closes a run that was open before. */
const STARTS_A_RUN: ReadonlySet<string> = new Set(['request_adaptation_eval', 'reserve_eval_run']), CLOSES_A_RUN: ReadonlySet<string> = new Set(['record_eval_run', 'reconcile_eval_cost'])
/** Everyday words that lead to an operation although neither its name nor its title has them. */
const ALSO: Record<string, string> = { suspend_version: 'go back undo earlier version again / 改回去 改回来 用回 换回 恢复旧版本 恢复原来的 说错了 撤销更改', start_use: 'accept the correction put it in force / 同意更正 同事的更正 采纳 更正 生效', resolve_conflict: 'two rules contradict which one holds stays / 两条规定 矛盾 留哪一条 以哪个为准', prepare_approval: 'approve review / 批准 审核 检查 批准这个 批准这份 检查这份', send_reply: 'answer reply send back request colleague / 答复同事 回答同事 回复同事 追问 退回 拒绝提案 清除问题', ask_colleague: 'colleague promise provide decide / 问同事 请同事 同事答应 同事决定', my_feedback_receipts: 'my question / 我的问题 问题的答复', my_affected_uses: 'my finished work old version / 以前的工作 做完的工作 要不要重做 回头看', undo_return: 'undo take back / 收回退回', weekly_summary: 'week weekly what is new what helped digest / 这周 本周 每周 一周 小结 周报 新方法', resume_held_version: 'held paused resume continue / 暂停 继续 恢复使用', list_connections: 'which agents / 智能体 我的智能体', send_platform_feedback: 'a2a.fun itself bug complaint wish suggestion security / 平台 故障 建议 意见 安全问题', set_org_controls: 'look up automatic lookup looking auto / 自动查找 自己查找', revoke_connection: 'disconnect unlink remove agent end connection / 断开连接 取消连接 移除智能体' }
/**
 * What goes to the A2A.FUN team leads out of the organization, which has a team, reports and issues of its own. `itself`: the words speak to the A2A.FUN team or of a fault of A2A.FUN, so its operations are compared with
 * all others. `named`: they name A2A.FUN and something that may be meant for it, so the best of its operations stands after the three answers and takes no place from them. Anything else does not lead there.
 */
const forA2A = (o: Op): boolean => o.name.endsWith('_platform_feedback'), joined = (...parts: RegExp[]): RegExp => new RegExp(parts.map((p) => p.source).join(''), 'i')
const NAMED = /(?:a2a(?:[.\s-]*fun|(?![.\s-]*fun))|platform|平台)/i, TO = joined(/(?:the\s+)?/, NAMED, /(?!\s+team\s+members?\b|\s*(?:团队)?(?:成员|上|里|内|中))/)
const ITSELF = [joined(/\b(?:tell|told|contact|inform|write\s+to|report\s+to)\s+/, TO), joined(/\b(?:feedback|bug|fault|problem|hole|complain\w*|suggestion|idea|wish)\s+(?:to|in|with|about|for)\s+/, TO, /\s*(?:team\b|$|[,.;:!?])/), joined(/\b(?:people|makers|developers)\s+(?:behind|of)\s+/, TO),
  joined(/(?:告诉|联系|投诉)\s*/, TO), joined(/(?:给|向|跟|对)\s*/, TO, /\s*(?:团队)?\s*(?:$|[，。！？,.!?]|提(?!交|供)|说|讲|写信|投诉|(?:的)?反馈|报(?:障|错|告.*(?:故障|问题|漏洞)))/), joined(NAMED, /\s*(?:有|出)(?:了|个|一个)*\s*(?:故障|问题|漏洞|错)/)]
const OUR_TEAM = /member|invit|permission|\bleave\b|\badd\b|remov|\b(?:my|our)\b|成员|邀请|权限|退出|移出|加入|哪些人/i
const toA2A = (query: string): 'itself' | 'named' | null => (ITSELF.some((x) => x.test(query)) ? 'itself' : NAMED.test(query) && (/feedback|report|bug|fault|problem|issue|broken|error|complain|suggest|idea|wish|secur|vulnerab|not work|反馈|故障|问题|建议|意见|投诉|想法|漏洞|安全|出错|报错/i.test(query) || /team|团队/i.test(query) && !OUR_TEAM.test(query)) ? 'named' : null)
/** Words as they are compared: the first five letters, so that invite finds invitation, and Chinese in pairs of characters. */
const words = (s: string): Set<string> => new Set((s.toLowerCase().match(/\p{Script=Han}+|[^\P{L}\p{Script=Han}]+/gu) ?? []).flatMap((x) =>
  !/\p{Script=Han}/u.test(x) ? [x.slice(0, 5)] : x.length < 3 ? [x] : Array.from({ length: x.length - 1 }, (_, i) => x.slice(i, i + 2))))
const BEST = 3
/** Rarely needed, and named by the answers that lead to them. */
const LEFT = new Set(['get_capability', 'check_workflow', 'record_checkpoint'])
/** Asked in their own words what waits for them. That tool is on the list already, but not every client shows its model the whole list, and the best of the others would lead to deciding something at once. */
const WAITS = /等我(?!们)|(?:需要|要|该)我(?!们)|待办|待处理|待我|\b(?:waits?|waiting)\b.*\b(?:me|my)\b|\bmy (?:inbox|to-?dos?|tasks)\b|\b(?:i|me) (?:have |need )?to (?:decide|do|approve|review)\b/i

export function toolbox(given: readonly Op[], origin: string, /** env.keepDocuments */ documents = false) {
  const ops = !documents ? given : given.map((o) => { const [was, is] = WITH_DOCUMENTS[o.name] ?? ['', '']; return { ...o, description: o.description.replace(was, () => is) } })
  const listed = new Map(ops.filter((o) => !o.httpOnly).map((o) => [o.name, o])), shownHere = (o: Op) => documents || !DOCUMENTS.has(o.name), shape = (o: Op): Tool => (documents ? toolFor(o) : unnamed(toolFor(o))), full = [...listed.values()].filter(shownHere).map(shape), extra = helpers(origin)
  /** The same for every person and organization, so that a client may keep it. Answers are described in openapi.json: no model was seen to get output schemas. */
  const short: Tool[] = [...EVERYDAY.flatMap((n) => {
    const op = listed.get(n); if (!op || !shownHere(op)) return []
    const { outputSchema: _, ...t } = toolFor(op); t.inputSchema = plain(t.inputSchema)
    return [t]
  }), ...extra]
  const atOnce = (tools: Tool[]) => tools.map((t) => (AT_ONCE.has(t.name) ? { ...t, _meta: { ...t._meta, 'anthropic/alwaysLoad': true } } : t)), usual = { short, full }, looking = { short: atOnce(short), full: atOnce(full) }
  // Those with `byYes` run here as well, where the person agreed to that. Where they did not, the refusal brings the address of their page.
  const elsewhere = (o: Op) => !!o.sensitive && !o.byYes || COMPANION_ONLY.has(o.name), runWith = (o: Op) => (o.write ? 'run_change_tool' : 'run_read_tool')
  // Those that were on the list before are found by their names: their descriptions speak of everything around them.
  // PREPARED_STEP is found by what it fills in, whose answers bring it along, and answering a request by send_reply. Their own words would only stand before those.
  const rest = [...listed.values()].filter((o) => !(EVERYDAY as readonly string[]).includes(o.name)).map((op) => ([PREPARED_STEP, 'answer_request'].includes(op.name) ? { op, verb: words(''), heading: words(''), use: words(''), text: words('') } : [SEND_REPLY, 'ask_colleague'].includes(op.name) ? { op, verb: words(op.name === SEND_REPLY ? '' : 'colleague'), heading: words(ALSO[op.name]!), use: words(''), text: words('') } : LEFT.has(op.name) ? { op, verb: words(op.name.split('_')[0]!), heading: words(`${op.name} ${titleOf(op)} ${ALSO[op.name] ?? ''}`), use: words(''), text: words('') } : { op, verb: words(op.name.split('_')[0]!.replace(/^my$/, '')), heading: words(`${op.name} ${titleOf(op)} ${ALSO[op.name] ?? ''}`), use: words(op.description.split('. ')[0]!), text: words(op.description) }))
  /** The verb of its name counts more, so that inviting comes before the three other things done with an invitation. Rare words count more too, so that "which of my" says little. */
  const weight = (word: string, among: typeof rest) => { const n = among.filter((o) => o.heading.has(word) || o.text.has(word)).length; return n ? Math.log(1 + among.length / n) : 0 }
  const itself = forThePerson(doUrl({ appOrigin: origin })).en, byPerson = (o: Op) => !!o.sensitive && !o.byYes && o.page?.({}) !== undefined
  /** Where the Companion is not what it takes, or only for a part of it: named among the rest, because running it says the same. */
  const instead: Record<string, string> = { ...Object.fromEntries([...SESSIONS].map((n) => [n, tell(oneOrg({ appOrigin: origin }))!])), set_org_controls: `The person switches automatic lookup on or off for their own agents at ${manageUrl({ appOrigin: origin })} . To stop it, stop_automatic_lookup does the same. An owner allows or stops automatic lookup for the members at ${manageUrl({ appOrigin: origin })} . For the other switches: ${WHERE}` }
  const filling = listed.get(PREPARED_STEP), filler = filling && { name: PREPARED_STEP, run_with: 'run_change_tool', input_schema: plain(shape(filling).inputSchema) }
  const show = (op: Op) => (Object.hasOwn(instead, op.name) ? { name: op.name, title: englishTitle(op), where: instead[op.name] } : byPerson(op) ? { name: op.name, title: englishTitle(op), ...(canFillIn(op.name) ? { fill_in_with: filler } : {}), where: ((url: string) => insteadOf(op.name, url))(doUrl({ appOrigin: origin }, op.page!({}))).en } : elsewhere(op) ? { name: op.name, title: englishTitle(op), where: WHERE } : { name: op.name, run_with: runWith(op), description: toolFor(op).description, input_schema: shape(op).inputSchema })

  const check = (name: string, args: Record<string, unknown>): void => {
    const problems = validate(extra.find((t) => t.name === name)!.inputSchema as Record<string, unknown>, args)
    if (problems.length) fail('INVALID', '输入格式不正确。', { problems })
  }

  return {
    full, short, list: (which: 'short' | 'full', auto: boolean, learning = true, evaluation = true, platform = true): Tool[] => { const all = (auto ? looking : usual)[which], tools = evaluation ? all : all.filter((t) => !STARTS_A_RUN.has(t.name)); return learning && platform ? tools : tools.map((t) => (t.name === 'find_tools' ? { ...t, description: t.description!.replace(learning ? '' : QUESTION, '').replace(platform ? '' : TEAM, '') } : t)) }, get: (name: string) => listed.get(name), helps: (name: string) => extra.some((t) => t.name === name),
    /** `learning` is false while ORG_LEARNING is off: then nothing leads to what is new work of it altogether. `evaluation` is false while the limits for real evaluations are 0: then only the exact name leads to them. `platform` is false unless PLATFORM_FEEDBACK is on: then nothing leads to sending, and only the exact name to the rest of it. */
    find(args: Record<string, unknown>, learning = true, evaluation = true, platform = true) {
      check('find_tools', args)
      const query = String(args['query'] ?? '').trim(), open = (o: Op) => shownHere(o) && (learning || o.orgLearning !== true) && (platform || o.name !== 'send_platform_feedback'), exact = listed.get(query), here = rest.filter((o) => open(o.op) && (evaluation || !STARTS_A_RUN.has(o.op.name) && !CLOSES_A_RUN.has(o.op.name)))
      if (exact && open(exact)) return { matches: [show(exact)] }
      const meant = platform ? toA2A(query) : null, own = rest.filter((o) => !forA2A(o.op)), asked = [...words(query)]
      const bestOf = (from: typeof rest, among: typeof rest, most: number): Op[] => {
        const weights = asked.map((w) => [w, weight(w, among)] as const), score = (o: typeof rest[number]) => weights.reduce((n, [w, x]) => n + x * ((o.verb.has(w) ? 2 : 0) + (o.heading.has(w) ? 3 : 0) + (o.use.has(w) ? 1 : 0) + (o.text.has(w) ? 1 : 0)), 0)
        return from.map((o) => [score(o), o.op] as const).filter(([n]) => n > 0).sort((a, b) => b[0] - a[0]).slice(0, most).map(([, op]) => op)
      }
      const best = meant === 'itself' ? bestOf(here, rest, BEST) : [...bestOf(here.filter((o) => own.includes(o)), own, BEST), ...(meant ? bestOf(here.filter((o) => forA2A(o.op)), rest, 1) : [])]
      const waits = listed.get('list_waiting'); if (waits && WAITS.test(query)) best.splice(0, best.length, waits, ...best.slice(0, BEST - 1))
      const others = here.map((o) => o.op).filter((o) => !best.includes(o))
      return { matches: best.map(show), others: others.filter((o) => !elsewhere(o) || Object.hasOwn(instead, o.name)).map((o) => ({ name: o.name, title: englishTitle(o) })), done_by_the_person: { where: itself, tools: others.filter(byPerson).map((o) => o.name) }, not_on_this_connection: { where: WHERE, tools: others.filter((o) => elsewhere(o) && !byPerson(o) && !Object.hasOwn(instead, o.name)).map((o) => o.name) } }
    },
    /** The operation and its arguments inside a call of run_read_tool or run_change_tool. */
    inside(name: string, args: Record<string, unknown>): { op: Op; args: Record<string, unknown> } {
      check(name, args)
      const op = listed.get(String(args['tool']))
      if (!op) return fail('NOT_FOUND', '没有这个操作。请先用 find_tools 查找。')
      if (SESSIONS.has(op.name)) return fail('NEW_SESSION_REQUIRED', oneOrg({ appOrigin: origin }))
      if (COMPANION_ONLY.has(op.name)) return fail('UNTRUSTED_SESSION', UNTRUSTED)
      if (runWith(op) !== name) return fail('INVALID', `请改用 ${runWith(op)}。`)
      const given = parsed(args['arguments_json'])
      if (!given || typeof given !== 'object' || Array.isArray(given)) return fail('INVALID', 'arguments_json 必须是一个 JSON 对象。')
      if (tooDeep(given)) return fail('INVALID', TOO_DEEP)
      return { op, args: given as Record<string, unknown> }
    },
  }
}
export type Toolbox = ReturnType<typeof toolbox>
function parsed(json: unknown): unknown { try { return JSON.parse(String(json ?? '{}')) } catch { return undefined } }
