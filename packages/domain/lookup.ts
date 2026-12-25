/** What an agent may do by itself: look for approved methods, and register that one was used. */
import type { Ctx } from '#core/types.ts'
import { fail } from '#core/errors.ts'
import { manageUrl } from '#core/util.ts'

const QUIET = {
  lookup: '本次会话不要再问，也不要为此打断本人，直接继续工作。本人明确要求查找时，再用 explicit:true。',
  use: '没有登记。请在工作完成时用一句话问本人要不要登记，同意后再用 explicit:true 调用；不同意就直接继续工作。',
}
/** Doing it without being asked takes both: this person, for this client, and the organization. Read again at every call, so switching off stops a running client. */
export async function mayActAlone(ctx: Ctx, what: keyof typeof QUIET): Promise<void> {
  const page = manageUrl(ctx.env)
  if (!ctx.connection.autoLookupAt) fail('PRECONDITION', `本人没有允许这个客户端自动查找和登记。只有本人可以在 ${page} 开启。${QUIET[what]}`, { missing: 'person', switch_on_at: page })
  if (!(await ctx.tx.one('SELECT auto_suggest FROM orgs WHERE id=$1', [ctx.org.id]))!['auto_suggest']) fail('PRECONDITION', `这个组织没有开启自动查找。只有组织的所有者可以在 ${page} 开启。${QUIET[what]}`, { missing: 'organization', switch_on_at: page })
}
/** Two spellings of one task: capitals, spaces, hyphens, dots and underscores do not matter. */
export const plain = (s: string): string => s.toLowerCase().trim().replace(/[\s_.-]+/g, '_')
/** Every name of a task in use in the organization, also in what this person may not see: to compare with, never to be told. */
export const taskNames = async (ctx: Ctx): Promise<string[]> => (await ctx.tx.rows(`SELECT t.name FROM asset_versions v CROSS JOIN LATERAL jsonb_array_elements_text(CASE WHEN jsonb_typeof(v.applicability->'task_kinds')='array' THEN v.applicability->'task_kinds' ELSE '[]' END) AS t(name) WHERE v.org_id=app_org()
    UNION SELECT task_scope FROM defaults WHERE org_id=app_org() UNION SELECT task_scope FROM adaptation_state WHERE org_id=app_org()`)).map((r) => r['name'])
/**
 * Those of these names that mean the task that was asked for, the asked one first. All of them count, so that a stop recorded
 * under one spelling also holds for a method that is filed under another.
 */
export const sameTask = (used: string[], asked: string): string[] => [...new Set([asked.toLowerCase(), ...used.filter((n) => plain(n) === plain(asked))])]
