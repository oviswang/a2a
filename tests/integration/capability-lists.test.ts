/** Reading many capabilities at once gives, word for word, what reading them one after the other gave, and costs the same few questions however many there are. */
import test from 'node:test'
import { byColleague } from './second-author.ts'
import assert from 'node:assert/strict'
import pg from 'pg'
import { world, type Session, type World } from '../harness.ts'
import { execute } from '#core/execute.ts'
import { AppError } from '#core/errors.ts'
import type { Ctx, Op } from '#core/types.ts'
import { lacking, outdated, requiredClosure, requiredClosures, type Node } from '#domain/access.ts'
import { contestedWithin, doubtful } from '#domain/assets/caution.ts'
import { nodeRef, unjudged } from '#domain/capabilities/graph.ts'
import { capabilityStates, evaluate, inspect, stoppedAll, voidedWhole, type Target } from '#domain/capabilities/state.ts'
import { findCapabilities, type CapabilityQuery } from '#domain/capabilities/view.ts'
import * as before from '../before/capabilities.ts'
import { chance, ENVS, fill, TASKS } from '../before/organization.ts'
import { judgeAll } from './assets-fixtures.ts'

/** Runs `look` as this person, authorized and isolated like any operation, in one transaction. */
async function as<T>(w: World, s: Session, look: (ctx: Ctx) => Promise<T>): Promise<T> {
  let out: { found: T } | { problem: unknown } | undefined
  await execute(w.env, s.principal, { name: 'compare', title: 'compare', scope: 'org', write: false, description: '', input: { type: 'object' }, output: {}, handler: async (ctx: Ctx) => { out = await look(ctx).then((found) => ({ found }), (problem: unknown) => ({ problem })); return {} } } as unknown as Op, {})
  // Whatever went wrong would otherwise come out as a mere failure of the service.
  if (!out || 'problem' in out) throw out?.problem
  return out.found
}
/** The answer, or how it was refused. */
const told = async (p: Promise<unknown>): Promise<unknown> => JSON.parse(JSON.stringify(await p.catch((e: unknown) => { if (e instanceof AppError) return { refused: e.code, message: e.message }; throw e })))
/** The old queries left open in which order several unusable parts are reported. Everything else has to come in the same order. They did not say either how a sample leaked. */
const ordered = (x: any): any => (Array.isArray(x) ? x.map(ordered) : !x || typeof x !== 'object' ? x : Object.fromEntries(Object.entries(x).filter(([k]) => k !== 'leak_reason').map(([k, v]) => [k, k === 'reasons' && Array.isArray(v) ? [...v].map((r) => JSON.stringify(r)).sort() : ordered(v)])))
const same = (now: unknown, then: unknown, what: unknown) => assert.deepEqual(ordered(now), ordered(then), JSON.stringify(what))

