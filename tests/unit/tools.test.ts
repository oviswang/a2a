/** What clients see of the operations: texts, titles, and what the word search of find_tools answers. No database. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { allOps } from '#domain/registry.ts'
import { toolbox, toolFor } from '#service/tools.ts'

const ROOT = fileURLToPath(new URL('../..', import.meta.url)), box = toolbox(allOps, 'https://api.example.test'), every = [...box.full, ...box.short]
const find = (query?: string) => box.find(query === undefined ? {} : { query }) as any

test('every tool has a title in both languages and a description that no client cuts', () => {
  for (const t of every) {
    assert.match(t.title!, /^[^\p{Script=Han}]+ \/ .*\p{Script=Han}/u, t.name); assert.equal(t.annotations!.title, t.title)
    assert.ok(t.description!.length <= 1000, `${t.name}: ${t.description!.length}`); assert.ok(t.name.length <= 40)
  }
  assert.equal(new Set(box.full.map((t) => t.title)).size, box.full.length, 'people tell them apart by the title')
  // To make somebody a maintainer is a matter of their rights; to choose who looks after one item gives none.
  const title = (name: string) => box.full.find((t) => t.name === name)!.title!; assert.match(title('assign_maintainer'), /^Choose who looks after an item \/ .*内容由谁维护/); assert.match(title('set_member_permissions'), /^Change a member's permissions \/ .*调整成员权限/)
})
/** Read in each handler on 2026-12-25. What a client asks the person before a call rests on this, so a new operation is put here by somebody, never by default. */
const LOSES = ['resume_held_version', 'invite_member', 'set_member_permissions', 'assign_maintainer', 'set_org_controls', 'cancel_org_closure', 'manage_license', 'set_default', 'adjudicate', 'resolve_submission', 'resolve_conflict', 'close_issue', 'split_issue', 'record_adaptation_decision',
  'record_review', 'link_assets', 'record_learning_event', 'record_outcome', 'record_eval_run', 'register_opportunity', 'handle_question', 'answer_request', 'send_reply', 'undo_return',
  'decline_invite', 'revoke_invite', 'remove_member', 'leave_org', 'request_org_closure', 'close_context', 'end_left_context', 'revoke_connection', 'cancel_share', 'withdraw_submission', 'revoke_access', 'suspend_version', 'mark_sample_leaked', 'mark_contamination', 'quarantine_default', 'set_connector_state', 'cancel_export', 'withdraw_question', 'withdraw_platform_feedback', 'retest_platform_feedback', 'keep_document', 'erase_document']
const ADDS = ['start_use', 'prepare_approval', 'prepare_step', 'create_org', 'accept_invite', 'select_org', 'redeem_context', 'prepare_share', 'propose_change', 'commit_share', 'grant_access', 'create_capability', 'publish_capability_version', 'approve_version', 'report_model_version', 'verify_environment', 'publish_delivery', 'request_adaptation_eval', 'reserve_eval_run',
  'reconcile_eval_cost', 'record_follow_up', 'report_source_change', 'report_use', 'record_checkpoint', 'give_feedback', 'create_connector', 'import_preview', 'import_commit', 'register_experiment', 'record_result', 'record_pilot_cost', 'request_export', 'leave_question', 'ask_colleague', 'send_platform_feedback']
