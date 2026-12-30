/**
 * One made-up place for the probes: a database of its own, and the service of any checkout as a process of its own, behind a door that
 * can be slow, silent or shut. Everything is on this machine, everything is thrown away at the end.
 * `code` is the checkout whose service, migrations and sample data run, so the same probe measures an earlier or a later commit.
 */
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import http from 'node:http'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import pg from 'pg'
import type { visitors } from '../apps/service/testing.ts'
import { freePort, ROOT, runService, settings } from './local-service.ts'

export const LABEL = 'engineering probe, made-up content, no person, no acceptance'
export const FAR_AWAY = 'http://127.0.0.1:9'
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export interface Seen { at: number; path: string; method: string | null; tool: string | null; agent: string | null }
/** `slow`: every request waits `ms` first. `silent`: it is taken and never answered. `shut`: nobody listens, as when the service is gone. */
export type Mode = { is: 'open' } | { is: 'slow'; ms: number } | { is: 'silent' } | { is: 'shut' }

/** Passes requests on to the service and notes which call came when. Never what was in it. */
export async function door(to: number, port: number) {
  let mode: Mode = { is: 'open' }
  const seen: Seen[] = []
  const server = http.createServer(async (req, res) => {
    const parts: Buffer[] = []; for await (const c of req) parts.push(c as Buffer)
    const body = Buffer.concat(parts), path = new URL(req.url ?? '/', 'http://x').pathname, message = path === '/mcp' ? parsed(body.toString('utf8')) : undefined
    seen.push({ at: Date.now(), path, method: message?.method ?? null, tool: message?.params?.name ?? null, agent: req.headers['user-agent'] ?? null })
    if (mode.is === 'slow') await sleep(mode.ms)
    if (mode.is === 'silent') return
    const on = http.request({ host: '127.0.0.1', port: to, path: req.url, method: req.method, headers: req.headers }, (back) => { res.writeHead(back.statusCode ?? 502, back.headers); back.pipe(res) })
    on.on('error', () => res.destroy()).end(body)
  })
  const listen = () => new Promise<void>((done, no) => server.once('error', no).listen(port, '127.0.0.1', () => done()))
  const shut = () => new Promise<void>((done) => { if (!server.listening) return done(); server.close(() => done()); server.closeAllConnections() })
  await listen()
  return { seen, set: async (next: Mode) => { if (next.is === 'shut') await shut(); else if (!server.listening) await listen(); mode = next }, close: shut }
}
const parsed = (s: string): any => { try { return JSON.parse(s) } catch { return undefined } }

export interface Place { origin: string; at: ReturnType<typeof visitors>; door: Awaited<ReturnType<typeof door>>; sql: <T = any>(text: string, params?: unknown[]) => Promise<T[]>; commit: string; /** The service falls over in the middle of its work and starts anew, with the code of another checkout if one is given. */ crash: (other?: string) => Promise<void>; close: () => Promise<void> }

/** `seed` fills the empty database as its owner. `env` goes to the service on top of the usual settings. */
export async function place(folder: string, { code = ROOT, seed, env = {} }: { code?: string; seed?: (sql: Place['sql'], url: string) => Promise<void>; env?: Record<string, string> } = {}): Promise<Place> {
  const from = (file: string) => import(pathToFileURL(join(code, file)).href), admin = process.env['TEST_DATABASE_URL'] ?? execFileSync('bash', [join(ROOT, 'scripts/pg-local.sh'), 'start'], { encoding: 'utf8' }).trim()
  const name = `probe_${randomBytes(6).toString('hex')}`, login = `${name}_service`, url = new URL(admin), root = new pg.Client({ connectionString: admin }); url.pathname = `/${name}`
  await root.connect(); await root.query(`CREATE DATABASE ${name}`)
  const undo: (() => Promise<unknown>)[] = [() => root.end(), () => root.query(`DROP ROLE IF EXISTS ${login}`), () => root.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)]
  const close = async () => { for (const f of undo.reverse().splice(0)) await f().catch(() => {}) }
  try {
    await (await from('scripts/migrate.ts')).migrate(url.href, 'up')
    const pool = new pg.Pool({ connectionString: url.href, max: 2 }).on('error', () => {}); undo.push(() => pool.end())
    const sql: Place['sql'] = async (text, params = []) => (await pool.query(text, params)).rows
    if (seed) await seed(sql, url.href)
    else { const { Db } = await from('packages/domain/core/db.ts'), { seedDemo } = await from('scripts/seed.ts'), db = new Db(url.href); try { await seedDemo(db) } finally { await db.close() } }
    const inner = await freePort(), outer = await freePort(), origin = `http://127.0.0.1:${outer}`, front = await door(inner, outer); undo.push(front.close)
    const its = { ...settings(origin, folder), DATABASE_URL: await (await from('scripts/service-login.ts')).serviceLogin(url.href, login), PORT: String(inner), TRUST_PROXY_HOPS: '0', ...env }
    let stop = await runService(its, folder, code); undo.push(() => stop()); const crash = async (other = code) => { await stop.crash(); stop = await runService(its, folder, other) }
    const { visitors: scripted } = await from('apps/service/testing.ts')
    return { origin, at: scripted(origin), door: front, sql, commit: commitOf(code), crash, close }
  } catch (e) { await close(); throw e }
}
/** What was measured, so that two results can be told apart: the commit, and whether something was changed on top of it. */
export function commitOf(code: string): string {
  const git = (...a: string[]) => execFileSync('git', ['-C', code, ...a], { encoding: 'utf8' }).trim()
  try { return git('rev-parse', 'HEAD') + (git('status', '--porcelain', '--', 'apps', 'packages/domain', 'packages/contracts', 'db', 'site/agents.json') ? ' with uncommitted changes' : '') } catch { return 'unknown' }
}
