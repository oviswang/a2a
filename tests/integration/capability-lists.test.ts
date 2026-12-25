/** Reading many capabilities at once gives, word for word, what reading them one after the other gave, and costs the same few questions however many there are. */
import test from 'node:test'
import assert from 'node:assert/strict'
import pg from 'pg'
import { world, type Session, type World } from '../harness.ts'
import { execute } from '#core/execute.ts'
import { AppError } from '#core/errors.ts'
import type { Ctx, Op } from '#core/types.ts'
import { lacking, outdated, requiredClosure, requiredClosures, type Node } from '#domain/access.ts'
import { doubtful } from '#domain/assets/caution.ts'
import { nodeRef, unjudged } from '#domain/capabilities/graph.ts'
import { capabilityStates, evaluate, inspect, stoppedAll, type Target } from '#domain/capabilities/state.ts'
import { findCapabilities, type CapabilityQuery } from '#domain/capabilities/view.ts'
import * as before from '../before/capabilities.ts'
import { chance, ENVS, fill, TASKS } from '../before/organization.ts'
import { judgeAll } from './assets-fixtures.ts'

/** Runs `look` as this person, authorized and isolated like any operation, in one transaction. */
async function as<T>(w: World, s: Session, look: (ctx: Ctx) => Promise<T>): Promise<T> {
  let out: T
  await execute(w.env, s.principal, { name: 'compare', title: 'compare', scope: 'org', write: false, description: '', input: { type: 'object' }, output: {}, handler: async (ctx: Ctx) => { out = await look(ctx); return {} } } as unknown as Op, {})
  return out!
}
/** The answer, or how it was refused. */
const told = async (p: Promise<unknown>): Promise<unknown> => JSON.parse(JSON.stringify(await p.catch((e: unknown) => { if (e instanceof AppError) return { refused: e.code, message: e.message }; throw e })))
/** The old queries left open in which order several unusable parts are reported. Everything else has to come in the same order. */
const ordered = (x: any): any => (Array.isArray(x) ? x.map(ordered) : !x || typeof x !== 'object' ? x : Object.fromEntries(Object.entries(x).map(([k, v]) => [k, k === 'reasons' && Array.isArray(v) ? [...v].map((r) => JSON.stringify(r)).sort() : ordered(v)])))
const same = (now: unknown, then: unknown, what: unknown) => assert.deepEqual(ordered(now), ordered(then), JSON.stringify(what))

async function people(w: World) {
  await w.join('ana', 'studio', ['member', 'maintainer']); await w.join('kim', 'studio')
  const s = (u: string) => w.session(u, 'claude_code', 'studio')
  // Without a session of its own nothing restricted may be shown, whoever asks.
  return { owner: await s('mei'), maintainer: await s('ana'), reviewer: await s('kim'), member: await s('zhou'), author: await s('lin'), 'member without a session': await w.connect('kim', 'chatgpt', { singleOrg: 'studio' }) }
}