async function people(w: World) {
  await byColleague(w)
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
    const org = await fill(w, Number(process.env['SEED'] ?? 15) + seed, 9), nodes: Node[] = [...org.caps.map(([id, revision]) => ({ type: 'capability' as const, id, revision })), ...org.parts.map(([id, revision]) => ({ type: 'asset' as const, id, revision })), ...org.forms.map(([id, revision]) => ({ type: 'delivery' as const, id, revision }))]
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
      const left = await unjudged(ctx, nodes, env)
      same([...left], [...await before.unjudged(ctx, nodes, env)], at('unjudged', env))
      if (left.size) seen.set('left to judge', (seen.get('left to judge') ?? 0) + left.size)
      const parts = nodes.filter((x) => x.type === 'asset')
      same([...await lacking(ctx, parts)].sort(), [...await before.lacking(ctx, parts)].sort(), at('lacking', null))
      same(await outdated(ctx, parts), await before.outdated(ctx, parts), at('outdated', null))
      const some = parts.filter(() => r.yes(0.5)); same([...await doubtful(ctx, some, env)], [...await before.doubtful(ctx, some, env)], at('doubtful', env))
      const voided = (await voidedWhole(ctx.tx, parts, env)).sort(); same(voided, (await before.voidedWhole(ctx.tx, parts, env)).sort(), at('approved with something void', env)); if (voided.length) seen.set('void', voided.length)
      const closures = await requiredClosures(ctx, nodes)
      for (const [i, x] of nodes.entries()) if (r.yes(0.1)) { const old = await before.requiredClosure(ctx, x), flat = (c: typeof old) => ({ available: c.available, assets: c.assets.map((a) => `${a.id}@${a.revision}`).sort(), blocked: c.blocked.map((b) => `${nodeRef(b.node)} ${b.reason}`).sort() }); same(flat(closures[i]!), flat(old), at('closure', x)) }
      cases += 6
    })))
  }
  t.diagnostic(`${cases} answers compared, ${listed} cards: ${[...seen].sort().map(([k, n]) => `${k} ${n}`).join(', ')}`)
  // A comparison of nothing but empty or unusable answers would prove little.
  if (!process.env['SEED']) for (const k of ['recommended', 'verified', 'unverified', 'suspended', 'quarantined', 'disputed', 'failed', 'unavailable', 'newer', 'delivery', 'left to judge', 'void']) assert.ok(seen.get(k), `nothing was ever ${k}`)
  assert.ok(cases >= 300)
})

test('a chain that is too long, a wide one and a circle are judged as before', async () => {
  const w = await world(), { member } = await people(w)
  const put = async (ids: string[], links: [string, string][]) => {
    await w.sql(`INSERT INTO assets(org_id,asset_id,kind,maintainer_id) SELECT 'studio',i,'skill','user_mei' FROM unnest($1::text[]) i`, [ids])
    await w.sql(`INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,payload,digest,applicability,status,verified_at,base_revision) SELECT 'studio',i,1,'skill',i,'user_lin','lin','org','r','studio-internal-demo','{}','d','{}','verified','2026-12-14',0 FROM unnest($1::text[]) i`, [ids])
    await w.sql(`INSERT INTO links(org_id,link_id,src_type,src_id,src_rev,dst_type,dst_id,dst_rev,relation,requirement,basis,created_by) SELECT 'studio','l-'||a||b,'asset',a,1,'asset',b,1,'depends_on','required','x','user_mei' FROM unnest($1::text[],$2::text[]) l(a,b)`, [links.map((l) => l[0]), links.map((l) => l[1])])
  }
  const ids = (name: string, n: number) => Array.from({ length: n }, (_, i) => `${name}-${i}`), chain = ids('chain', 40), wide = ids('wide', 45), ring = ids('ring', 3)
  await put(chain, chain.slice(1).map((x, i) => [chain[i]!, x])); await put(wide, wide.slice(1).map((x) => [wide[0]!, x])); await put(ring, ring.map((x, i) => [x, ring[(i + 1) % 3]!]))
  await as(w, member, async (ctx) => {
    const start = ['chain-0', 'chain-7', 'chain-8', 'chain-30', 'wide-0', 'ring-1', 'skill'].map((id): Node => ({ type: 'asset', id, revision: 1 })), plain = (c: Awaited<ReturnType<typeof requiredClosure>>) => ({ available: c.available, assets: c.assets.map((a) => a.id).sort(), blocked: c.blocked.map((b) => `${b.node.id} ${b.reason}`).sort() })
    const now = (await requiredClosures(ctx, start)).map(plain)
    assert.deepEqual(now.map((c) => c.available), [false, false, true, true, true, true, true]); assert.deepEqual(now[0]!.blocked, ['chain-32 depth'])
    for (const [i, n] of start.entries()) { same(now[i], plain(await before.requiredClosure(ctx, n)), n); same(plain(await requiredClosure(ctx, n)), now[i], n) }
    assert.deepEqual((await requiredClosures(ctx, [start[0]!, start[0]!])).map((c) => c.available), [false, false], 'asked twice')
  })
})

