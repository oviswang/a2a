/** What reaches the operator's phone, and that sending it can neither harm the service nor reach an address inside. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer as createHttp } from 'node:http'
import { createServer, globalAgent } from 'node:https'
import type { AddressInfo, LookupFunction } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { sha256 } from '#core/util.ts'
import { MAX_ATTEMPTS } from '#domain/worker.ts'
import { Alerts, isPublic, publicOnly, webhook, webhookUrl } from '#service/alerts.ts'
import { loadConfig } from '#service/config.ts'
import { world } from '../harness.ts'
import { migrate } from '../../scripts/migrate.ts'

const root = fileURLToPath(new URL('../../', import.meta.url)), MIN = 60_000
const collect = (fail = () => false) => {
  const sent: string[] = [], logs: string[] = []
  const a = new Alerts(async (t) => { if (fail()) throw Object.assign(new Error('https://secret.test/hook'), { code: 'HTTP_500' }); sent.push(t) }, (e, f) => { logs.push(JSON.stringify({ e, ...f })) }, 3_600_000)
  return { a, sent, logs }
}

test('one message for the first of a kind, repetitions collected, and nothing but name, number, time and organization', async () => {
  const { a, sent } = collect(), t0 = Date.UTC(2026, 11, 24, 8, 0)
  a.note('access.alert', { org_id: 'studio', connection_id: 'conn_secret', refused_in_a_minute: 31 }, t0); a.note('op.failed', { code: 'INTERNAL', op: 'search_assets', request_id: 'req_1' }, t0)
  for (const [e, f] of [['op.failed', { code: 'FORBIDDEN', org_id: 'studio' }], ['job.failed', { attempts: 4 }], ['service.stopping', {}], ['toString', {}], ['login.failed', {}]] as const) a.note(e, f, t0)
  await a.flush(t0)
  assert.deepEqual(sent, ['A2A.FUN\naccess.alert ×1 · studio · 2026-12-24 08:00 UTC\nop.failed ×1 · 2026-12-24 08:00 UTC'])
  for (let i = 1; i <= 500; i++) a.note('access.alert', { org_id: 'studio' }, t0 + i * 1000)
  await a.flush(t0 + 10 * MIN); assert.equal(sent.length, 1, 'quiet for a quarter of an hour')
  await a.flush(t0 + 15 * MIN); assert.equal(sent[1], 'A2A.FUN\naccess.alert ×500 · studio · 2026-12-24 08:00 UTC – 2026-12-24 08:08 UTC'); await a.flush(t0 + 40 * MIN); assert.equal(sent.length, 2)
  await a.close()
})

test('single failures that happen every day wait until there are many of them', async () => {
  const { a, sent } = collect(), t0 = Date.UTC(2026, 11, 24, 8, 0)
  for (let i = 0; i < 9; i++) a.note('login.failed', {}, t0 + i); await a.flush(t0 + 10); assert.equal(sent.length, 0)
  for (let i = 0; i < 9; i++) a.note('login.failed', {}, t0 + 60 * MIN + i); await a.flush(t0 + 60 * MIN + 10); assert.equal(sent.length, 0, 'nine an hour ago do not add up')
  a.note('login.failed', {}, t0 + 60 * MIN + 20); await a.flush(t0 + 60 * MIN + 20); assert.match(sent[0]!, /login\.failed ×10/)
  assert.equal(MAX_ATTEMPTS, 5); a.note('job.failed', { attempts: MAX_ATTEMPTS, topic: 'export.build', org_id: 'guild' }, t0 + 61 * MIN); await a.flush(t0 + 61 * MIN); assert.match(sent[1]!, /job\.failed ×1 · guild/)
  await a.close()
})

test('what could not be delivered is kept, the reason is a code, and a flood cannot fill the memory or one message', async () => {
  let down = true; const { a, sent, logs } = collect(() => down), t0 = Date.UTC(2026, 11, 24, 8, 0)
  a.note('web.failed', {}, t0); await a.flush(t0); assert.deepEqual([sent, logs], [[], ['{"e":"alert.not_delivered","code":"HTTP_500"}']])
  down = false; for (let i = 0; i < 5_000; i++) a.note('access.alert', { org_id: `org-${i}` }, t0); await a.flush(t0)
  assert.match(sent[0]!, /web\.failed ×1/); assert.ok(sent[0]!.length < 1900, 'Discord takes 2000 characters'); assert.match(sent[0]!, /\n\+\d+$/)
  await a.close()
})

test('a crash during another message is still told, in one more', async () => {
  const sent: string[] = []; let go!: () => void
  const a = new Alerts((t) => { sent.push(t); return sent.length === 1 ? new Promise((r) => { go = r }) : Promise.resolve() }, () => {}, 3_600_000)
  a.note('service.started'); void a.flush(); a.note('service.crashed'); const closed = a.close(3_000); go(); await closed
  assert.deepEqual(sent.map((s) => /service\.\w+/.exec(s)![0]), ['service.started', 'service.crashed'])
})

test('a loop is reported from its third failure in a row, however rarely it runs, and again while it goes on', async () => {
  const { a, sent } = collect(), t0 = Date.UTC(2026, 11, 24, 8, 0)
  for (let n = 1; n <= 4; n++) { a.note('job.loop_failed', { loop: 'cleanup', code: '57014', failures: n }, t0 + n * 360 * MIN); await a.flush(t0 + n * 360 * MIN); assert.equal(sent.length, Math.max(0, n - 2)) }
  assert.match(sent[0]!, /job\.loop_failed ×1/); await a.close()
})

test('a receiver that never answers holds up neither requests nor stopping', async () => {
  const a = new Alerts(() => new Promise(() => {}), () => {}, 5), began = Date.now(); a.note('web.failed'); await new Promise((r) => setTimeout(r, 50))
  const env = { log: () => {} } as never as Parameters<Alerts['watch']>[0]; a.watch(env).log('http.failed', { name: 'Error' })
  await a.close(100); assert.ok(Date.now() - began < 2_000)
})

test('only https to a public name; every name is checked again when it is resolved', async () => {
  for (const ok of ['https://ntfy.sh/topic', 'https://hooks.slack.com/services/T/B/x', 'https://chat.googleapis.com/v1/spaces/A/messages?key=k&token=t', 'https://api.telegram.org/bot1:x/sendMessage?chat_id=5']) assert.ok(webhookUrl(ok), ok)
  for (const no of ['', 'x', 'http://ntfy.sh/t', 'ftp://ntfy.sh/t', 'https://u:p@ntfy.sh/t', 'https://127.0.0.1/t', 'https://2130706433/t', 'https://0x7f.1/t', 'https://[::1]/t', 'https://[::ffff:10.0.0.1]/t', 'https://localhost/t', 'https://a2a-db/t', 'https://x.internal/t', 'https://metadata.local/t', 'https://ntfy.example/t']) assert.equal(webhookUrl(no), undefined, no)
  for (const no of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '::1', '::', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '64:ff9b::a00:1', '2002:7f00:1::', '2001:0:1::1', 'ff02::1', 'x']) assert.equal(isPublic(no), false, no)
  for (const ok of ['1.1.1.1', '159.203.148.75', '2606:4700::1111']) assert.equal(isPublic(ok), true, ok)
  // The name is fine, its address is not: a DNS answer pointing inside gets no connection.
  for (const all of [true, false]) assert.equal(await new Promise((r) => publicOnly('localhost', { all }, (e) => r((e as NodeJS.ErrnoException | null)?.code))), 'NOT_PUBLIC')
  const E = { DATABASE_URL: 'x', DEV_LOGIN: '1' }; assert.equal(loadConfig(E).alertWebhook, undefined); assert.equal(loadConfig({ ...E, ALERT_WEBHOOK_URL: 'https://ntfy.sh/t' }).alertWebhook?.host, 'ntfy.sh')
  assert.throws(() => loadConfig({ ...E, ALERT_WEBHOOK_URL: 'https://10.0.0.1/hunter2' }), (e: Error) => /ALERT_WEBHOOK_URL must be/.test(e.message) && !/hunter2|10\.0/.test(e.message))
})

test('the message as each receiver wants it, no redirect followed, and errors without the address', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'a2a-alerts-')); t.after(() => rmSync(dir, { recursive: true, force: true }))
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-keyout', join(dir, 'k'), '-out', join(dir, 'c'), '-days', '2', '-subj', '/CN=x', '-addext', 'subjectAltName=DNS:ntfy.sh,DNS:discord.com,DNS:hooks.slack.com'], { stdio: 'ignore' })
  const got: { path: string; type: string; body: string }[] = []; let status = 200
  const server = createServer({ key: readFileSync(join(dir, 'k')), cert: readFileSync(join(dir, 'c')) }, (req, res) => { let body = ''; req.on('data', (d) => { body += d }).on('end', () => { got.push({ path: req.url!, type: req.headers['content-type']!, body }); res.writeHead(status, { location: 'https://127.0.0.1/inside' }).end('answer') }) })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r)); t.after(() => server.close()); const port = (server.address() as AddressInfo).port
  const here: LookupFunction = (_h, o, cb) => (o.all ? cb(null, [{ address: '127.0.0.1', family: 4 }]) : cb(null, '127.0.0.1', 4))
  const before = globalAgent.options.ca; globalAgent.options.ca = readFileSync(join(dir, 'c')); t.after(() => { if (before === undefined) delete globalAgent.options.ca; else globalAgent.options.ca = before })
  const send = (host: string) => webhook(new URL(`https://${host}:${port}/hook-secret?k=1`), here)('A2A.FUN\ntest ×1')
  await send('ntfy.sh'); await send('discord.com'); await send('hooks.slack.com')
  assert.deepEqual(got.map((g) => g.body), ['A2A.FUN\ntest ×1', '{"content":"A2A.FUN\\ntest ×1"}', '{"text":"A2A.FUN\\ntest ×1"}']); assert.equal(got[0]!.path, '/hook-secret?k=1')
  status = 302; await assert.rejects(send('ntfy.sh'), (e: any) => e.code === 'HTTP_302' && !/hook-secret/.test(e.stack)); assert.equal(got.length, 4, 'the redirect was not followed')
  await assert.rejects(webhook(new URL(`https://localhost:${port}/hook-secret`))('x'), (e: any) => e.code === 'NOT_PUBLIC' && !/hook-secret/.test(e.stack)); assert.equal(got.length, 4)
})

const run = (cmd: string, args: string[], env: Record<string, string>, input = '', cwd = root) => new Promise<{ code: number | null; out: string }>((done) => {
  const p = spawn(cmd, args, { cwd, env: { PATH: process.env['PATH']!, HOME: process.env['HOME']!, ...env } }); let out = ''
  p.stdout.on('data', (d) => { out += d }); p.stderr.on('data', (d) => { out += d }); p.on('close', (code) => done({ code, out })); p.stdin.end(input)
})

test('operator.sh leaves the packages of another checkout alone when node_modules is a link to them', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'a2a-linked-')); t.after(() => rmSync(dir, { recursive: true, force: true })); const at = (...p: string[]) => join(dir, ...p)
  mkdirSync(at('copy/scripts'), { recursive: true }); mkdirSync(at('other/pg'), { recursive: true }); mkdirSync(at('bin')); symlinkSync(at('other'), at('copy/node_modules'))
  cpSync(join(root, 'scripts/operator.sh'), at('copy/scripts/operator.sh')); writeFileSync(at('copy/scripts/service-control.ts'), 'console.log("ran")'); writeFileSync(at('copy/package.json'), '{"type":"module"}'); writeFileSync(at('copy/package-lock.json'), '{}')
  // What npm ci begins with.
  writeFileSync(at('bin/npm'), '#!/bin/sh\nrm -rf node_modules/*\n'); writeFileSync(at('bin/curl'), '#!/bin/sh\necho 203.0.113.9\n'); for (const f of ['npm', 'curl']) chmodSync(at('bin', f), 0o755)
  const r = await run('bash', ['scripts/operator.sh', 'status'], { PATH: `${at('bin')}:${process.env['PATH']}` }, 'postgresql://u:p@db.a2a.fun/x\n', at('copy'))
  assert.equal(r.code, 0, r.out); assert.match(r.out, /^ran$/m); assert.ok(existsSync(at('other/pg')), 'the packages are still there')
})

test('the outside check: runs what the workflow says, and fails when either address does', async (t) => {
  const yml = readFileSync(join(root, '.github/workflows/health.yml'), 'utf8'), script = yml.split('run: |\n')[1]!
  assert.match(yml, /^permissions: \{\}$/m); assert.doesNotMatch(yml, /secrets\.|uses:/)
  let ready = 200, tries = 0; const s = createHttp((req, res) => { if (req.url === '/readyz') tries++; res.writeHead(req.url === '/healthz' ? 200 : ready).end() }); await new Promise<void>((r) => s.listen(0, '127.0.0.1', r)); t.after(() => s.close())
  const { port } = s.address() as AddressInfo, check = () => run('bash', ['-e', '-c', script], { SERVICE: `http://127.0.0.1:${port}`, PAUSE: '0', no_proxy: '*' })
  assert.equal((await check()).code, 0); ready = 503; tries = 0; const bad = await check(); assert.deepEqual([bad.code, tries], [1, 4]); assert.match(bad.out, /::error::.*\/readyz did not answer/)
  s.close(); s.closeAllConnections(); assert.equal((await check()).code, 1, 'nobody there at all')
})

test('operator.sh on a phone: what is pasted stays unseen, and the answer is plain', async (t) => {
  const w = await world(), dir = mkdtempSync(join(tmpdir(), 'a2a-operator-')); t.after(() => rmSync(dir, { recursive: true, force: true }))
  // Stands in for the one request that asks which address this machine has.
  writeFileSync(join(dir, 'curl'), '#!/bin/sh\necho 203.0.113.9\n'); chmodSync(join(dir, 'curl'), 0o755)
  // Nor does a test install anything into the checkout it runs in.
  writeFileSync(join(dir, 'npm'), '#!/bin/sh\n'); chmodSync(join(dir, 'npm'), 0o755)
  const url = new URL(w.url); url.searchParams.set('sslmode', 'disable'); url.password ||= 'typed-secret'
  const op = (what: string, input = `\n${url}\n`) => run('bash', ['scripts/operator.sh', what], { PATH: `${dir}:${process.env['PATH']}` }, input)
  for (const [what, says] of [['stop-writes', /✓ 全服务写入已停止/], ['status', /写入：已停止/], ['resume-writes', /✓ 写入已恢复/], ['status', /写入：正常/], ['retry-jobs', /0 项/], ['reviews', /0 approvals need a new review/]] as const) {
    const r = await op(what); assert.equal(r.code, 0, r.out); assert.match(r.out, says); assert.match(r.out, /203\.0\.113\.9\/32/); assert.match(r.out, /IP 从数据库的网络访问设置里删掉/); assert.doesNotMatch(r.out, /postgres\w*:\/\/\w+:|typed-secret/)
  }
  const gone = new URL(url); gone.port = '1'; const no = await op('stop-writes', `${gone}\n`)
  assert.equal(no.code, 1); assert.match(no.out, /不要当作已经停止/); assert.doesNotMatch(no.out, /typed-secret/)
  const bad = await op('test-alert', 'https://127.0.0.1/typed-secret\n'); assert.notEqual(bad.code, 0); assert.match(bad.out, /不是可用的地址/); assert.doesNotMatch(bad.out, /typed-secret/)
})

test('operator.sh upgrade ends with a tick only when the database has what main has, and says both numbers', async (t) => {
  const w = await world(), dir = mkdtempSync(join(tmpdir(), 'a2a-operator-')); t.after(() => rmSync(dir, { recursive: true, force: true }))
  const tool = (name: string, does: string) => { writeFileSync(join(dir, name), `#!/bin/sh\n${does}\n`); chmodSync(join(dir, name), 0o755) }
  tool('curl', 'echo 203.0.113.9'); tool('npm', '')
  const mine = readdirSync(join(root, 'db/migrations')).filter((f) => f.endsWith('.up.sql')).sort(), names = mine.map((f) => f.replace('.up.sql', '')), last = names.at(-1)!, before = names.at(-2)!
  /** What GitHub would answer about main: these files, or nothing at all. */
  const main = (files?: string[]) => tool('git', `case "$1" in fetch) exit ${files ? 0 : 1};; ls-tree) printf 'db/migrations/%s\\n' ${files?.join(' ') ?? ''};; log) echo abc1234;; esac`)
  const url = new URL(w.url); url.searchParams.set('sslmode', 'disable'); url.password ||= 'typed-secret'
  const upgrade = () => run('bash', ['scripts/operator.sh', 'upgrade'], { PATH: `${dir}:${process.env['PATH']}` }, `${url}\n`)
  const has = async () => (await w.sql('SELECT max(name) AS n FROM schema_migrations'))[0].n
  const says = (r: { out: string }, db: string, there: string) => { assert.match(r.out, new RegExp(`数据库现在：${db}`), r.out); assert.match(r.out, new RegExp(`main：${there}`), r.out) }
  const later = [...mine, '099_later.up.sql', '099_later.down.sql']

  main(mine); let r = await upgrade(); assert.equal(r.code, 0, r.out); says(r, last, last); assert.match(r.out, /✓ 数据库结构已经是 \w+，这次没有要更新的/)
  main(later); r = await upgrade(); assert.equal(r.code, 1); says(r, last, '099_later'); assert.doesNotMatch(r.out, /✓/); assert.match(r.out, /✗ 什么都没有更新：这份代码是旧的[\s\S]*git pull --ff-only/)
  main(); r = await upgrade(); assert.equal(r.code, 1); says(r, last, '没有查到'); assert.doesNotMatch(r.out, /✓/)
  await migrate(w.url, 'down'); assert.equal(await has(), before)
  main(later); r = await upgrade(); assert.equal(r.code, 1); says(r, before, '099_later'); assert.doesNotMatch(r.out, /✓/); assert.equal(await has(), before, 'an old copy changes nothing')
  main(mine); r = await upgrade(); assert.equal(r.code, 0, r.out); says(r, before, last); assert.match(r.out, new RegExp(`^${last}$`, 'm')); assert.match(r.out, new RegExp(`✓ 数据库结构已从 ${before} 更新到 ${last}，服务不用改连接串.*第五节`)); assert.equal(await has(), last)
  await migrate(w.url, 'down'); main(); r = await upgrade(); assert.equal(r.code, 0, r.out); assert.match(r.out, /✓ 数据库结构已从/); assert.match(r.out, /没有查到[\s\S]*请自己核对/)
  await migrate(w.url, 'down'); main(mine.slice(0, -1)); r = await upgrade(); assert.equal(r.code, 0, r.out); says(r, before, before); assert.match(r.out, /✓ 数据库结构已从/); assert.match(r.out, /还没有合并/)
  // Structure from a newer version than this copy.
  await w.sql(`INSERT INTO schema_migrations(name,digest) VALUES ('099_later','x')`)
  main(later); r = await upgrade(); assert.equal(r.code, 1); assert.match(r.out, /099_later[\s\S]*✗ 什么都没有更新/); assert.doesNotMatch(r.out, /✓|过几分钟/)
  await w.sql(`DELETE FROM schema_migrations WHERE name='099_later'`)
  // A migration that was changed after it had been run: no waiting mends that.
  await w.sql(`UPDATE schema_migrations SET digest='x' WHERE name=$1`, [before]); main(mine); r = await upgrade(); assert.equal(r.code, 1); assert.match(r.out, new RegExp(`${before}[\\s\\S]*✗ 什么都没有更新：数据库里已经执行过的一项迁移，和这份代码里的不一样。等一等不会有帮助。`)); assert.doesNotMatch(r.out, /✓|过几分钟/)
  // Broken off on the way: that is the one case for trying again later.
  await w.sql(`UPDATE schema_migrations SET digest=$2 WHERE name=$1`, [before, sha256(readFileSync(join(root, 'db/migrations', `${before}.up.sql`)))]); await w.sql(`DELETE FROM schema_migrations WHERE name=$1`, [last]); r = await upgrade(); assert.equal(r.code, 1, r.out); assert.match(r.out, /✗ 数据库结构没有更新完。已经完成的部分会保留[\s\S]*过几分钟再运行/)
  // Another database, with nothing in it: only `db` builds one, and asking leaves nothing there.
  const name = `a2a_empty_${process.pid}`; await w.sql(`CREATE DATABASE ${name}`); url.pathname = `/${name}`
  r = await upgrade(); assert.equal(r.code, 1, r.out); assert.match(r.out, /✗ 什么都没有更新：这个数据库是空的[\s\S]*operator\.sh db/); assert.doesNotMatch(r.out, /✓/)
  const c = new pg.Client({ connectionString: String(url) }); await c.connect(); assert.equal((await c.query(`SELECT 1 FROM pg_class WHERE relnamespace='public'::regnamespace`)).rowCount, 0); await c.end(); await w.sql(`DROP DATABASE ${name}`)
})

