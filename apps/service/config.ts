/** Typed settings from the environment. Problems are reported by key name only, never by value. */
import { generateKeyPairSync } from 'node:crypto'
import { CLIENT_KINDS, type ClientKind } from '#core/types.ts'
import { webhookUrl } from './alerts.ts'

export interface ServiceConfig {
  production: boolean
  databaseUrl: string
  port: number
  /** Trusted pages and the OAuth issuer live here. */
  appOrigin: string
  /** Audience of every access token. */
  mcpResource: string
  /** Where people sign in. Undefined only when devLogin is on. */
  upstream: { issuer: string; clientId: string; clientSecret: string } | undefined
  objectStore: string
  /** Set when objectStore is a bucket URL. */
  objectKeys: { id: string; secret: string; region: string } | undefined
  exportHours: number
  /** Minutes a pending approval, and a download button, stay usable. */
  confirmTtlMinutes: number
  downloadTtlMinutes: number
  /** Who may create organizations: everyone who can sign in, or only these verified emails and whole domains. Empty: nobody. */
  orgCreation: 'open' | string[]
  /** Kinds of client whose automatic lookup is stopped. */
  lookupOffFor?: ReadonlySet<ClientKind>
  schedulesOffFor?: ReadonlySet<ClientKind>
  /** The everyday tools and three helpers, or every tool, for all clients but a Companion. */
  toolList?: 'short' | 'full'
  /** Whether organizations can use what organization learning adds. off stops new things only. */
  orgLearning?: 'on' | 'off'
  /** Whether people may tell the A2A.FUN team something. Only `on` is on. */
  platformFeedback?: 'on' | 'off'
  /** Whether whole tables and long texts can be kept. Only `on` is on. */
  keepDocuments?: boolean
  /** Verified addresses in small letters that may open /do/team. Empty: there is no such page. */
  team?: string[]
  /** What the host says is running. */
  commit?: string | undefined
  maxOrgsPerPerson: number
  evalLimits: { maxCalls: number; maxCostMinor: number }
  /** Bytes one organization may store. 0: measured, not limited. */
  storageLimit: number
  connectorMasterKey: string | undefined
  cookieKeys: string[]
  jwks: { keys: Record<string, unknown>[] }
  devLogin: boolean
  /** Where alerts.ts sends what the operator should know at once. A secret: whoever has it can write there. Undefined: only the log. */
  alertWebhook?: URL | undefined
  /** How many reverse proxies in front of us append to X-Forwarded-For. */
  trustProxyHops: number
  accessTokenSeconds: number
  /** Requests per minute, counted in this process. */
  limits: { connection: number; org: number; ip: number }
}

const RESERVED = /(^|\.)(example|invalid|test|localhost|local|internal)$|(^|\.)example\.(com|net|org)$/
export const isLoopback = (host: string): boolean => ['localhost', '127.0.0.1', '[::1]'].includes(host)
export const DEFAULT_LIMITS = { connection: 300, org: 1500, ip: 120 }

