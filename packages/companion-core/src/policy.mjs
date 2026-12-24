/** What each service operation needs from the person before it may leave this machine. */
const PERSONAL = new Set(['whoami', 'list_orgs', 'create_org', 'list_invites', 'accept_invite', 'decline_invite', 'leave_org', 'list_connections', 'revoke_connection'])
const SUGGEST = new Set(['suggest_assets'])
const FEEDBACK = new Set(['report_use', 'give_feedback', 'record_learning_event'])
/** Running the organization rather than sharing one's own work. The service confirms these itself. */
const KEEPING = new Set([
  'close_context', 'invite_member', 'revoke_invite', 'set_member_permissions', 'remove_member', 'assign_maintainer', 'set_org_controls',
  'commit_share', 'cancel_share', 'withdraw_submission', 'resolve_submission', 'resolve_conflict', 'manage_license', 'grant_access', 'revoke_access', 'suspend_version',
  'create_capability', 'publish_capability_version', 'link_assets', 'record_review', 'adjudicate', 'set_default', 'quarantine_default', 'report_model_version', 'verify_environment', 'publish_delivery',
  'request_adaptation_eval', 'reserve_eval_run', 'record_eval_run', 'reconcile_eval_cost', 'record_adaptation_decision', 'close_issue', 'set_contribution_preferences',
  'create_connector', 'set_connector_state', 'record_outcome', 'register_experiment', 'register_opportunity', 'mark_contamination', 'record_result', 'record_pilot_cost', 'request_export', 'cancel_export',
])
/** Used by the bridge itself; a model has no reason to call them. */
export const HIDDEN = new Set(['context_status', 'redeem_context'])

/**
 * personal: needs no org.   read / keep: checked, then sent.   suggest / feedback: one permission per org.
 * submit: the person approves this exact content first. Any write we do not know is treated as submit.
 */
export function classify(name, tool) {
  if (PERSONAL.has(name)) return 'personal'
  if (SUGGEST.has(name)) return 'suggest'
  if (FEEDBACK.has(name)) return 'feedback'
  if (KEEPING.has(name)) return 'keep'
  return tool?.annotations?.readOnlyHint === true && name !== 'discover_candidates' ? 'read' : 'submit'
}