test('lists, single answers and states are the same as when each capability was read by itself', async (t) => {
  const w = await world(), who = Object.entries(await people(w)), seen = new Map<string, number>()
  let cases = 0, listed = 0
  const count = (x: any) => { for (const i of x.items ?? []) { listed++; for (const k of [i.recommendation.status, i.available ? 'available' : 'hidden', ...(i.newer_basis ? ['newer'] : []), ...(i.delivery ? ['delivery'] : [])]) seen.set(k, (seen.get(k) ?? 0) + 1) } }
  // Between them these seeds make every kind of answer. More with ROUNDS=4 SEED=100 when something in these files changes.
  for (let seed = 1; seed <= Number(process.env['ROUNDS'] ?? 2); seed++) {
    const org = await fill(w, Number(process.env['SEED'] ?? 6) + seed, 9), nodes: Node[] = [...org.caps.map(([id, revision]) => ({ type: 'capability' as const, id, revision })), ...org.parts.map(([id, revision]) => ({ type: 'asset' as const, id, revision })), ...org.forms.map(([id, revision]) => ({ type: 'delivery' as const, id, revision }))]
    await Promise.all(who.map(async ([name, s], n) => as(w, s, async (ctx) => {
      const r = chance(seed * 100 + n), at = (what: string, q: unknown) => ({ seed, name, what, q })
      const queries: CapabilityQuery[] = [{}, { env_id: 'env-a' }, { env_id: r.one(ENVS), task_kind: r.one(TASKS).toUpperCase() }, { env_id: r.one(ENVS), task_kind: TASKS[0], language: r.one(['zh', 'en']), market: r.one(['demo', 'sg']) }, { env_id: 'env-b', query: r.one(['字幕', 'cut', `s${seed}-c001 双轨`, '没有这个词']) }, r.one([{ task_kind: TASKS[0] }, { env_id: 'env-none' }])]
      for (const q of queries) {
        const limit = r.one([1, 2, 5, 50]), all: unknown[] = []
        let cursor: string | undefined, page = 0
        do {
          const ask = { ...q, limit, ...(cursor ? { cursor } : {}) }, now: any = await told(findCapabilities(ctx, ask))
          // Every page of the short lists, and of the long ones the first two and the last, because the old way works them all out again each time.
          if (page < 2 || !now.next_cursor) { same(now, await told(before.findCapabilities(ctx, ask)), at(`page ${page}`, ask)); cases++ }
          all.push(...now.items ?? []); count(now); cursor = now.next_cursor; page++
        } while (cursor)
        if (page > 1) same({ items: all }, await told(findCapabilities(ctx, { ...q, limit: 1000 })), at('all pages', q))
      }
      for (const capability_id of r.some(org.capabilities, 0.2)) for (const q of [{ capability_id }, { capability_id, env_id: r.one(ENVS), task_kind: TASKS[0] }, { capability_id, revision: 1 + r.int(3), env_id: r.one(ENVS) }] as CapabilityQuery[]) { same(await told(findCapabilities(ctx, q)), await told(before.findCapabilities(ctx, q)), at('one', q)); cases++ }
      // The same decisions where they matter most: before something is accepted, made the recommendation, or stopped.
      const env = r.one([null, ...ENVS]), taskScope = r.one([null, TASKS[0], TASKS[1]])
      const states = await capabilityStates(ctx, org.caps.map(([id, revision]) => ({ id, revision, taskScope })), env), halted = await stoppedAll(ctx, nodes.filter((x) => x.type !== 'delivery'), env)
      for (const x of nodes.filter((y) => y.type !== 'delivery' && r.yes(0.25))) { same(halted.get(nodeRef(x)) ?? null, await before.stopped(ctx, x, env), at('stopped', { x, env })); cases++ }
      for (const [n, [id, revision]] of org.caps.entries()) if (r.yes(0.25)) {
        same(states[n], await before.capabilityState(ctx, id, revision, { envId: env, taskScope }), at('state', { id, revision, env, taskScope }))
        const [cap] = await ctx.tx.rows('SELECT * FROM capability_versions WHERE org_id=app_org() AND capability_id=$1 AND revision=$2', [id, revision]), form = org.forms.find((f) => f[2] === id && f[3] === revision)
        const how: Target = { taskScope, promoting: r.yes(0.6), ...(r.yes(0.5) ? { accepting: r.yes(0.5) } : {}), ...(form && r.yes(0.7) ? { delivery: { type: 'delivery', id: form[0], revision: 1 } } : {}) }, a = await evaluate(ctx, cap!, { ...how, envId: env }), b = await before.evaluate(ctx, cap!, { ...how, envId: env })
        const plain = (e: before.Evaluation | typeof a) => ({ reasons: e.blockers, nodes: e.nodes.map(nodeRef).sort(), available: e.closure.available, assets: e.closure.assets.map((x) => JSON.stringify(x)).sort(), blocked: e.closure.blocked.map((x) => `${nodeRef(x.node)} ${x.reason}`).sort(), candidates: e.candidates.map(nodeRef).sort(), passes: e.passes, covered: e.covered, needsReview: e.needsReview, notices: e.notices })
        same(plain(a), plain(b), at('evaluate', { id, revision, env, how })); cases++
      }
      for (const x of nodes.filter((y) => y.type === 'asset' && r.yes(0.2))) {
        const how: Target = { promoting: true, accepting: r.yes(0.7), redating: r.yes(0.3) }, plain = (i: Awaited<ReturnType<typeof inspect>> | Awaited<ReturnType<typeof before.inspect>>) => ({ reasons: i.blockers, candidates: i.candidates.map(nodeRef).sort(), passes: i.passes(() => true), gone: i.gone, notices: i.notices })
        same(plain(await inspect(ctx, x, { ...how, envId: env })), plain(await before.inspect(ctx, x, { ...how, envId: env })), at('inspect', { x, env, how })); cases++
      }
      same([...await unjudged(ctx, nodes, env)], [...await before.unjudged(ctx, nodes, env)], at('unjudged', env))
      const parts = nodes.filter((x) => x.type === 'asset')
      same([...await lacking(ctx, parts)].sort(), [...await before.lacking(ctx, parts)].sort(), at('lacking', null))
      same(await outdated(ctx, parts), await before.outdated(ctx, parts), at('outdated', null))
      const some = parts.filter(() => r.yes(0.5)); same([...await doubtful(ctx, some, env)], [...await before.doubtful(ctx, some, env)], at('doubtful', env))
      const closures = await requiredClosures(ctx, nodes)
      for (const [i, x] of nodes.entries()) if (r.yes(0.1)) { const old = await before.requiredClosure(ctx, x), flat = (c: typeof old) => ({ available: c.available, assets: c.assets.map((a) => `${a.id}@${a.revision}`).sort(), blocked: c.blocked.map((b) => `${nodeRef(b.node)} ${b.reason}`).sort() }); same(flat(closures[i]!), flat(old), at('closure', x)) }
      cases += 5
    })))
  }
  t.diagnostic(`${cases} answers compared, ${listed} cards: ${[...seen].sort().map(([k, n]) => `${k} ${n}`).join(', ')}`)
  // A comparison of nothing but empty or unusable answers would prove little.
  if (!process.env['SEED']) for (const k of ['recommended', 'verified', 'unverified', 'suspended', 'quarantined', 'disputed', 'failed', 'unavailable', 'newer', 'delivery']) assert.ok(seen.get(k), `no card was ever ${k}`)
  assert.ok(cases >= 300)
})

