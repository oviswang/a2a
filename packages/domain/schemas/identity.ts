import { arr, bool, confirmable, count, describe, is, nullable, obj, oneOf, ownWork, str, time, type OpDoc, type Schema } from './types.ts'

const permissions = arr(oneOf('member', 'maintainer', 'owner')), client = oneOf('claude_code', 'codex', 'muse', 'cursor', 'chatgpt', 'other')
const org = obj({ org_id: str, name: str }), controls = ['writes_paused', 'access_paused', 'exports_paused', 'connectors_paused', 'auto_archive', 'auto_suggest', 'background_notices']
const binding = describe(oneOf('fixed', 'per_session'), 'fixed: authorized for one organization. per_session: every window chooses its own.')
const lookup = describe(obj({ agreed: describe(bool, 'The person agreed that this client may look up methods by itself.'), agreed_at: nullable(time), allowed_by_org: describe(nullable(bool), 'null: no organization in use.') }, { paused: describe(is(true), 'The service paused it for this kind of client for now. Asking still works.') }), 'Look things up without being asked only when agreed and allowed_by_org are both true and nothing is paused.')
const LOOKUP = { agreed: true, agreed_at: '2026-12-01T08:00:00.000Z', allowed_by_org: true }, manage = describe(str, 'Where the person sees, switches and ends their own connections.'), MANAGE = 'https://a2a.example/connections'
const switches: Schema = obj(Object.fromEntries(controls.map((c) => [c, bool])))
const noted = obj({ stopped_uses: describe(count, 'Versions this person recorded a use of lately and that cannot be used now; my_affected_uses lists them.'), proposals: describe(count, 'list_submissions with waiting_for_me lists them.'), follow_ups: describe(count, 'list_due_reviews lists them.'),
  refs: describe(arr(str), 'A few of them, by reference only.'), message: str },
{ stopped: describe(arr(obj({ ref: str, title: str }, { wrong: describe(str, 'What was wrong with it, as a colleague wrote it.'), paused: describe(is(true), 'It is not stopped: a colleague said that it is wrong, and whoever looks after it has to decide.'), instead: describe(obj({ ref: str, title: str }, { says: str }), 'What to use now. Missing: nothing has taken its place yet.'), own_uses: describe(count, 'Finished work of theirs with it that may need another look. my_affected_uses has it.'), ...ownWork })), 'Versions they used that must not be used any more, a few at a time, each told once.'),
  holds_again: describe(arr(obj({ ref: str, title: str }, { says: str })), 'Versions they used that were stopped for a while and hold again. They were told to use something newer, which was taken back. Each told once.'),
  to_check: describe(count, 'Unapproved versions that this person may review and has not judged yet. Nothing is said of what others have done.'), longest_wait_days: describe(count, 'Only when an author has waited three days or more for this person\'s check: how many, at the most. Those come first.'), to_approve: describe(count, 'Versions they judged that have what an approval needs and are theirs to approve.'), to_settle: describe(count, 'Versions that everybody has checked and that are theirs to decide on, where the checks do not settle it.'), held: describe(count, 'Methods that a colleague said are wrong. They are paused, and this person can look at them and decide.'), results: describe(count, 'What became of their own proposals and versions since they were last told: accepted, returned, rejected, checked or approved. get_my_contributions has the reasons of a check.'),
  without_maintainer: describe(count, 'For owners: things whose maintainer has left or may not look after them any more. They choose a new one on the page the message names.'),
  own_waiting: describe(count, 'Their own work that waits for a second maintainer whom the organization does not have yet.'),
  questions: describe(count, 'Questions that members left and this person can deal with now. list_questions lists them.'), not_handed_in: describe(count, 'Texts of their own that they prepared to share or ask and that were never handed in, since they were last told: not confirmed in time, agreed to but not submitted by an agent, or ended by a change of rights. The content is erased. The page the message names says which organization and why.'), replies: describe(count, 'Their own questions that a maintainer answered or asked back about since they were last told. my_feedback_receipts has them.'),
  requests: describe(count, 'What one colleague asks this person to decide. list_waiting has it; only the person can answer.'), request_replies: describe(count, 'What this person asked a colleague that has a result they have not looked at. my_feedback_receipts has it.'),
  taken_over: describe(count, 'Things they looked after that an owner gave to another maintainer since they were last told.'),
  platform_replies: describe(count, 'What they told the A2A.FUN team from here and the team has answered since they were last told. The page has the answers; my_platform_feedback says how each stands.') })
