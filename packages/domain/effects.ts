/**
 * What each operation that writes does to what was there before. It says nothing about approval: see `confirm`. Clients rest on it whether they
 * ask the person before a call, so describeOps refuses to load with an operation missing here, named twice or left over.
 */
export const EFFECTS = {
  /** Everything that was there still holds. What follows from the new entry, such as a count or a newer version in front of an older one, is no loss. */
  adds: ['create_org', 'accept_invite', 'select_org', 'redeem_context', 'prepare_share', 'propose_change', 'commit_share', 'grant_access', 'create_capability', 'publish_capability_version', 'approve_version', 'start_use', 'prepare_approval', 'prepare_step',
    'report_model_version', 'verify_environment', 'publish_delivery', 'request_adaptation_eval', 'reserve_eval_run', 'reconcile_eval_cost', 'record_follow_up', 'report_source_change', 'report_use', 'record_checkpoint', 'give_feedback',
    'create_connector', 'import_preview', 'import_commit', 'register_experiment', 'record_result', 'record_pilot_cost', 'request_export', 'leave_question', 'ask_colleague', 'send_platform_feedback'],
  /**
   * Something that held may hold no longer, or differently. By some of what they are given also: a review that finds a hard failure stops the version for good, a link that says two facts contradict each other
   * takes both out of use, a maintainer's critical report stops a recommendation, a corrected batch may close its details for exports, and a run or a task may spoil the ones it is compared with.
   */
  changes: ['invite_member', 'set_member_permissions', 'assign_maintainer', 'set_org_controls', 'cancel_org_closure', 'manage_license', 'set_default', 'resume_held_version', 'adjudicate', 'resolve_submission', 'resolve_conflict', 'close_issue', 'split_issue', 'record_adaptation_decision',
    'record_review', 'link_assets', 'record_learning_event', 'record_outcome', 'record_eval_run', 'register_opportunity', 'handle_question', 'answer_request', 'send_reply', 'undo_return', 'retest_platform_feedback', 'keep_document'],
  /** Ends, stops or erases something. */
  removes: ['decline_invite', 'revoke_invite', 'remove_member', 'leave_org', 'request_org_closure', 'close_context', 'end_left_context', 'revoke_connection', 'cancel_share', 'withdraw_submission', 'revoke_access', 'suspend_version', 'mark_sample_leaked', 'mark_contamination',
    'quarantine_default', 'set_connector_state', 'cancel_export', 'withdraw_question', 'withdraw_platform_feedback', 'erase_document'],
  /** A switch that concerns nobody but this person, who can turn it back. Not called destructive, so that no client puts a warning in front of stopping. */
  own_switch: ['stop_automatic_lookup', 'set_contribution_preferences'],
} as const satisfies Record<string, readonly string[]>
export type Effect = keyof typeof EFFECTS
