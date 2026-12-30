import { existsSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { Db } from '#core/db.ts'
import { assertAdmitted } from '../../scripts/admission.ts'
import { pendingMigrations } from '../../scripts/migrate.ts'
import type { Env } from '#core/types.ts'
import { Alerts, webhook } from './alerts.ts'
import { createApp } from './app.ts'
import { loadConfig } from './config.ts'
import { envFrom } from './env.ts'
import { startJobs } from './jobs.ts'
import { CONNECTIONS } from './limits.ts'
import { UsageMeter } from './usage.ts'

async function main() {
  if (process.env['NODE_ENV'] !== 'production' && existsSync('.env')) process.loadEnvFile('.env')
  const config = loadConfig(), db: Db = new Db(config.databaseUrl, CONNECTIONS, (code) => env.log('db.idle_error', { code })), plain = envFrom(config, db)
  const alerts = config.alertWebhook && new Alerts(webhook(config.alertWebhook), plain.log), env: Env = alerts ? alerts.watch(plain) : plain
  // Printed as it is, such an error could show a connection string or a request. The host starts the service again.
  const crashed = (e: unknown) => { env.log('service.crashed', nameOf(e)); void Promise.resolve(alerts?.close(3_000)).finally(() => process.exit(1)) }
  process.on('uncaughtException', crashed); process.on('unhandledRejection', crashed)
  if (config.production) await db.assertSafeLogin()
  const pending = await db.tx({}, pendingMigrations)
  if (pending.length) throw new Error(`The database is missing migrations: ${pending.join(', ')}. Run scripts/migrate.ts up with the owner's login first`)
  if (config.production || process.env['CHECK_DATABASE']) await assertAdmitted(db, config.databaseUrl)
  const usage = new UsageMeter(env), app = createApp(env, config, undefined, usage)
  // The demo sign-in asks for no password, so nothing outside this machine may reach it, whatever Host it sends.
  const at = { port: config.port, ...(config.devLogin ? { host: new URL(config.appOrigin).hostname === '[::1]' ? '::1' : '127.0.0.1' } : {}) }
  const server = app.listen(at, (e?: Error) => {
    if (e) { console.error(`cannot listen: ${(e as NodeJS.ErrnoException).code}`); process.exit(1) }
    env.log('service.started', { port: (server.address() as AddressInfo).port, dev_login: config.devLogin })
  })
  server.requestTimeout = 60_000
  const jobs = startJobs(env, usage)

  let stopping = false
  const stop = async () => {
    if (stopping) return
    stopping = true
    env.log('service.stopping')
    setTimeout(() => process.exit(1), 20_000).unref()
    await Promise.all([new Promise((done) => { server.close(done); server.closeIdleConnections() }), jobs.stop()])
    await usage.flush().catch(() => env.log('usage.flush_failed'))
    await alerts?.close()
    await db.close()
  }
  process.on('SIGTERM', stop); process.on('SIGINT', stop)
}

const nameOf = (e: unknown) => { const { name, code } = (e ?? {}) as { name?: string; code?: string }; return { name: String(name ?? 'Error').slice(0, 40), code: String(code ?? 'ERROR').slice(0, 40) } }
// What we refuse to start with is a plain Error in our own words, by name of the setting. Anything else comes from the system, a parser or
// the database and may quote hosts, users, a key or the connection string, so only its name and code are shown.
main().catch((e) => {
  const { name, code } = nameOf(e), ours = name === 'Error' && code === 'ERROR'
  console.error(ours ? (e as Error).message : `The service could not start. Usually DATABASE_URL or the database. ${name} ${code}`); process.exit(1)
})