test('a recommendation that is suspended, or that somebody may not see, never gives way to an older version', async () => {
  const w = await world(), who = await people(w)
  await w.sql(`INSERT INTO environments(org_id,env_id,provider,model,model_revision,client,client_version,tools_digest,config_digest,confidence,fingerprint,reported_by) VALUES ('studio','env-a','p','m','r1','codex','1','t','c','reported','env-a','user_mei')`)
  await w.sql(`INSERT INTO capabilities(org_id,capability_id,maintainer_id) SELECT 'studio',i,'user_mei' FROM unnest('{hidden,paused}'::text[]) i`)
  await w.sql(`INSERT INTO capability_versions(org_id,capability_id,revision,title,scope,author_id,applicability,status,verified_at) SELECT 'studio',i,r,i,'scope','user_mei','{"task_kinds":["studio_review"]}',CASE WHEN i='hidden' AND r=2 THEN 'candidate' ELSE 'verified' END,'2026-12-15' FROM unnest('{hidden,paused}'::text[]) i, generate_series(1,3) r WHERE i='paused' OR r<3`)
  await w.sql(`INSERT INTO defaults(org_id,capability_id,task_scope,env_id,capability_revision,status,updated_by) VALUES ('studio','hidden','studio_review','env-a',2,'active','user_mei'),('studio','paused','studio_review','env-a',2,'suspended','user_mei')`)
  for (const [name, seen] of [['member', ['paused@2 suspended']], ['maintainer', ['hidden@2 unverified', 'paused@2 suspended']]] as const) for (const read of [before.findCapabilities, findCapabilities]) {
    const { items } = await as(w, who[name], (ctx) => read(ctx, { task_kind: 'studio_review', env_id: 'env-a' }))
    assert.deepEqual(items.map((x: any) => `${x.ref} ${x.recommendation.status}`).sort(), seen, name)
  }
})

test('a hard failure of one form in an experiment counts against that form, there, and not against the method', async () => {
  const w = await world(), { owner } = await people(w)
  await w.sql(`INSERT INTO environments(org_id,env_id,provider,model,model_revision,client,client_version,tools_digest,config_digest,confidence,fingerprint,reported_by) SELECT 'studio',e,'p','m','r1','codex','1','t','c','reported',e,'user_mei' FROM unnest('{env-a,env-b}'::text[]) e`)
  await w.sql(`INSERT INTO capabilities(org_id,capability_id,maintainer_id) VALUES ('studio','method','user_mei')`)
  await w.sql(`INSERT INTO capability_versions(org_id,capability_id,revision,title,scope,author_id,applicability,status,verified_at) VALUES ('studio','method',1,'method','scope','user_lin','{}','verified','2026-12-15')`)
  await w.sql(`INSERT INTO delivery_versions(org_id,delivery_variant_id,revision,capability_id,capability_revision,form,template,required_checks,est_tokens,digest,created_by) SELECT 'studio',f,1,'method',1,'full','t','{}',5,f,'user_mei' FROM unnest('{form,other}'::text[]) f`)
  await w.sql(`INSERT INTO eval_plans(org_id,plan_id,experiment,capability_id,doc,digest,arms,sample_digest,rubric_ref,max_calls,max_cost_minor,currency,max_minutes,deadline,created_by,env_ids,tasks,repeats)
    VALUES ('studio','plan','M','method','{"capability_ref":"method@1","deliveries":{"M1":"form@1"}}','d','{M1,M2}','s','judgment@1',5,5,'CNY',5,'2027-01-05','user_mei','{env-a}','{t}',1)`)
  await w.sql(`INSERT INTO eval_runs(org_id,plan_id,env_id,task,arm,repeat,attempt,run_id,state,hard_failure) VALUES ('studio','plan','env-a','t','M1',1,1,'run','recorded',true)`)
  await as(w, owner, async (ctx) => {
    const [cap] = await ctx.tx.rows(`SELECT * FROM capability_versions WHERE org_id=app_org() AND capability_id='method'`)
    for (const [form, envId, failed] of [['form', 'env-a', true], ['form', 'env-b', false], ['other', 'env-a', false], [null, 'env-a', false]] as const) {
      const how: Target & { envId: string } = { envId, ...(form ? { delivery: { type: 'delivery', id: form, revision: 1 } } : {}) }, now = (await evaluate(ctx, cap!, how)).blockers
      assert.equal(now.some((b) => b.code === 'hard_failure'), failed, `${form} in ${envId}`); same(now, (await before.evaluate(ctx, cap!, how)).blockers, { form, envId })
    }
  })
})