/** `n` more capabilities with 85 versions each, the newest approved and in need of the same part. */
async function many(w: World, from: number, to: number) {
  await w.sql(`INSERT INTO capabilities(org_id,capability_id,maintainer_id) SELECT 'studio','cm'||i,'user_mei' FROM generate_series($1::int,$2::int) i`, [from, to])
  await w.sql(`INSERT INTO capability_versions(org_id,capability_id,revision,title,scope,author_id,applicability,status,verified_at) SELECT 'studio','cm'||i,r,'Demo '||i,'scope','user_lin','{"task_kinds":["studio_review"]}',CASE WHEN r=85 THEN CASE i%5 WHEN 4 THEN 'candidate' ELSE 'verified' END ELSE 'retired' END,'2026-12-15' FROM generate_series($1::int,$2::int) i, generate_series(1,85) r`, [from, to])
  await w.sql(`INSERT INTO links(org_id,link_id,src_type,src_id,src_rev,dst_type,dst_id,dst_rev,relation,requirement,basis,position,created_by,created_at) SELECT 'studio','linkcm'||i,'capability','cm'||i,85,'asset',CASE i%4 WHEN 3 THEN 'knowledge' ELSE 'skill' END,1,'depends_on','required','synthetic',0,'user_mei','2026-12-14' FROM generate_series($1::int,$2::int) i`, [from, to])
  await w.sql(`INSERT INTO reviews(org_id,review_id,env_id,target_type,target_id,target_rev,sample_digest,rubric_ref,reviewer_id,reviewer_kind,independent,verdict,reasons,holdout,cases,created_at) SELECT 'studio','rcm'||i||'-'||k,'env-a','capability','cm'||i,85,'s','judgment@1','user_r'||k,'human',true,CASE WHEN i%6=5 AND k=2 THEN 'fail' ELSE 'pass' END,'x',true,'[{"id":"c","result":"pass","must_pass":true}]','2026-12-16' FROM generate_series($1::int,$2::int) i, generate_series(1,2) k`, [from, to])
  await w.sql(`INSERT INTO defaults(org_id,capability_id,task_scope,env_id,capability_revision,status,updated_by) SELECT 'studio','cm'||i,'studio_review','env-a',85,CASE i%7 WHEN 6 THEN 'suspended' ELSE 'active' END,'user_mei' FROM generate_series($1::int,$2::int) i WHERE i%2=0`, [from, to])
  await w.sql(`INSERT INTO adaptation_state(org_id,capability_id,capability_revision,env_id,task_scope,state) SELECT 'studio','cm'||i,85,'env-a','studio_review',CASE i%8 WHEN 7 THEN 'quarantined' ELSE 'verified' END FROM generate_series($1::int,$2::int) i`, [from, to])
}

