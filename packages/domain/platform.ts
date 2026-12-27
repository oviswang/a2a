/** What a person does on their own pages with what they told the A2A.FUN team, over the same functions as the operations in ops/platform.ts. Only here a text is handed out: the caller is their browser session, never a model. */
import type { Env } from '#core/types.ts'
import { switchOrgFeedback } from '#ops/identity.ts'
import { answerOwn, ownReports, takeBackOwn, type OwnReport, type State } from '#ops/platform.ts'
import { asPerson, NO_CONNECTION } from './connect.ts'

export type { OwnReport, State }
export const viewReports = (env: Env, userId: string): Promise<OwnReport[]> => asPerson(env, userId, NO_CONNECTION, ownReports)
export const answerReport = (env: Env, userId: string, id: string, result: 'works' | 'still_wrong'): Promise<void> => asPerson(env, userId, NO_CONNECTION, (ctx) => answerOwn(ctx, id, result))
export const takeBackReport = (env: Env, userId: string, id: string): Promise<void> => asPerson(env, userId, NO_CONNECTION, (ctx) => takeBackOwn(ctx, id))
/** For an owner: whether members may write to the A2A.FUN team from this organization. */
export const changeOrgFeedback = (env: Env, userId: string, orgId: string, on: boolean): Promise<void> => asPerson(env, userId, NO_CONNECTION, (ctx) => switchOrgFeedback(ctx, orgId, on))