test('what is said of one capability does not change with what else is on the list', async () => {
  const w = await world(), { member, owner } = await people(w)
  await w.sql(`INSERT INTO environments(org_id,env_id,provider,model,model_revision,client,client_version,tools_digest,config_digest,confidence,fingerprint,reported_by) SELECT 'studio',e,'p','m','r1','codex','1','t','c','reported',e,'user_mei' FROM unnest('{env-a,env-b}'::text[]) e`)
  await w.sql(`INSERT INTO capabilities(org_id,capability_id,maintainer_id) SELECT 'studio',i,'user_mei' FROM unnest('{ruled,other}'::text[]) i`)
  await w.sql(`INSERT INTO capability_versions(org_id,capability_id,revision,title,scope,author_id,applicability,status,verified_at) SELECT 'studio',i,1,i,'scope','user_mei','{}','verified','2026-12-15' FROM unnest('{ruled,other}'::text[]) i`)
  // Of `ruled`: a pass for no environment in particular, an objection in env-a, and a ruling there. In env-b somebody objects to `other`, and to nothing else.
  await w.sql(`INSERT INTO reviews(org_id,review_id,env_id,target_type,target_id,target_rev,sample_digest,rubric_ref,reviewer_id,reviewer_kind,independent,verdict,reasons,holdout,cases) SELECT 'studio',r,e,'capability',c,1,'s','judgment@1','user_'||r,'human',true,v,'x',true,'[]' FROM (VALUES ('pass',NULL,'ruled','pass'),('fail','env-a','ruled','fail'),('elsewhere','env-b','other','fail')) x(r,e,c,v)`)
  await w.sql(`INSERT INTO adjudications(org_id,adjudication_id,target_type,target_id,target_rev,sample_digest,adjudicator_id,verdict,reasons,settles) VALUES ('studio','a','capability','ruled',1,'s','user_kim','fail','x','{pass,fail}')`)
  for (const s of [member, owner]) await as(w, s, async (ctx) => {
    const ruled: Node = { type: 'capability', id: 'ruled', revision: 1 }, other: Node = { type: 'capability', id: 'other', revision: 1 }
    for (const env_id of ['env-a', 'env-b']) {
      const alone = ((await findCapabilities(ctx, { env_id, capability_id: 'ruled' })).items[0] as any).recommendation, listed = ((await findCapabilities(ctx, { env_id })).items as any[]).find((x) => x.capability_id === 'ruled').recommendation
      assert.deepEqual(listed, alone, env_id); assert.equal(alone.status, env_id === 'env-a' ? 'failed' : 'unverified')
      same(await findCapabilities(ctx, { env_id }), await before.findCapabilities(ctx, { env_id }), env_id)
      // Whoever uses it is not told to stop, and it is not set aside, because of the other one.
      assert.equal((await stoppedAll(ctx, [ruled, other], env_id)).get(nodeRef(ruled)) ?? null, await before.stopped(ctx, ruled, env_id))
      assert.equal((await contestedWithin(ctx, [ruled, other], env_id)).has(nodeRef(ruled)), env_id === 'env-a')
    }
  })
})