test('what people told the team reaches the phone as the name of an event, and nothing else of it', async () => {
  const { a, sent } = collect(); for (const event of ['report.private', 'report.week', 'report.other']) a.note(event); await a.flush()
  assert.equal(sent.length, 1); assert.deepEqual(sent[0]!.split('\n').map((l) => l.replace(/ · [\d :-]+ UTC$/, '')), ['A2A.FUN', 'report.private ×1', 'report.week ×1']); await a.close()
})

test('the section numbers that scripts and render.yaml give are those of docs/deploy.md', () => {
  const read = (f: string) => readFileSync(join(root, f), 'utf8'), sections = Object.fromEntries([...read('docs/deploy.md').matchAll(/^## ([一二三四五六七八九十])、(.*)$/gm)].map((m) => [m[1], m[2]]))
  assert.match(read('scripts/operator.sh'), /见 docs\/deploy\.md 第五节/); assert.equal(sections['五'], '日常发布')
  const named = [...read('render.yaml').matchAll(/docs\/deploy\.md\s+(?:#\s*)?section ([一二三四五六七八九十])/g)].map((m) => m[1]!)
  assert.deepEqual(named, ['五', '一', '一', '八', '九']); assert.match(read('render.yaml'), /^ +autoDeployTrigger: "off"/m)
  // A sync puts back what the file says, so the file is silent about what the operator raises in the dashboard. Render then keeps it.
  assert.doesNotMatch(read('render.yaml').split(/^services:/m)[0]!, /^ +plan:/m)
})
