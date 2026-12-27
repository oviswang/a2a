/** In the demo data mei wrote the candidate skill@2 and is asked to recommend it. For tests about something else than that, a colleague wrote it: nobody approves a part of their own along with a capability. */
import type { World } from '../harness.ts'
// A version is never changed once it is there, so this is the one place where the rule is put aside, before the test begins.
export const byColleague = (w: World): Promise<unknown> => w.sql(`BEGIN; SET LOCAL session_replication_role = replica; UPDATE asset_versions SET author_id='user_lin', author_alias='lin' WHERE org_id='studio' AND asset_id='skill' AND revision=2; COMMIT`)
