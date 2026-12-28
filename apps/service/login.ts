/** Browser sign-in for the trusted pages. A browser session is never derived from an access token, or the reverse. */
import type { Request, Response } from 'express'
import * as oidc from 'openid-client'
import type { Env } from '#core/types.ts'
import { fail, type Code } from '#core/errors.ts'
import { newId, newSecret, plainName, sha256 } from '#core/util.ts'
import type { ServiceConfig } from './config.ts'
import { html } from './html.ts'
import { inLang } from './language.ts'

export interface WebSession { userId: string; alias: string; csrf: string }
const HOURS = 12
/** Sign-ins one browser may have under way: several links, opened one after the other. */
const AT_ONCE = 8
/** Same issuer as scripts/seed.ts, so the dev page signs in the seeded people. */
const DEV_ISSUER = 'https://login.demo.invalid'
export const DEV_PEOPLE = ['lin', 'zhou', 'mei']

export function readCookie(req: Request, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(/;\s*/)) if (part.startsWith(`${name}=`)) return part.slice(name.length + 1)
  return undefined
}
/** Only our own trusted pages may follow a login. */
export const safeNext = (v: unknown): string => typeof v === 'string' && /^\/(connections|confirm|(consent|confirm|bind|exports|connectors)\/[\w-]{1,80}|do(\/platform|\/(invite|people|exports|licenses)(\/[\w-]{1,80})?|\/(access|recommend)(\/[a-z0-9][a-z0-9._-]{0,79}(\/[\w-]{1,80})?)?|\/(all|leave)\/[\w-]{1,80}|\/join\/[\w-]{1,80}|\/(proposal|question|report)\/[\w-]{1,80}|\/version\/[a-z0-9][a-z0-9._-]{0,79}@[1-9]\d{0,8}(\/[\w-]{1,80}(\/(accepted|checked))?)?)?)$/.test(v) ? v : '/signed-in'

