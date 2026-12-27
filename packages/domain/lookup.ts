/** What an agent may do by itself: look for approved methods, and register that one was used. */
import type { Ctx } from '#core/types.ts'
import { fail } from '#core/errors.ts'
import { manageUrl } from '#core/util.ts'
import { shortFact } from '#contracts/short-fact.mjs'
import { accessParams } from './access.ts'

const QUIET = {
  lookup: '本次会话不要再问，也不要为此打断本人，直接继续工作。本人明确要求查找时，再用 explicit:true。',
  use: '没有登记。请在工作完成时用一句话问本人要不要登记，同意后再用 explicit:true 调用；不同意就直接继续工作。',
}
/** Doing it without being asked takes both: this person, for this client, and the organization. Read again at every call, so switching off stops a running client. */
export async function mayActAlone(ctx: Ctx, what: keyof typeof QUIET): Promise<void> {
  const page = manageUrl(ctx.env)
  if (ctx.env.lookupOffFor?.has(ctx.connection.clientKind)) fail('PRECONDITION', `服务暂时关闭了这类客户端的自动查找。你主动要求时仍可查找。${QUIET[what]}`, { missing: 'service' })
  if (!ctx.connection.autoLookupAt) fail('PRECONDITION', `本人没有允许这个客户端自动查找和登记。只有本人可以在 ${page} 开启。${QUIET[what]}`, { missing: 'person', switch_on_at: page })
  if (!(await ctx.tx.one('SELECT auto_suggest FROM orgs WHERE id=$1', [ctx.org.id]))!['auto_suggest']) fail('PRECONDITION', `这个组织没有开启自动查找。只有组织的所有者可以在 ${page} 开启。${QUIET[what]}`, { missing: 'organization', switch_on_at: page })
}
/** What a lookup says when nobody answered it, and how long it may take. By itself a client looks things up at the start of somebody's work, which never waits for that; whoever asks may wait in line as for anything else. */
export const LOOKUP = { alone: { unanswered: '这次查找没有得到回答。请直接继续工作，这项工作不要再查，也不用告诉本人。', all: 4_000, each: 3_000 }, asked: { unanswered: '这次没能查询组织资料，不代表组织没有合适的方法。请照常完成能做的部分。' } }
/** Reads every method word by word. In an organization with many long ones that takes seconds, so one search may not keep the database busy for as long as it likes. */
export const WORD_BY_WORD = { ...LOOKUP.asked, work: 8_000 }
const TOO_MUCH = {
  lookup: '自动查找只接受简短的类别，例如 subtitle_check。请改用简短类别再试一次，或直接继续工作。不要发送描述、名称或对话内容。',
  use: '没有登记。任务名请用几个字，不写客户、项目或描述。可以改短后再登记一次，不要问本人。',
}
/** Nobody saw what a client sends by itself. So it is a short name, or one that this person finds here anyway. What was sent is not repeated, and a name in use that they may not see is refused like any other. */
export async function onlyShortFacts(ctx: Ctx, what: keyof typeof TOO_MUCH, said: (string | undefined)[]): Promise<void> {
  const long = said.filter((s) => s !== undefined && !shortFact(s)) as string[]
  if (!long.length) return
  const known = new Set((await ctx.tx.rows(`SELECT n.name FROM asset_access($1,$2,$3) a JOIN asset_versions v ON v.org_id=app_org() AND v.asset_id=a.asset_id AND v.revision=a.revision CROSS JOIN LATERAL jsonb_path_query(v.applicability,'$.*[*]') q(x) CROSS JOIN LATERAL (SELECT q.x#>>'{}') n(name)
    WHERE a.usable UNION SELECT unnest(purposes) FROM licenses WHERE org_id=app_org() AND status='active' AND valid_from<=$3 AND (valid_until IS NULL OR valid_until>$3)`, accessParams(ctx))).map((r) => plain(r['name'])))
  if (!long.every((s) => known.has(plain(s)))) fail('INVALID', TOO_MUCH[what])
}
/** Two spellings of one task: capitals, spaces, hyphens, dots, underscores and how an accent is stored do not matter. */
export const plain = (s: string): string => s.normalize('NFC').toLowerCase().trim().replace(/[\s_.-]+/g, '_')
/** Every name of a task in use in the organization, also in what this person may not see: to compare with, never to be told. */
export const taskNames = async (ctx: Ctx): Promise<string[]> => (await ctx.tx.rows(`SELECT t.name FROM asset_versions v CROSS JOIN LATERAL jsonb_array_elements_text(CASE WHEN jsonb_typeof(v.applicability->'task_kinds')='array' THEN v.applicability->'task_kinds' ELSE '[]' END) AS t(name) WHERE v.org_id=app_org()
    UNION SELECT task_scope FROM defaults WHERE org_id=app_org() UNION SELECT task_scope FROM adaptation_state WHERE org_id=app_org()`)).map((r) => r['name'])
/**
 * Those of these names that mean the task that was asked for, the asked one first. All of them count, so that a stop recorded
 * under one spelling also holds for a method that is filed under another.
 */
export const sameTask = (used: string[], asked: string): string[] => [...new Set([asked.toLowerCase(), ...used.filter((n) => plain(n) === plain(asked))])]