const attention = describe(noted, 'Only when there is something to say. Tell the person once.')
/** What an ordinary lookup may bring along. */
export const inPassing = describe({ ...noted, properties: { ...noted['properties'] as object, how: str }, required: [...noted['required'] as string[], 'how'] }, 'At most once in 20 hours for this person and organization, and only when there is something to say. how says when to mention it.')
const ATTENTION = { stopped_uses: 1, proposals: 2, follow_ups: 0, refs: ['capability:subtitle-check@2', 'sub_demo0001', 'sub_demo0002'], message: '你用过的 1 个版本现在不能继续使用；2 条提案等你处理。可以在这里处理：https://a2a.example/do' }
const NOTE = '已经读到、复制或下载到本地的内容无法远程收回。', TELL = '系统不会发通知。请把 invitation_text 里的文字给这位所有者看，由他自己发给对方。'
const INVITATION = { zh: '林 邀请你加入 A2A.FUN 上的「示例工作室」。请用 zhou@demo.invalid 登录，2026-12-27 16:00（北京时间）前有效。打开链接查看并加入：https://a2a.example/do/join/inv_demo', en: '林 invited you to join "示例工作室" on A2A.FUN. Sign in with zhou@demo.invalid. Valid until 2026-12-27 16:00 (UTC+8). Open the link to see it and join: https://a2a.example/do/join/inv_demo' }
const next = describe(str, 'Only when this connection cannot use the organization: what the person has to do for that.'), NEXT = '这个连接的组织是授权时固定的。要使用这个组织，请本人在这个客户端重新连接 A2A.FUN，并在授权页面上选择它。'

