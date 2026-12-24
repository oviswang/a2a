import { existsSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { Db } from '#core/db.ts'
import { pendingMigrations } from '../../scripts/migrate.ts'
import type { Env, ObjectStore } from '#core/types.ts'
import { createApp } from './app.ts'
import { loadConfig, type ServiceConfig } from './config.ts'
import { startJobs } from './jobs.ts'
import { fileObjects } from './objects.ts'
import { s3Objects } from './objects-s3.ts'
import { UsageMeter } from './usage.ts'

const objectsFrom = ({ objectStore, objectKeys: k }: ServiceConfig): ObjectStore => {
  if (!k) return fileObjects(objectStore)
  const u = new URL(objectStore)
  return s3Objects({ endpoint: u.origin, bucket: u.pathname.slice(1), region: k.region, accessKeyId: k.id, secretAccessKey: k.secret })
}

export const envFrom = (config: ServiceConfig, db: Db): Env => ({
  db, objects: objectsFrom(config), now: () => new Date(), appOrigin: config.appOrigin, connectorMasterKey: config.connectorMasterKey,
  evalLimits: config.evalLimits, storageLimit: config.storageLimit, disclosureFloor: 5, ttl: { contextHours: 8, confirmMinutes: 10, ticketMinutes: 5, exportHours: config.exportHours },
  log: (event, fields = {}) => { console.log(JSON.stringify({ at: new Date().toISOString(), event, ...fields })) },
})

async function main() {
  if (process.env['NODE_ENV'] !== 'production' && existsSync('.env')) process.loadEnvFile('.env')
  const config = loadConfig(), db: Db = new Db(config.databaseUrl, 10, (code) => env.log('db.idle_error', { code })), env: Env = envFrom(config, db)
  if (config.production) await db.assertSafeLogin()
  const pending = await db.tx({}, pendingMigrations)
  if (pending.length) throw new Error(`The database is missing migrations: ${pending.join(', ')}. Run scripts/migrate.ts up with the owner's login first`)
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
    await db.close()
  }
  process.on('SIGTERM', stop); process.on('SIGINT', stop)
}

main().catch((e) => { console.error((e as Error).message); process.exit(1) })
