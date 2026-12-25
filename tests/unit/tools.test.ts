/** What clients see of the operations: texts, titles, and what the word search of find_tools answers. No database. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { allOps } from '#domain/registry.ts'
import { toolbox } from '#service/tools.ts'

const box = toolbox(allOps, 'https://api.example.test'), every = [...box.full, ...box.short]
const find = (query?: string) => box.find(query === undefined ? {} : { query }) as any

test('every tool has a title in both languages and a description that no client cuts', () => {
  for (const t of every) {
    assert.match(t.title!, /^[^\p{Script=Han}]+ \/ .*\p{Script=Han}/u, t.name); assert.equal(t.annotations!.title, t.title)
    assert.ok(t.description!.length <= 1000, `${t.name}: ${t.description!.length}`); assert.ok(t.name.length <= 40)
  }
  assert.equal(new Set(box.full.map((t) => t.title)).size, box.full.length, 'people tell them apart by the title')
})
test('the everyday list carries no output schemas, and what it leaves out is found or named', () => {
  assert.deepEqual([box.short.length, box.short.some((t) => t.outputSchema)], [17, false])
  const all = find(), named = [...box.short.map((t) => t.name), ...all.others.map((o: any) => o.name), ...all.done_by_the_person.tools, ...all.not_on_this_connection.tools]
  assert.deepEqual(all.matches, [])
  assert.deepEqual(box.full.map((t) => t.name).filter((n) => !named.includes(n)), [])
  assert.deepEqual(all.not_on_this_connection.tools.filter((n: string) => !allOps.find((o) => o.name === n)!.sensitive), ['select_org', 'context_status', 'close_context', 'discover_candidates'])
  assert.deepEqual(all.done_by_the_person, { where: 'This needs the person themselves. Give them this address and stop: https://api.example.test/do', tools: ['invite_member', 'revoke_invite', 'set_member_permissions', 'remove_member', 'assign_maintainer', 'resolve_submission', 'record_review', 'approve_version'] })
  assert.ok(all.others.every((o: any) => o.title)); assert.ok(JSON.stringify(all).length < 5000)
})
test('find_tools: plain words in English or Chinese lead to the operation, its input and how to run it', () => {
  for (const [query, want] of [['which clients can act for me', 'list_connections'], ['accept invitation', 'accept_invite'], ['退出组织', 'leave_org'], ['withdraw my proposal', 'withdraw_submission'], ['stop a version at once', 'suspend_version'], ['查看试点结果', 'pilot_summary'], ['reviews that are due', 'list_due_reviews'],
    ['who is in the organization', 'list_members'], ['download a method', 'request_download'], ['我用过的方法停用了吗', 'my_affected_uses'], ['cost of batches', 'outcome_summary'], ['create an organization', 'create_org'], ['disconnect my old laptop', 'revoke_connection'], ['license', 'list_licenses'],
    ['invite my colleague', 'invite_member'], ['propose a correction to a method', 'propose_change'], ['delete my organization', 'request_org_closure']] as const) {
    const names = find(query).matches.map((m: any) => m.name); assert.ok(names.includes(want), `${query}: ${names}`); assert.equal(names.length, 3)
  }
  assert.deepEqual(find('list_members').matches.map((m: any) => [m.name, m.run_with, m.input_schema.type]), [['list_members', 'run_read_tool', 'object']])
  assert.deepEqual([find('leave_org').matches[0].run_with, find('qwzx').matches], ['run_change_tool', []])
  // What the person does themselves is named with its page, what needs the Companion with the way there, both without a schema to try.
  const [invite] = find('invite a colleague').matches; assert.equal(invite.name, 'invite_member'); assert.match(invite.where, /https:\/\/api\.example\.test\/do\/invite$/)
  const [remove] = find('remove_member').matches; assert.match(remove.where, /https:\/\/api\.example\.test\/do\/people$/)
  const [license] = find('manage_license').matches; assert.match(license.where, /A2A Companion/); for (const m of [invite, remove, license]) assert.ok(!('run_with' in m) && !('input_schema' in m))
  for (const bad of [{ query: 7 }, { query: 'x'.repeat(201) }, { q: 'x' }]) assert.throws(() => box.find(bad), { code: 'INVALID' })
})