export function loadConfig(e: Record<string, string | undefined> = process.env): ServiceConfig {
  const problems: string[] = [], get = (k: string) => e[k]?.trim() || undefined
  // Anything other people can reach is production, even when NODE_ENV was forgotten.
  const reachable = (k: string) => { const u = URL.parse(get(k) ?? ''); return !!u && !isLoopback(u.hostname) }
  const production = e['NODE_ENV'] === 'production' || reachable('APP_ORIGIN') || reachable('MCP_RESOURCE')
  const need = (k: string) => { const v = get(k); if (!v) problems.push(`${k} is required`); return v ?? '' }
  const int = (k: string, fallback: number, min = 0, max = 999_999_999_999) => {
    const v = get(k); if (v === undefined) return fallback
    if (!/^\d{1,12}$/.test(v)) problems.push(`${k} must be a non-negative integer`)
    else if (Number(v) < min || Number(v) > max) problems.push(`${k} must be from ${min} to ${max}`)
    return Number(v)
  }
  const url = (k: string, v: string): URL | undefined => {
    const u = URL.parse(v)
    if (!u || !/^https?:$/.test(u.protocol) || u.username || u.search || u.hash) { problems.push(`${k} must be a plain http(s) URL`); return undefined }
    if (production && u.protocol !== 'https:') problems.push(`${k} must use https in production`)
    if (production && (RESERVED.test(u.hostname) || /^[\d.]+$|^\[/.test(u.hostname))) problems.push(`${k} uses a placeholder or local host`)
    return u
  }

  const port = int('PORT', 8787)
  const origin = url('APP_ORIGIN', get('APP_ORIGIN') ?? (production ? need('APP_ORIGIN') : `http://127.0.0.1:${port}`))
  if (origin && origin.pathname !== '/') problems.push('APP_ORIGIN must not have a path')
  const appOrigin = origin?.origin ?? ''
  const mcpResource = url('MCP_RESOURCE', get('MCP_RESOURCE') ?? `${appOrigin}/mcp`)?.href ?? ''
  if (mcpResource && new URL(mcpResource).pathname !== '/mcp') problems.push('MCP_RESOURCE must end with /mcp')

  const devLogin = get('DEV_LOGIN') === '1'
  if (devLogin && production) problems.push('DEV_LOGIN must not be set in production')
  if (devLogin && origin && !isLoopback(origin.hostname)) problems.push('DEV_LOGIN only works on a loopback APP_ORIGIN')
  let upstream: ServiceConfig['upstream']
  if (!devLogin) {
    upstream = { issuer: need('OIDC_ISSUER'), clientId: need('OIDC_CLIENT_ID'), clientSecret: need('OIDC_CLIENT_SECRET') }
    if (upstream.issuer) url('OIDC_ISSUER', upstream.issuer)
  }

  const secret = (k: string, v: string) => { if (production && v.length < 32) problems.push(`${k} must be at least 32 characters`); return v }
  const cookieKeys = (production ? need('COOKIE_KEYS') : get('COOKIE_KEYS') ?? 'dev-only-cookie-key').split(',').map((k) => secret('COOKIE_KEYS', k.trim()))        // an empty entry would be accepted as a signing key
  const connectorMasterKey = production ? secret('CONNECTOR_MASTER_KEY', need('CONNECTOR_MASTER_KEY')) : get('CONNECTOR_MASTER_KEY')

  let jwks: ServiceConfig['jwks'] = { keys: [] }
  const rawJwks = production ? need('OAUTH_JWKS') : get('OAUTH_JWKS')
  if (rawJwks) {
    try { jwks = JSON.parse(rawJwks) } catch { /* reported below */ }
    if (!Array.isArray(jwks?.keys) || !jwks.keys.length || !jwks.keys.every((k) => k?.['d'])) problems.push('OAUTH_JWKS must be a JWK set of private keys')
  } else if (!production) jwks = devJwks()

  const objectStore = production ? need('OBJECT_STORE') : get('OBJECT_STORE') ?? 'file:///tmp/a2a-objects'
  let objectKeys: ServiceConfig['objectKeys']
  if (objectStore && !objectStore.startsWith('file:///')) {
    const u = url('OBJECT_STORE', objectStore)
    if (u && !/^\/[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(u.pathname)) problems.push('OBJECT_STORE must be file:///directory or https://endpoint/bucket')
    objectKeys = { id: need('OBJECT_STORE_KEY_ID'), secret: need('OBJECT_STORE_SECRET'), region: get('OBJECT_STORE_REGION') ?? 'auto' }
  }
  const hook = get('ALERT_WEBHOOK_URL'), alertWebhook = hook === undefined ? undefined : webhookUrl(hook)
  if (hook && !alertWebhook) problems.push('ALERT_WEBHOOK_URL must be an https URL with a public host name, without a user name in it')
  const databaseUrl = need('DATABASE_URL'), exportHours = int('EXPORT_TTL', 24)
  if (exportHours < 1) problems.push('EXPORT_TTL must be at least 1 hour')
  const evalLimits = { maxCalls: int('EVAL_MAX_CALLS', 0), maxCostMinor: int('EVAL_MAX_COST_MINOR', 0) }
  const storageLimit = int('ORG_STORAGE_MB', production ? 100 : 0) * 1024 * 1024
  // Forgotten, all people behind the proxy would share the limits of one address, and nobody would see why.
  if (production) need('TRUST_PROXY_HOPS')
  const trustProxyHops = int('TRUST_PROXY_HOPS', 0, 0, 5)
  const confirmTtlMinutes = int('CONFIRM_TTL_MINUTES', 10, 1, 60), downloadTtlMinutes = int('DOWNLOAD_TTL_MINUTES', 5, 1, 15), maxOrgsPerPerson = int('MAX_ORGS_PER_PERSON', 5, 1, 1000)
  // Whoever runs a public service has to decide this, not discover it.
  const creators = production ? need('ORG_CREATION') : get('ORG_CREATION') ?? 'open'
  const orgCreation = creators === 'open' ? creators : creators === 'closed' || !creators ? [] : creators.split(',').map((x) => x.trim().toLowerCase())
  if (orgCreation !== 'open' && !orgCreation.every((x) => /^([^\s@]*@)?([a-z0-9-]+\.)+[a-z0-9-]+$/.test(x))) problems.push('ORG_CREATION must be open, closed, or a comma separated list of emails and domains')

  const toolList = (production ? need('TOOL_LIST') : get('TOOL_LIST')) === 'full' ? 'full' : 'short'
  if (get('TOOL_LIST') && get('TOOL_LIST') !== toolList) problems.push('TOOL_LIST must be short or full')
  const orgLearning = (production ? need('ORG_LEARNING') : get('ORG_LEARNING')) === 'off' ? 'off' : 'on'
  if (get('ORG_LEARNING') && get('ORG_LEARNING') !== orgLearning) problems.push('ORG_LEARNING must be on or off')

  const keepDocuments = get('KEEP_DOCUMENTS') === 'on'
  if (get('KEEP_DOCUMENTS') && !['on', 'off'].includes(get('KEEP_DOCUMENTS')!)) problems.push('KEEP_DOCUMENTS must be on or off')
  const platformFeedback = get('PLATFORM_FEEDBACK') === 'on' ? 'on' : 'off', team = (get('TEAM_EMAILS')?.split(',') ?? []).map((x) => x.trim().toLowerCase())
  if (get('PLATFORM_FEEDBACK') && get('PLATFORM_FEEDBACK') !== platformFeedback) problems.push('PLATFORM_FEEDBACK must be on or off')
  if (!team.every((x) => /^[^\s@,]+@([a-z0-9-]+\.)+[a-z0-9-]+$/.test(x))) problems.push('TEAM_EMAILS must be empty or a comma separated list of whole email addresses')
  if (platformFeedback === 'on' && !team.length) problems.push('PLATFORM_FEEDBACK=on needs TEAM_EMAILS, or nobody could read what comes')
  const commit = /^[0-9a-f]{40}$/.exec(get('RENDER_GIT_COMMIT') ?? '')?.[0]

  const known = (x: string): x is ClientKind => (CLIENT_KINDS as readonly string[]).includes(x)
  const kinds = (name: string): Set<ClientKind> => {
    const all = (get(name)?.split(',') ?? []).map((x) => x.trim().toLowerCase())
    if (!all.every(known)) problems.push(`${name} must be empty or a comma separated list of ${CLIENT_KINDS.join(', ')}`)
    return new Set(all.filter(known))
  }
  const lookupOffFor = kinds('LOOKUP_OFF_FOR'), schedulesOffFor = kinds('SCHEDULES_OFF_FOR')
  if (problems.length) throw new Error(`Refusing to start:\n- ${problems.join('\n- ')}`)
  return { production, databaseUrl, port, appOrigin, mcpResource, upstream, objectStore, objectKeys, exportHours, confirmTtlMinutes, downloadTtlMinutes, orgCreation, toolList, orgLearning, platformFeedback, keepDocuments, team, commit, maxOrgsPerPerson, evalLimits, storageLimit, connectorMasterKey, cookieKeys, jwks, devLogin, alertWebhook, lookupOffFor, schedulesOffFor, trustProxyHops, accessTokenSeconds: 900, limits: DEFAULT_LIMITS }
}

export function devJwks(): ServiceConfig['jwks'] {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  return { keys: [{ ...privateKey.export({ format: 'jwk' }), use: 'sig', alg: 'RS256', kid: 'dev' }] }
}
