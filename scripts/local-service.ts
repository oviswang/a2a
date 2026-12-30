/** The service as a process of its own on this machine, started as production starts it. For the load test and the rehearsals. */
import { execFileSync, spawn } from 'node:child_process'
import { randomBytes, randomInt } from 'node:crypto'
import { appendFileSync, readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = fileURLToPath(new URL('..', import.meta.url))
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const given = new Set<number>()
/** Below the range that the system hands out by itself: a port from there could be gone again before the service listens on it. */
export async function freePort(): Promise<number> {
  for (let tries = 0; tries < 200; tries++) {
    const port = randomInt(20_000, 32_000), s = createServer(); if (given.has(port)) continue
    if (await new Promise<boolean>((r) => { s.once('error', () => r(false)); s.listen(port, '127.0.0.1', () => s.close(() => r(true))) })) { given.add(port); return port }
  }
  throw new Error('no free port was found')
}

/** What stays the same from one start to the next, as on Render: the address and the keys. `master` is the key connectors' secrets come from. */
export const settings = (origin: string, folder: string, master = randomBytes(24).toString('hex')): Record<string, string> => ({
  PORT: new URL(origin).port, APP_ORIGIN: origin, OBJECT_STORE: `file://${folder}/objects`, ORG_STORAGE_MB: '100', TRUST_PROXY_HOPS: '1', CONNECTOR_MASTER_KEY: master, COOKIE_KEYS: master,
  OAUTH_JWKS: execFileSync(process.execPath, [join(ROOT, 'scripts/make-jwks.ts')], { encoding: 'utf8' }),
  DEV_LOGIN: '1',      // the one difference from production: a stand-in for the sign-in, so no identity provider is asked
})

/** Ends it in an orderly way; `crash`: at once, with whatever it is doing. */
export type Stop = (() => Promise<void>) & { crash: () => Promise<void> }
/** Starts the code in `code`, waits until it is ready, and returns how to stop it. `enter` is what a shell does before it becomes the service. */
export async function runService(env: Record<string, string>, folder: string, code = ROOT, enter = ''): Promise<Stop> {
  const log = join(folder, 'service.log'), c = spawn('sh', ['-c', `${enter}exec "$0" apps/service/main.ts`, process.execPath], { cwd: code, stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: process.env['PATH'], ...env } })
  for (const o of [c.stdout, c.stderr]) o.on('data', (d) => appendFileSync(log, d))
  const stop = async () => { if (c.exitCode === null && c.signalCode === null) { c.kill('SIGTERM'); await new Promise((r) => c.on('exit', r)) } }
  const crash = async () => { c.kill('SIGKILL'); if (c.exitCode === null && c.signalCode === null) await new Promise((r) => c.on('exit', r)) }
  for (let i = 0; i < 600 && c.exitCode === null; i++) { try { if ((await fetch(`${env['APP_ORIGIN']}/readyz`)).ok) return Object.assign(stop, { crash }) } catch { /* not yet */ } await sleep(50) }
  await stop(); throw new Error(`the service did not start: ${readFileSync(log, { encoding: 'utf8', flag: 'a+' }).slice(-500)}`)
}
