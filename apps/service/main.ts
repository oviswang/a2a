import { existsSync } from 'node:fs'
import { Db } from '#core/db.ts'
import type { Env } from '#core/types.ts'
import { createApp } from './app.ts'
import { loadConfig, type ServiceConfig } from './config.ts'
import { startJobs } from './jobs.ts'
import { fileObjects } from './objects.ts'

export const envFrom = (config: ServiceConfig, db: Db): Env => ({
  db, objects: fileObjects(config.objectStore), now: () => new Date(), appOrigin: config.appOrigin, connectorMasterKey: config.connectorMasterKey,
  evalLimits: config.evalLimits, disclosureFloor: 5, ttl: { contextHours: 8, confirmMinutes: 10, ticketMinutes: 5, exportHours: config.exportHours },
  log: (event, fields = {}) => { console.log(JSON.stringify({ at: new Date().toISOString(), event, ...fields })) },
})

async function main() {
  if (process.env['NODE_ENV'] !== 'production' && existsSync('.env')) process.loadEnvFile('.env')
  const config = loadConfig(), db = new Db(config.databaseUrl), env = envFrom(config, db)
  // An idle connection that drops is replaced by the pool; without a listener it would end the process.
  db.pool.on('error', (e) => env.log('db.idle_error', { code: (e as { code?: string }).code ?? 'ERROR' }))
  if (config.production) await db.assertSafeLogin()
  const server = createApp(env, config).listen(config.port, (e?: Error) => {
    if (e) { console.error(`cannot listen: ${(e as NodeJS.ErrnoException).code}`); process.exit(1) }
    env.log('service.started', { port: config.port, dev_login: config.devLogin })
  })
  server.requestTimeout = 60_000
  const jobs = startJobs(env)

  let stopping = false
  const stop = async () => {
    if (stopping) return
    stopping = true
    env.log('service.stopping')
    setTimeout(() => process.exit(1), 20_000).unref()
    await Promise.all([new Promise((done) => { server.close(done); server.closeIdleConnections() }), jobs.stop()])
    await db.close()
  }
  process.on('SIGTERM', stop); process.on('SIGINT', stop)
}

main().catch((e) => { console.error((e as Error).message); process.exit(1) })