export const identitySchemas: Record<string, OpDoc> = {
  whoami: {
    output: obj({ user_id: str, alias: str, email: nullable(str), connection: obj({ connection_id: str, client, org_binding: binding, fixed_org: nullable(org), automatic_lookup: lookup }), session_org: nullable(org), manage_url: manage }, { note: describe(str, 'Only when an organization is in use: the person has nothing left to set up.'), attention: inPassing }),
    example: { input: {}, data: { user_id: 'user_demo', alias: '林', email: 'lin@demo.invalid', connection: { connection_id: 'conn_demo', client: 'claude_code', org_binding: 'per_session', fixed_org: null, automatic_lookup: LOOKUP }, session_org: { org_id: 'org_demo', name: '示例工作室' }, manage_url: MANAGE, note: '连接好了。照常工作就行。想知道有没有事，就问：“有什么等我处理？”。' } },
  },
  list_orgs: {
    output: obj({ organizations: arr(obj({ org_id: str, name: str, permissions, automatic_lookup_allowed: describe(bool, 'Its owners let members\' agents look things up by themselves.') }, { fixed_for_this_connection: bool, selected_in_this_session: bool })) }),
    example: { input: {}, data: { organizations: [{ org_id: 'org_demo', name: '示例工作室', permissions: ['member'], automatic_lookup_allowed: true, selected_in_this_session: true }] } },
  },
  create_org: {
    output: confirmable(obj({ org_id: str, name: str, created: describe(bool, 'false: this person already had an organization with that name.') }, { next })),
    example: { input: { name: '示例工作室' }, data: { org_id: 'org_demo', name: '示例工作室', created: true, next: NEXT } },
  },
  list_invites: {
    output: obj({ invitations: arr(obj({ invitation_id: str, org_id: str, org_name: str, invited_by: str, invited_by_email: describe(nullable(str), 'The verified address of whoever invited. null: an older invitation without it.'), permissions, expires_at: time })) }),
    example: { input: {}, data: { invitations: [{ invitation_id: 'inv_demo', org_id: 'org_demo', org_name: '示例工作室', invited_by: '林', invited_by_email: 'lin@demo.invalid', permissions: ['member'], expires_at: '2026-12-27T08:00:00.000Z' }] } },
  },
  accept_invite: {
    output: confirmable(obj({ status: is('joined'), org_id: str, org_name: str, alias: str, permissions }, { in_use: describe(is(true), 'This connection had no organization and uses this one from now on.'), next: describe(str, 'What the person can do now, or has to do before this connection can use the organization.') })),
    example: { input: { invitation_id: 'inv_demo' }, data: { status: 'joined', org_id: 'org_demo', org_name: '示例工作室', alias: '周', permissions: ['member'], next: NEXT } },
  },
  decline_invite: {
    output: obj({ status: is('declined'), org_name: str }),
    example: { input: { invitation_id: 'inv_demo' }, data: { status: 'declined', org_name: '示例工作室' } },
  },
  invite_member: {
    output: confirmable(obj({ invitation_id: str, status: is('pending'), permissions, expires_at: time, invitation_text: describe(obj({ zh: str, en: str }), 'For the owner to pass on themselves. Not sent by the service.'), note: str })),
    example: { input: { email: 'zhou@demo.invalid', permissions: ['member'], expires_in_hours: 72 }, data: { invitation_id: 'inv_demo', status: 'pending', permissions: ['member'], expires_at: '2026-12-27T08:00:00.000Z', invitation_text: INVITATION, note: TELL } },
  },
  revoke_invite: {
    output: obj({ status: oneOf('revoked', 'declined') }),
    example: { input: { invitation_id: 'inv_demo' }, data: { status: 'revoked' } },
  },
  list_members: {
    output: obj({ org_name: str, members: arr(obj({ user_id: str, alias: str, permissions, joined_at: time })) }, {
      open_invitations: describe(arr(obj({ invitation_id: str, recipient: str, permissions, expires_at: time })), 'Owners only, on the first page.'),
      needs_maintainer: describe(arr(obj({ type: oneOf('asset', 'capability'), id: str, why: describe(oneOf('maintainer', 'custodian'), 'Who is missing: its maintainer, or the custodian that a resource names.') })), 'Owners only, on the first page.'),
    }),
    example: { input: { limit: 50 }, data: { org_name: '示例工作室', members: [{ user_id: 'user_demo', alias: '林', permissions: ['member', 'owner'], joined_at: '2026-12-01T08:00:00.000Z' }],
      open_invitations: [{ invitation_id: 'inv_demo', recipient: 'zhou@demo.invalid', permissions: ['member'], expires_at: '2026-12-27T08:00:00.000Z' }], needs_maintainer: [{ type: 'asset', id: 'skill', why: 'maintainer' }] } },
  },
  set_member_permissions: {
    output: confirmable(obj({ user_id: str, permissions, changed: bool })),
    example: { input: { user_id: 'user_demo', permissions: ['member', 'maintainer'] }, data: { user_id: 'user_demo', permissions: ['member', 'maintainer'], changed: true } },
  },
  remove_member: {
    output: confirmable(obj({ user_id: str, status: is('removed'), note: str })),
    example: { input: { user_id: 'user_demo' }, data: { user_id: 'user_demo', status: 'removed', note: NOTE } },
  },
  leave_org: {
    output: confirmable(obj({ status: is('left'), org_id: str, org_name: str, note: str })),
    example: { input: { org_id: 'org_demo' }, data: { status: 'left', org_id: 'org_demo', org_name: '示例工作室', note: NOTE } },
  },
  assign_maintainer: {
    output: confirmable(obj({ type: oneOf('asset', 'capability'), id: str, maintainer: describe(str, 'Alias of the new maintainer.') })),
    example: { input: { type: 'asset', id: 'skill', user_id: 'user_demo' }, data: { type: 'asset', id: 'skill', maintainer: '林' } },
  },
  set_org_controls: {
    output: confirmable(describe(switches, 'All switches as they now stand.')),
    example: { input: { writes_paused: true }, data: { writes_paused: true, access_paused: false, exports_paused: false, connectors_paused: false, auto_archive: false, auto_suggest: false, background_notices: false } },
  },
  request_org_closure: {
    output: confirmable(obj({ status: is('closing'), org_name: str, closure_id: str, keep_until: time, backups: is('expire_normally'), note: str })),
    example: { input: { keep_days: 30 }, data: { status: 'closing', org_name: '示例工作室', closure_id: 'closure_demo', keep_until: '2027-01-23T08:00:00.000Z', backups: 'expire_normally', note: '写入、业务连接和导出已停止。内容还没有删除，成员在保留期内仍可以查看，期满后由服务运营方删除。' } },
  },
  cancel_org_closure: {
    output: obj({ status: is('open'), org_name: str, note: str }),
    example: { input: {}, data: { status: 'open', org_name: '示例工作室', note: '注销已取消。写入、导出和业务连接仍然暂停，需要时请逐项恢复。' } },
  },
  select_org: {
    output: { anyOf: [
      obj({ status: is('approval_required'), binding_id: str, org_name: str, approve_url: describe(str, 'Nothing is selected until the person approves here.'), expires_at: time }),
      describe(obj({ status: is('already_bound'), org_id: str, org_name: str }, { attention }), 'Connections fixed to one organization.'),
    ] },
    example: { input: { org_id: 'org_demo', challenge: 'A'.repeat(43) }, data: { status: 'approval_required', binding_id: 'bind_demo', org_name: '示例工作室', approve_url: 'https://a2a.example/bind/bind_demo', expires_at: '2026-12-24T08:10:00.000Z' } },
  },
  context_status: {
    output: obj({ status: oneOf('pending', 'approved', 'denied', 'redeemed', 'expired') }),
    example: { input: { binding_id: 'bind_demo' }, data: { status: 'approved' } },
  },
  redeem_context: {
    output: obj({ org_id: str, org_name: str, expires_at: time }, { attention }),
    example: { input: { binding_id: 'bind_demo', verifier: 'A'.repeat(43) }, data: { org_id: 'org_demo', org_name: '示例工作室', expires_at: '2026-12-24T16:00:00.000Z', attention: ATTENTION } },
  },
  close_context: {
    output: obj({ status: describe(oneOf('closed', 'fixed_binding'), 'fixed_binding: this connection stays bound to its organization until it is revoked.'), org_name: str }, { note: str }),
    example: { input: {}, data: { status: 'closed', org_name: '示例工作室' } },
  },
  end_left_context: {
    output: obj({ status: is('closed') }),
    example: { input: { handle_digest: '0'.repeat(64) }, data: { status: 'closed' } },
  },
  list_connections: {
    output: obj({ connections: arr(obj({ connection_id: str, client, org_binding: binding, automatic_lookup: lookup, created_at: time, this_connection: bool }, { fixed_org_name: nullable(str), agent: describe(str, 'The agent behind a helper program, as that program said.'), ready: describe(is(false), 'Only where the sign-in was not completed, or it was not used for a month. It cannot be used until the person connects again.') })), manage_url: manage }),
    example: { input: {}, data: { connections: [{ connection_id: 'conn_demo', client: 'codex', org_binding: 'fixed', fixed_org_name: '示例工作室', automatic_lookup: LOOKUP, created_at: '2026-12-01T08:00:00.000Z', this_connection: true }], manage_url: MANAGE } },
  },
  revoke_connection: {
    output: obj({ connection_id: str, client, status: is('revoked') }),
    example: { input: { connection_id: 'conn_demo' }, data: { connection_id: 'conn_demo', client: 'codex', status: 'revoked' } },
  },
  stop_automatic_lookup: {
    output: obj({ connection_id: str, client, automatic_lookup: is(false), others_on: describe(count, 'How many other connections of the person still look things up.'), manage_url: manage }, { note: str }),
    example: { input: {}, data: { connection_id: 'conn_demo', client: 'codex', automatic_lookup: false, others_on: 0, manage_url: MANAGE } },
  },
}