test('60 capabilities with 85 versions each cost as many questions to the database as 20, for whoever asks', async (t) => {
  const w = await world(), who = Object.entries(await people(w))
  await judgeAll(w)
  await w.sql(`INSERT INTO environments(org_id,env_id,provider,model,model_revision,client,client_version,tools_digest,config_digest,confidence,fingerprint,reported_by) VALUES ('studio','env-a','p','m','r1','codex','1','t','c','reported','env-a','user_mei')`)
  let calls = 0
  const query = pg.Client.prototype.query as (...a: unknown[]) => unknown
  t.after(() => { pg.Client.prototype.query = query as any })
  pg.Client.prototype.query = function (this: pg.Client, ...a: unknown[]) { calls++; return query.apply(this, a) } as any
  const asks: [string, object, number][] = [['get_capability', { task_kind: 'studio_review', limit: 3 }, 45], ['get_capability', { task_kind: 'studio_review', env_id: 'env-a' }, 45], ['get_capability', { env_id: 'env-a', limit: 50 }, 45],
    ['search_assets', { env_id: 'env-a', limit: 50 }, 60], ['suggest_assets', { task_kind: 'subtitle_check', env_id: 'env-a', explicit: true }, 80]]
  const costs = async () => { const out: Record<string, number> = {}; for (const [name, s] of who) for (const [op, q, most] of asks) { calls = 0; await s.call(op, q); out[`${name} ${op} ${JSON.stringify(q)}`] = calls; assert.ok(calls < most, `${calls} questions for ${op} ${JSON.stringify(q)}, asked by the ${name}`) } return out }
  await many(w, 1, 20); const few = await costs()
  await many(w, 21, 60)
  // Which cards are on the page decides whether there is anything to ask about newer versions of their parts. Nothing else may differ.
  for (const [what, n] of Object.entries(await costs())) assert.ok(Math.abs(n - few[what]!) <= 4, `${what} took ${few[what]} questions with 20 capabilities and ${n} with 60`)
  const got = await who[0]![1].raw('get_capability', { task_kind: 'studio_review', env_id: 'env-a', limit: 50 }), states = new Set(got.data.items.map((x: any) => x.recommendation.status))
  assert.equal(got.data.items.length, 50); assert.ok(got.next_cursor); for (const s of ['recommended', 'disputed', 'suspended', 'quarantined', 'verified']) assert.ok(states.has(s), `none of them is ${s}, only ${[...states]}`)
  t.diagnostic(Object.entries(few).map(([k, n]) => `${n} ${k}`).join('\n'))
})
