/** What each service operation needs from the person before it may leave this machine. */
const PERSONAL = new Set(['whoami', 'list_orgs', 'create_org', 'list_invites', 'accept_invite', 'decline_invite', 'leave_org', 'list_connections', 'revoke_connection', 'stop_automatic_lookup',
  'my_platform_feedback', 'retest_platform_feedback', 'withdraw_platform_feedback'])
const PERMISSION = { suggest_assets: 'read_recommendations', report_use: 'feedback_return', record_checkpoint: 'feedback_return', record_follow_up: 'feedback_return', give_feedback: 'feedback_return', record_learning_event: 'feedback_return' }
/** What the person agreed to on the trusted page as automatic lookup, field by field as that page names it. A delivery or anything else is asked here as always. */
const AGREED = { suggest_assets: ['task_kind', 'language', 'market', 'env_id', 'purpose', 'budget_tokens', 'in_progress_ref', 'explicit'], report_use: ['ref', 'purpose', 'task_alias', 'env_id'] }
export const inAgreement = (name, args) => Object.hasOwn(AGREED, name) && Object.keys(args).every((k) => AGREED[name].includes(k))
/** Used by the bridge itself; a model has no reason to call them. */
export const HIDDEN = new Set(['context_status', 'redeem_context', 'end_left_context'])

export const ID = /^[\w.:@-]{1,120}$/
const ID_FIELD = /(?:^|_)(?:ids?|refs?|digest)$/, COUNTER = /(?:^|_)(?:revision|version|generation|epoch)$/
/** True when the input only points at things the service already has, so there is no text to show. A field the tool does not define may carry text in its name. */
const pointsOnly = (v, schema, field = '') => typeof v === 'boolean' || schema?.enum?.includes(v) === true
  || (typeof v === 'number' ? COUNTER.test(field) : typeof v === 'string' ? ID_FIELD.test(field) && ID.test(v)
    : Array.isArray(v) ? v.every((x) => pointsOnly(x, schema?.items, field))
    : !!v && Object.entries(v).every(([k, x]) => Object.hasOwn(schema?.properties ?? {}, k) && pointsOnly(x, schema.properties[k], k)))

/** Works inside one organization, rather than on the person's own account. */
export const inOrg = (name) => !PERSONAL.has(name)
/**
 * show: the person reads and approves this exact content here first. That is every write with content
 * of its own, unless the service says it always asks on its trusted page. Unknown means show.
 * permission: a standing yes for that organization, asked once, for what has no text to show. Never both: one decision, one question.
 */
export function needs(name, tool, args) {
  const meta = tool?._meta ?? {}
  const write = meta['a2a/write'] === true || tool?.annotations?.readOnlyHint !== true
  const show = name === 'discover_candidates' || (write && meta['a2a/confirm'] !== 'always' && !pointsOnly(args, tool?.inputSchema))
  return { permission: show ? null : PERMISSION[name] ?? null, show }
}