export function createLogin(env: Env, config: ServiceConfig) {
  const secure = config.appOrigin.startsWith('https:')
  // __Host- stops a sibling subdomain from planting either cookie.
  const names = { session: `${secure ? '__Host-' : ''}a2a_session`, login: `${secure ? '__Host-' : ''}a2a_login` }
  const cookie = { httpOnly: true, secure, sameSite: 'lax' as const, path: '/' }
  const db = env.db

  let discovered: Promise<oidc.Configuration> | undefined
  const upstream = () => {
    const u = config.upstream; if (!u) return fail('UNAVAILABLE', '登录服务没有配置。')
    return discovered ??= oidc.discovery(new URL(u.issuer), u.clientId, u.clientSecret, undefined, { execute: !config.production && u.issuer.startsWith('http:') ? [oidc.allowInsecureRequests] : [] })
      .catch((e) => { discovered = undefined; env.log('login.discovery_failed', { name: (e as Error).name }); return fail('UNAVAILABLE', '登录服务暂时不可用，请稍后再试。') })
  }

  /** One cookie for each sign-in, so that two at once do not end each other. It also holds the page the person wanted, for when the sign-in itself is over. */
  const cookieOf = (state: string) => `${names.login}_${sha256(state).slice(0, 12)}`
  const underWay = (req: Request) => (req.headers.cookie ?? '').split(/;\s*/).map((c) => c.split('=')[0]!).filter((n) => n.startsWith(`${names.login}_`))
  async function start(res: Response, next: string) {
    const id = newSecret(), s = { state: newSecret(), nonce: newSecret(), verifier: oidc.randomPKCECodeVerifier() }
    await db.tx({}, (tx) => tx.run(`INSERT INTO oauth_store(model,id,payload,expires_at) VALUES ('WebLogin',$1,$2,now()+interval '10 minutes')`, [sha256(id), JSON.stringify(s)]))
    for (const oldest of underWay(res.req).slice(0, 1 - AT_ONCE)) res.clearCookie(oldest, cookie)          // browsers send the oldest first
    res.cookie(cookieOf(s.state), `${id}.${Buffer.from(next).toString('base64url')}`, { ...cookie, maxAge: HOURS * 3600_000 })
    return s
  }
  /** One use: a replayed callback or form finds nothing. An answer with a state that this browser did not start touches nothing. */
  async function take(req: Request, res: Response, state: unknown): Promise<{ s: { state: string; nonce: string; verifier: string } | undefined; next: string }> {
    const [id, to = ''] = (typeof state === 'string' && readCookie(req, cookieOf(state)) || '').split('.'), next = safeNext(Buffer.from(to, 'base64url').toString())
    onwards(res, next)
    return { next, s: id ? (await db.tx({}, (tx) => tx.one(`DELETE FROM oauth_store WHERE model='WebLogin' AND id=$1 AND payload->>'state'=$2 AND expires_at>now() RETURNING payload`, [sha256(id), state])))?.['payload'] : undefined }
  }
  /** Shown if this sign-in fails: a page without a link would leave the person with nothing but the closed tab. */
  const onwards = (res: Response, next: string) => { res.locals['back'] = html`<p><a class="button" href="/login?next=${encodeURIComponent(next)}">${inLang(res)('重新登录', 'Sign in again')}</a></p>` }
  /** Nothing came of it. Somebody who is signed in all the same, such as after going back, is led on. */
  const orElse = async (req: Request, next: string, code: Code, message: string): Promise<string> => (await session(req) ? next : fail(code, message))
  async function session(req: Request): Promise<WebSession | undefined> {
    const token = readCookie(req, names.session); if (!token) return undefined
    return db.tx({}, async (tx) => {
      const s = await tx.one('SELECT user_id, csrf FROM web_sessions WHERE token_hash=$1 AND expires_at>$2', [sha256(token), env.now()])
      if (!s) return undefined
      await tx.setScope({ user: s['user_id'] })
      const u = await tx.one('SELECT alias FROM users WHERE id=$1', [s['user_id']])
      return u && { userId: s['user_id'], alias: u['alias'], csrf: s['csrf'] }
    })
  }
  async function signIn(req: Request, res: Response, who: { id: string; issuer: string; subject: string; alias: string; email: string | null }) {
    const token = newSecret(), before = await session(req)
    await db.tx({}, async (tx) => {
      const u = (await tx.one('SELECT id FROM upsert_user($1,$2,$3,$4,$5)', [who.id, who.issuer, who.subject, who.alias, who.email]))!['id']
      // The same person once more: the pages they have open keep working.
      await tx.run('INSERT INTO web_sessions(token_hash,user_id,csrf,expires_at) VALUES ($1,$2,$3,$4)', [sha256(token), u, before?.userId === u ? before!.csrf : newSecret(), new Date(env.now().getTime() + HOURS * 3600_000)])
    })
    res.cookie(names.session, token, { ...cookie, maxAge: HOURS * 3600_000 })
  }

  return {
    session,
    /** Returns the URL of the sign-in service, or the form state for the dev page. `another`: let the person pick, or they would be back with the account they just left. */
    async begin(res: Response, next: string, another = false): Promise<{ redirect: string } | { devState: string }> {
      onwards(res, next)
      if (config.devLogin) return { devState: (await start(res, next)).state }
      const as = await upstream(), s = await start(res, next)
      return { redirect: oidc.buildAuthorizationUrl(as, {
        redirect_uri: `${config.appOrigin}/login/callback`, scope: 'openid profile email', state: s.state, nonce: s.nonce,
        code_challenge: await oidc.calculatePKCECodeChallenge(s.verifier), code_challenge_method: 'S256', ...(another ? { prompt: 'select_account' } : {}),
      }).href }
    },
    async callback(req: Request, res: Response): Promise<string> {
      const { s, next } = await take(req, res, req.query['state']); if (!s) return orElse(req, next, 'INVALID', '登录已过期或已使用，请重新开始。')
      const as = await upstream()
      let claims: oidc.IDToken | undefined
      try {
        const tokens = await oidc.authorizationCodeGrant(as, new URL(req.originalUrl, config.appOrigin), { pkceCodeVerifier: s.verifier, expectedState: s.state, expectedNonce: s.nonce, idTokenExpected: true })
        claims = tokens.claims()
      } catch (e) { env.log('login.failed', { name: (e as Error).name }) }
      if (!claims) return orElse(req, next, 'UNAUTHENTICATED', '登录没有完成，请重新开始。')
      const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined), name = (v: unknown) => (typeof v === 'string' && [...plainName(v)].slice(0, 60).join('')) || undefined
      // Accounts are keyed by issuer and subject. An email is only ever an attribute, and only when verified.
      const email = claims['email_verified'] === true ? text(claims['email']) ?? null : null
      await signIn(req, res, { id: newId('user'), issuer: claims.iss, subject: claims.sub, alias: name(claims['name']) ?? name(claims['preferred_username']) ?? '成员', email })
      return next
    },
    async devSignIn(req: Request, res: Response, state: unknown, person: unknown): Promise<string> {
      if (!config.devLogin) return fail('NOT_FOUND', '没有找到可访问的内容。')
      const { s, next } = await take(req, res, state)
      if (!s) return fail('FORBIDDEN', '登录请求无效，请重新开始。')
      if (typeof person !== 'string' || !/^[a-z][a-z0-9_-]{0,30}$/.test(person)) return fail('INVALID', '请选择一个演示账号。')
      await signIn(req, res, { id: `user_${person}`, issuer: DEV_ISSUER, subject: person, alias: person, email: `${person}@demo.invalid` })
      return next
    },
    async signOut(req: Request, res: Response) {
      const token = readCookie(req, names.session)
      if (token) await db.tx({}, (tx) => tx.run('DELETE FROM web_sessions WHERE token_hash=$1', [sha256(token)]))
      for (const name of [names.session, ...underWay(req)]) res.clearCookie(name, cookie)
    },
  }
}
export type Login = ReturnType<typeof createLogin>