test('what a tool does to what was there is said for every operation that writes, whether or not a person approves it', () => {
  const own = ['stop_automatic_lookup', 'set_contribution_preferences'], writes = allOps.filter((o) => o.write)
  assert.deepEqual(writes.map((o) => o.name).sort(), [...LOSES, ...ADDS, ...own].sort())
  for (const o of allOps) assert.deepEqual([toolFor(o).annotations!.readOnlyHint, toolFor(o).annotations!.destructiveHint, toolFor(o).annotations!.idempotentHint, toolFor(o).annotations!.openWorldHint], [!o.write, LOSES.includes(o.name), true, false], o.name)
  // Whether a person has to approve is another question, and stays in the description and in _meta.
  const [create, cancel] = ['create_org', 'cancel_share'].map((n) => box.full.find((t) => t.name === n)!)
  assert.match(create!.description!, /Needs the person's approval/); assert.deepEqual([create!._meta!['a2a/confirm'], cancel!._meta!['a2a/confirm']], ['always', 'never'])
  assert.equal(box.short.find((t) => t.name === 'run_change_tool')!.annotations!.destructiveHint, true, 'it may run any of them')
})
test('the everyday list carries no output schemas, and what it leaves out is found or named', () => {
  assert.deepEqual([box.short.length, box.short.some((t) => t.outputSchema)], [16, false]); assert.ok(box.short.some((t) => t.name === 'list_waiting'), 'what waits is asked for in plain words, so no search stands before it')
  const all = find(), named = [...box.short.map((t) => t.name), ...all.others.map((o: any) => o.name), ...all.done_by_the_person.tools, ...all.not_on_this_connection.tools]
  assert.deepEqual(all.matches, [])
  assert.deepEqual(box.full.map((t) => t.name).filter((n) => !named.includes(n)), [])
  assert.deepEqual(all.not_on_this_connection.tools.filter((n: string) => !allOps.find((o) => o.name === n)!.sensitive), ['discover_candidates'])
  for (const n of ['set_org_controls', 'select_org', 'context_status', 'close_context']) assert.ok(all.others.some((o: any) => o.name === n), `${n}: the Companion is not what it needs, or not for all of it`)
  assert.deepEqual(all.done_by_the_person, { where: 'This needs the person themselves. Give them this address and stop: https://api.example.test/do', tools: ['invite_member', 'revoke_invite', 'set_member_permissions', 'remove_member', 'assign_maintainer', 'request_org_closure', 'cancel_org_closure', 'resolve_submission', 'manage_license', 'grant_access', 'list_access', 'revoke_access', 'record_review', 'approve_version', 'set_default', 'quarantine_default', 'request_export', 'export_status', 'list_exports', 'handle_question', 'answer_request'] })
  // With the one agreement a yes in the conversation does for these two, so they can be run here. Without it their refusal brings the page.
  for (const n of ['start_use', 'resolve_conflict']) { const [m] = find(n).matches; assert.equal(m.run_with, 'run_change_tool'); assert.ok(m.input_schema.properties.person_said_yes); assert.match(m.description, /yes_in_chat: nothing is done yet/); assert.equal(m.where, undefined) }
  assert.ok(all.others.every((o: any) => o.title)); assert.ok(JSON.stringify(all).length < 5700)
})
test('the everyday list shows the same inputs, shorter: only what tells a model nothing is left out, and what only a Companion can fill in', () => {
  const noise = (x: any): any => JSON.parse(JSON.stringify(x, (k, v) => ((k === 'minLength' && v === 1) || (k === 'required' && !v.length) ? undefined : v)))
  for (const t of box.short) {
    const full = box.full.find((f) => f.name === t.name); if (!full) continue
    const { origin, ...properties } = full.inputSchema.properties as any; assert.equal(!!origin, t.name === 'prepare_share', t.name)
    assert.deepEqual([t.description, t.inputSchema], [full.description, noise({ ...full.inputSchema, properties })], t.name)
  }
})
test('only a trial loads keep_document at once, switched by its own variable, and nothing does so by default', () => {
  const at = (more: Record<string, string>) => { const { A2A_TRIAL_KEEP_AT_ONCE: _, ...env } = process.env, code = `import { allOps } from '#domain/registry.ts'; import { toolbox } from '#service/tools.ts'; const b = toolbox(allOps, 'https://a.test', true), on = (looks) => b.list('short', looks).filter((t) => t._meta?.['anthropic/alwaysLoad']).map((t) => t.name); console.log(JSON.stringify([on(true), on(false)]))`
    return JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', code], { cwd: ROOT, encoding: 'utf8', env: { ...env, ...more } })) }
  const usual = ['suggest_assets', 'get_version', 'report_use']; assert.deepEqual([at({}), at({ A2A_TRIAL_KEEP_AT_ONCE: 'off' })], [[usual, []], [usual, []]]); const [looks, not] = at({ A2A_TRIAL_KEEP_AT_ONCE: 'on' }); assert.deepEqual([[...looks].sort(), not], [[...usual, 'keep_document'].sort(), []])
})
test('find_tools: plain words in English or Chinese lead to the operation, its input and how to run it', () => {
  for (const [query, want] of [['which clients can act for me', 'list_connections'], ['accept invitation', 'accept_invite'], ['退出组织', 'leave_org'], ['withdraw my proposal', 'withdraw_submission'], ['stop a version at once', 'suspend_version'], ['查看试点结果', 'pilot_summary'], ['reviews that are due', 'list_due_reviews'],
    ['who is in the organization', 'list_members'], ['download a method', 'request_download'], ['我用过的方法停用了吗', 'my_affected_uses'], ['look at old work again after a correction', 'my_affected_uses'], ['我用过的版本有修订吗', 'my_affected_uses'], ['record what I found in old work', 'record_follow_up'],  ['cost of batches', 'outcome_summary'], ['create an organization', 'create_org'], ['disconnect my old laptop', 'revoke_connection'], ['license', 'list_licenses'],
    ['invite my colleague', 'invite_member'], ['批准这个方法', 'prepare_approval'], ['approve this version', 'prepare_approval'], ['检查这份内容', 'prepare_approval'], ['put what waits in use', 'start_use'], ['propose a correction to a method', 'propose_change'], ['delete my organization', 'request_org_closure'],
    ['leave a question for the maintainers', 'leave_question'], ['ask whoever looks after our methods', 'leave_question'], ['take back my question', 'withdraw_question'], ['reply to a colleague', 'send_reply'], ['答复同事的问题', 'send_reply'], ['退回这份提案', 'send_reply'], ['收回退回', 'undo_return'], ['questions members left', 'list_questions'], ['what became of my question', 'my_feedback_receipts'],
    ['tell the A2A team that search does not work', 'send_platform_feedback'], ['我想向 A2A.FUN 团队反馈一个问题', 'send_platform_feedback'], ['what became of my report to the A2A team', 'my_platform_feedback'], ['take back my feedback to the A2A team', 'withdraw_platform_feedback'], ['tell the A2A team that it works now', 'retest_platform_feedback']] as const) {
    const names = find(query).matches.map((m: any) => m.name); assert.ok(names.includes(want), `${query}: ${names}`); assert.equal(names.length, 3)
  }
  assert.equal(find('把还在等的那份用起来').matches[0].name, 'start_use')
  for (const [query, want] of [['说错了，改回去', 'suspend_version'], ['go back to the version before', 'suspend_version'], ['同事的更正我同意', 'start_use'], ['两条规定矛盾，留哪一条', 'resolve_conflict']] as const) assert.equal(find(query).matches[0].name, want, query)
  // In the words of the reminder about finished work.
  for (const query of ['以前的工作要不要重做', '以前的工作', '还没有回头看过', '回头看以前的工作', '做完的工作用过它，看看要不要改', 'my finished work used the old version']) assert.equal(find(query).matches[0]?.name, 'my_affected_uses', query)
  // A report of theirs is not a question of theirs.
  for (const query of ['我报告的问题还没解决', '我反馈的问题后来怎样了', '看看我的问题的答复', '我的问题有答复了吗']) assert.equal(find(query).matches[0].name, 'my_feedback_receipts', query);
  // To ask and to answer are two things. The page's own step for an answer is never offered: from a conversation send_reply does it.
  for (const [query, first] of [['ask a colleague', 'ask_colleague'], ['请同事决定', 'ask_colleague'], ['answer a colleague', 'send_reply'], ['答复同事', 'send_reply']] as const) { const { matches } = find(query); assert.equal(matches[0].name, first, query); assert.ok(!matches.some((m: { name: string }) => m.name === 'answer_request'), query) }
  assert.equal(find('撤回我的问题').matches[0].name, 'withdraw_question')
  for (const query of ['给维护人留一个问题', '替我问一下维护人', '问所有者一个问题']) assert.ok(find(query).matches.some((m: any) => m.name === 'leave_question'), query)
  assert.deepEqual(find('list_members').matches.map((m: any) => [m.name, m.run_with, m.input_schema.type]), [['list_members', 'run_read_tool', 'object']])
  assert.deepEqual([find('leave_org').matches[0].run_with, find('qwzx').matches], ['run_change_tool', []])
  // What the person does themselves is named with its page, what needs the Companion with the way there, both without a schema to try.
  const [invite] = find('invite a colleague').matches; assert.equal(invite.name, 'invite_member'); assert.equal(invite.fill_in_with.name, 'prepare_step'); assert.ok(invite.fill_in_with.input_schema.properties.emails); assert.match(invite.where, /https:\/\/api\.example\.test\/do\/invite$/)
  const [remove] = find('remove_member').matches; assert.match(remove.where, /https:\/\/api\.example\.test\/do\/people$/)
  const [license] = find('manage_license').matches; assert.match(license.where, /https:\/\/api\.example\.test\/do\/licenses$/)
  const [bundle] = find('create_capability').matches; assert.match(bundle.where, /^For now this can only be done in .*A2A Companion/); for (const m of [invite, remove, license, bundle]) assert.ok(!('run_with' in m) && !('input_schema' in m))
  // Everyday words for the two things people want to stop, or to switch on, lead to what does it or to the page for it.
  for (const query of ['自动查找', '开启自动查找', '关闭自动查找', '不要再自动查找', '让智能体自己查找', '允许成员自动查找', 'automatic lookup', 'auto lookup', 'turn on automatic lookup', 'turn off automatic lookup', 'switch lookup on', 'look up automatically', 'look things up by yourself', 'stop looking things up']) {
    const m = find(query).matches.find((x: any) => x.name === 'set_org_controls'); assert.match(m?.where ?? query, /The person switches automatic lookup on or off for their own agents at https:\/\/api\.example\.test\/connections .*stop_automatic_lookup.*An owner allows or stops/)
  }
  for (const query of ['断开', '断开连接', '断开智能体', '断开这个智能体', '取消连接', '解除连接', '移除智能体', 'disconnect', 'disconnect this agent', 'remove this agent', 'unlink', 'end this connection']) { const m = find(query).matches.find((x: any) => x.name === 'revoke_connection'); assert.equal(m?.run_with, 'run_change_tool', query) }
  // Asking which agents there are ends nothing, and neither does anything else that is lifted or taken apart.
  for (const query of ['智能体', '我的智能体', '更换智能体', 'agent', 'which agents are connected', 'list my agents']) assert.equal(find(query).matches[0].name, 'list_connections', query)
  assert.deepEqual(find('解除隔离').matches, []); assert.equal(find('解除关联').matches[0].name, 'link_assets')
  assert.equal(find('断开').matches[0].name, 'revoke_connection'); assert.equal(find('remove a member').matches[0].name, 'remove_member')
  // An owner allows automatic lookup on a page. A connection for one organization is changed by connecting again, not by installing something.
  for (const query of ['set_org_controls', 'turn automatic suggestions on for the current organization']) { const m = find(query).matches.find((x: any) => x.name === 'set_org_controls'); assert.match(m.where, /An owner allows or stops automatic lookup .* https:\/\/api\.example\.test\/connections .*For the other switches: .* A2A Companion/); assert.ok(!('run_with' in m)) }
  for (const query of ['switch to another organization', '换一个组织', '换到另一个组织', 'context_status', 'close_context']) { const m = find(query).matches.find((x: any) => ['select_org', 'context_status', 'close_context'].includes(x.name)); assert.match(m?.where ?? query, /^This connection always uses one organization\. .* https:\/\/api\.example\.test\/connections .*chooses the other organization\.$/); assert.doesNotMatch(m.where, /Companion/) }
  assert.throws(() => box.inside('run_change_tool', { tool: 'select_org', arguments_json: '{"org_id":"guild"}' }), (e: any) => e.code === 'NEW_SESSION_REQUIRED' && /^这个连接始终使用同一个组织。/.test(e.message)); assert.throws(() => box.inside('run_read_tool', { tool: 'context_status' }), { code: 'NEW_SESSION_REQUIRED' }); assert.throws(() => box.inside('run_read_tool', { tool: 'discover_candidates' }), { code: 'UNTRUSTED_SESSION' })
  for (const bad of [{ query: 7 }, { query: 'x'.repeat(201) }, { q: 'x' }]) assert.throws(() => box.find(bad), { code: 'INVALID' })
})
/** What each query led to before there was anything to tell the A2A.FUN team. */
const OWN = { 'team members': 'list_members set_member_permissions remove_member', 团队成员: 'invite_member list_members set_member_permissions', 'A2A.FUN 组织': 'create_org select_org list_orgs', feedback: 'my_feedback_receipts list_feedback get_my_contributions', 反馈结果: 'my_feedback_receipts list_feedback get_my_contributions',
  'ask the team': 'report_model_version leave_question list_orgs', 'add team member': 'invite_member list_members set_member_permissions', 'tell our maintainer': 'assign_maintainer get_my_contributions record_follow_up', 'A2A team members': 'set_member_permissions remove_member invite_member', 安全问题: 'list_issues close_issue split_issue' }
test('find_tools: what is for the A2A.FUN team takes no place from the organization\'s own team, and is found by naming A2A.FUN or its team', () => {
  const best = (query: string, platform: boolean): string[] => (box.find({ query }, true, true, platform) as any).matches.map((m: any) => m.name)
  for (const [query, want] of Object.entries(OWN)) for (const platform of [true, false]) assert.equal(best(query, platform).join(' '), want, `${query}, ${platform}`)
  for (const query of ['tell A2A.FUN that search is broken', '给 A2A.FUN 提建议', '平台有个故障', 'report a security hole in A2A.FUN', 'I have a wish for the platform']) { assert.equal(best(query, true)[0], 'send_platform_feedback', query); assert.ok(best(query, false).every((n) => !n.endsWith('_platform_feedback')), query) }
  // It speaks of the organization's own work, or does not say clearly whom it is for: the three answers are the ones from before, and at most one more stands after them.
  for (const query of ['invite someone to my A2A team', 'A2A.FUN team list members', 'A2A team permissions', 'leave the a2a team', 'add a colleague to our A2A.FUN team', '邀请同事加入 A2A 团队', '给平台成员加权限', 'tell me who can see this on A2A.FUN', '告诉平台上的同事有新方法']) assert.deepEqual(best(query, true), best(query, false), query)
  for (const [query, first] of [['download not working on a2a.fun', 'request_download'], ['A2A.FUN 导出出错', 'request_export'], ['suggest a change to a method on a2a.fun', 'correction_summary'], ['platform cost report', 'outcome_summary'], ['list known issues in A2A.FUN', 'list_issues'], ['A2A.FUN 里已知问题', 'list_issues']] as const) {
    const on = best(query, true), was = best(query, false); assert.deepEqual([on.length, on.slice(0, 3), on[0], on[3]!.endsWith('_platform_feedback')], [4, was, first, true], query)
  }
  assert.ok(best('suggest a change to a method on a2a.fun', true).includes('propose_change')); for (const query of ['tell the A2A.FUN team that I cannot invite a member', '向 A2A.FUN 报告一个漏洞', 'write to the people behind A2A.FUN']) assert.equal(best(query, true)[0], 'send_platform_feedback', query)
  // Switched off, one's own reports are still named, and found by the exact name.
  for (const n of ['my_platform_feedback', 'withdraw_platform_feedback', 'retest_platform_feedback']) { assert.deepEqual(best(n, false), [n]); assert.ok((box.find({}, true, true, false) as any).others.some((o: any) => o.name === n)) }
})