test('versions that somebody was not asked to review are not even read for them', async (t) => {
  const w = await world(), who = await people(w)
  await w.sql(`INSERT INTO capabilities(org_id,capability_id,maintainer_id) VALUES ('studio','open','user_mei'),('studio','closed','user_mei')`)
  await w.sql(`INSERT INTO capability_versions(org_id,capability_id,revision,title,scope,author_id,applicability,status) SELECT 'studio',c,r,c,'scope','user_lin','{}',CASE WHEN c='open' AND r=1 THEN 'verified' ELSE 'candidate' END FROM unnest('{open,closed}'::text[]) c, generate_series(1,500) r`)
  // The part that kim is asked to review is needed by a part of version 400, not by the version itself.
  await w.sql(`INSERT INTO assets(org_id,asset_id,kind,maintainer_id) SELECT 'studio',i,'skill','user_mei' FROM unnest('{inner,outer}'::text[]) i`)
  await w.sql(`INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,payload,digest,applicability,status,verified_at,base_revision) SELECT 'studio',i,1,'skill',i,'user_lin','lin','org','r','studio-internal-demo','{}','d','{}','verified','2026-12-14',0 FROM unnest('{inner,outer}'::text[]) i`)
  await w.sql(`INSERT INTO links(org_id,link_id,src_type,src_id,src_rev,dst_type,dst_id,dst_rev,relation,requirement,basis,created_by) SELECT 'studio','l'||c||r,'capability',c,r,'asset',CASE r WHEN 400 THEN 'outer' ELSE 'skill' END,1,'depends_on','required','x','user_mei' FROM unnest('{open,closed}'::text[]) c, generate_series(1,500) r
    UNION ALL SELECT 'studio','l','asset','outer',1,'asset','inner',1,'depends_on','required','x','user_mei'`)
  await w.sql(`INSERT INTO grants(org_id,grant_id,asset_id,revision,user_id,actions,purpose,created_by) VALUES ('studio','g','inner',NULL,'user_kim','{review}','x','user_mei')`)
  let read = 0
  const query = pg.Client.prototype.query as (...a: unknown[]) => any
  t.after(() => { pg.Client.prototype.query = query as any })
  pg.Client.prototype.query = async function (this: pg.Client, ...a: unknown[]) { const r = await query.apply(this, a); read += r?.rows?.length ?? 0; return r } as any
  // An organization with thousands of such versions made ten members who looked at once end the whole service for lack of memory.
  for (const [name, seen] of [['member', ['open@1']], ['reviewer', ['open@400', 'closed@400']], ['author', ['open@500', 'closed@500']], ['maintainer', ['open@500', 'closed@500']]] as const) {
    read = 0
    const { items } = await as(w, who[name], (ctx) => findCapabilities(ctx, {}))
    assert.deepEqual(items.map((x) => x.ref).filter((ref) => /^(open|closed)@/.test(ref)).sort(), [...seen].sort(), name); assert.ok(read < 200, `${read} rows read for the ${name}`)
  }
  await w.sql(`UPDATE grants SET status='revoked' WHERE grant_id='g'`)
  assert.deepEqual((await as(w, who.reviewer, (ctx) => findCapabilities(ctx, {}))).items.map((x) => x.ref).filter((ref) => /^(open|closed)@/.test(ref)), ['open@1'])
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
  // What waits for the person is told once a day. Here it is asked every time, or the first answer alone would carry its cost.
  const costs = async () => { const out: Record<string, number> = {}; for (const [name, s] of who) for (const [op, q, most] of asks) { await w.sql('DELETE FROM attention_told'); calls = 0; await s.call(op, q); out[`${name} ${op} ${JSON.stringify(q)}`] = calls; assert.ok(calls < most, `${calls} questions for ${op} ${JSON.stringify(q)}, asked by the ${name}`) } return out }
  await many(w, 1, 20); const few = await costs()
  await many(w, 21, 60)
  // Which cards are on the page decides whether there is anything to ask about newer versions of their parts. Nothing else may differ.
  for (const [what, n] of Object.entries(await costs())) assert.ok(Math.abs(n - few[what]!) <= 4, `${what} took ${few[what]} questions with 20 capabilities and ${n} with 60`)
  const got = await who[0]![1].raw('get_capability', { task_kind: 'studio_review', env_id: 'env-a', limit: 50 }), states = new Set(got.data.items.map((x: any) => x.recommendation.status))
  assert.equal(got.data.items.length, 50); assert.ok(got.next_cursor); for (const s of ['recommended', 'disputed', 'suspended', 'quarantined', 'verified']) assert.ok(states.has(s), `none of them is ${s}, only ${[...states]}`)
  t.diagnostic(Object.entries(few).map(([k, n]) => `${n} ${k}`).join('\n'))
})

