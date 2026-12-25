/**
 * node scripts/service-login.ts [name]   Creates the login the running service uses, or gives it a new password,
 * and prints its DATABASE_URL once. Uses MIGRATE_DATABASE_URL, the table owner, after the migrations have run.
 * The login may only switch to a2a_app: it owns nothing and cannot turn row level security off.
 */
import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { newSecret } from '#core/util.ts'

/** What PostgreSQL stores for a password. Sending this keeps the password itself out of the server's statement log. */
function scram(password: string): string {
  const salt = randomBytes(16), n = 4096, key = pbkdf2Sync(password, salt, n, 32, 'sha256'), mac = (s: string) => createHmac('sha256', key).update(s).digest()
  return `SCRAM-SHA-256$${n}:${salt.toString('base64')}$${createHash('sha256').update(mac('Client Key')).digest('base64')}:${mac('Server Key').toString('base64')}`
}

export async function serviceLogin(ownerUrl: string, name = 'a2a_service'): Promise<string> {
  const c = new pg.Client({ connectionString: ownerUrl }), password = newSecret(), role = pg.escapeIdentifier(name), url = new URL(ownerUrl)
  await c.connect()
  try {
    await c.query('BEGIN')
    const old = (await c.query('SELECT rolsuper OR rolcreatedb OR rolcreaterole OR rolbypassrls OR rolreplication AS strong FROM pg_roles WHERE rolname=$1', [name])).rows[0]
    if (old?.strong) throw new Error(`${name} already exists with more rights than the service may have`)
    // Only what changes: naming an attribute here takes that attribute oneself, which a hosted owner may lack.
    await c.query(`${old ? 'ALTER' : 'CREATE'} ROLE ${role} LOGIN NOINHERIT PASSWORD ${pg.escapeLiteral(scram(password))}`)
    await c.query(`GRANT a2a_app TO ${role} WITH INHERIT FALSE, SET TRUE`)
    await c.query('COMMIT')
  } finally { await c.end() }                      // ending the connection takes back a half-finished change
  url.username = name; url.password = password
  return url.toString()
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const owner = process.env['MIGRATE_DATABASE_URL']
  if (!owner) { console.error('Set MIGRATE_DATABASE_URL to the table owner'); process.exit(2) }
  console.log(await serviceLogin(owner, process.argv[2]))
}