test('too wide a kind of work with many recommendations costs as many questions as one with a few', async (t) => {
  const w = await world(), zhou = await w.session('zhou', 'codex', 'studio')
  let calls = 0
  const query = pg.Client.prototype.query as (...a: unknown[]) => unknown
  t.after(() => { pg.Client.prototype.query = query as any })
  pg.Client.prototype.query = function (this: pg.Client, ...a: unknown[]) { calls++; return query.apply(this, a) } as any
  await w.sql(`INSERT INTO environments(org_id,env_id,provider,model,model_revision,client,client_version,tools_digest,config_digest,confidence,fingerprint,reported_by) VALUES ('studio','env-a','p','m','r1','codex','1','t','c','reported','env-a','user_mei')`)
  // Every method has a name, a narrower kind of work and a recommended capability of its own. The first ones failed their review since, so they are looked at and passed over.
  const add = async (from: number, to: number) => {
    const word = `translate(md5(i::text),'0123456789','ghijklmnop')`
    await w.sql(`INSERT INTO assets(org_id,asset_id,kind,maintainer_id) SELECT 'studio','wm'||i,'skill','user_mei' FROM generate_series($1::int,$2::int) i`, [from, to])
    await w.sql(`INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,payload,digest,applicability,status,verified_at,base_revision) SELECT 'studio','wm'||i,1,'skill',${word},'user_lin','lin','org','r','studio-internal-demo','{"steps":"x"}','d'||i,jsonb_build_object('task_kinds',jsonb_build_array('wide',${word})),'verified','2026-12-14',0 FROM generate_series($1::int,$2::int) i`, [from, to])
    await w.sql(`INSERT INTO capabilities(org_id,capability_id,maintainer_id) SELECT 'studio','wc'||i,'user_mei' FROM generate_series($1::int,$2::int) i`, [from, to])
    await w.sql(`INSERT INTO capability_versions(org_id,capability_id,revision,title,scope,author_id,applicability,status,verified_at) SELECT 'studio','wc'||i,1,'c','scope','user_lin','{"task_kinds":["wide"]}',CASE WHEN i>5 THEN 'verified' ELSE 'suspended' END,'2026-12-15' FROM generate_series($1::int,$2::int) i`, [from, to])
    await w.sql(`INSERT INTO links(org_id,link_id,src_type,src_id,src_rev,dst_type,dst_id,dst_rev,relation,requirement,basis,created_by) SELECT 'studio','wl'||i,'capability','wc'||i,1,'asset','wm'||i,1,'depends_on','required','x','user_mei' FROM generate_series($1::int,$2::int) i`, [from, to])
    await w.sql(`INSERT INTO defaults(org_id,capability_id,task_scope,env_id,capability_revision,status,updated_by) SELECT 'studio','wc'||i,'wide','env-a',1,'active','user_mei' FROM generate_series($1::int,$2::int) i`, [from, to])
  }
  const ask = async () => { calls = 0; const r = await zhou.call('suggest_assets', { task_kind: 'wide', env_id: 'env-a', explicit: true }); return { r, calls } }
  await add(1, 10); const few = await ask()
  await add(11, 60); const many = await ask()
  for (const { r } of [few, many]) { assert.ok(r.too_wide.task_kinds.length); assert.equal(r.cards.length, 3); for (const c of r.cards) { assert.ok(c.why.includes('组织当前的默认方案')); assert.ok(Number(c.ref.slice(2, -2)) > 5, `${c.ref} was stopped`) } }
  assert.ok(Math.abs(many.calls - few.calls) <= 4 && many.calls < 80, `${few.calls} questions with 10 methods and ${many.calls} with 60`)
  t.diagnostic(`${few.calls} and ${many.calls}`)
})
