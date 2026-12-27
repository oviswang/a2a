/**
 * Tries the helper program of the website's entries for real: agents that cannot sign in by themselves start it on the person's computer.
 * Runs against a local copy of the service with made-up people. Needs the npm registry, lsof and TEST_DATABASE_URL (or scripts/pg-local.sh), about a minute.
 *
 *   node scripts/helper-probe.ts [--entries] [--version 0.19.1]      --entries also starts every entry of site/agents.json exactly as it is written there
 *
 * Read a new version of the helper with this before the website names it. Not a test of `npm test`, because it downloads a program.
 */
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { ROOT } from './local-service.ts'
import { LABEL, place } from './probe-place.ts'

const { values: opt } = parseArgs({ options: { entries: { type: 'boolean', default: false }, version: { type: 'string', default: '0.19.1' } } })
const HELPER = `mcp-remote@${opt.version}`, folder = mkdtempSync(join(tmpdir(), 'helper-probe-')), sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const label = (id: string): string[] => ['--authorize-param', `agent=${id}`]
mkdirSync(join(folder, 'service')); const p = await place(join(folder, 'service')), mcp = `${p.origin}/mcp`
// The helper asks the desktop to open a page. This "browser" only writes the address down; the person is played through afterwards.
const browser = join(folder, 'browser'); writeFileSync(browser, '#!/bin/sh\nprintf "%s\\n" "$1" >> "$HOME/opened"\n'); chmodSync(browser, 0o755)

const running = new Set<number>()
const end = (pid: number) => { try { process.kill(-pid, 'SIGKILL') } catch { /* gone */ } running.delete(pid) }
/** The addresses on which the programs of one start wait for others right now, as in "127.0.0.1:3334". */
const listening = (group: number): string[] => {
  const r = spawnSync('lsof', ['-nP', '-a', '-g', String(group), '-iTCP', '-sTCP:LISTEN', '-Fn'], { encoding: 'utf8' }); if (r.error) throw new Error('lsof is needed to see what the helper opens on the network', { cause: r.error })
  return r.stdout.split('\n').filter((l) => l.startsWith('n')).map((l) => l.slice(1))
}
const atHome = (address: string) => /^(127\.0\.0\.1|\[::1\]):\d+$/.test(address)
/** One made-up computer: its own home folder, and so its own sign-ins. */
function computer(name: string) {
  const home = join(folder, name); mkdirSync(home, { recursive: true })
  const { DISPLAY: _, ...env } = process.env
  const opened = (): string[] => existsSync(join(home, 'opened')) ? readFileSync(join(home, 'opened'), 'utf8').trim().split('\n') : []
  const start = (args: string[]) => {
    const child = spawn('npx', args, { cwd: home, detached: true, env: { ...env, HOME: home, BROWSER: browser, npm_config_cache: join(folder, 'npm') } }), before = opened().length
    running.add(child.pid!); child.stdin.on('error', () => {}); child.stderr.resume()
    let code: number | null | undefined, rest = '', n = 0
    const done = new Promise<void>((r) => child.on('close', (c) => { code = c; r() })), waiting = new Map<number, (m: any) => void>()
    child.stdout.on('data', (d) => { rest += d; const all = rest.split('\n'); rest = all.pop()!; for (const l of all) { try { const m = JSON.parse(l); waiting.get(m.id)?.(m) } catch { /* not a message */ } } })
    /** null: no answer in time, as when the helper waits for the person. */
    const ask = (method: string, params: object = {}, ms = 8000): Promise<any> => Promise.race([new Promise((r) => { waiting.set(++n, r); child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: n, method, params })}\n`) }), sleep(ms).then(() => null), done.then(() => null)])
    return {
      ask, stop: () => end(child.pid!), listens: () => listening(child.pid!), code: () => code, pages: () => opened().length - before,
      ended: (ms = 60_000) => Promise.race([done, sleep(ms)]),
      page: async (ms = 60_000): Promise<string | undefined> => { for (const t = Date.now() + ms; Date.now() < t && code === undefined; await sleep(50)) if (opened().length > before) return opened()[before]; return undefined },
      hello: async (ms?: number): Promise<boolean> => { const r = await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name, version: '1' } }, ms); if (r?.result) child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n'); return !!r?.result },
      tool: async (tool: string, args: object = {}, ms?: number) => (await ask('tools/call', { name: tool, arguments: args }, ms))?.result?.structuredContent,
    }
  }
  /** The command that the person runs before adding the entry. */
  const first = (args: string[]) => start(['-y', '-p', HELPER, 'mcp-remote-client', ...args])
  return { opened, start, first, agent: (args: string[]) => start(['-y', HELPER, ...args]), signIn: async (args: string[], org: string) => { const f = first(args), url = await f.page(), listens = f.listens(); if (url) await finish(url, org); await f.ended(); return { url, listens, code: f.code(), pages: f.pages() } } }
}
/** The person agrees, and the browser goes back to the helper. */
const finish = async (url: string, org = 'studio'): Promise<string> => fetch(await p.at.consent(url, 'lin', `org:${org}`, 'approve', { auto_lookup: 'yes' })).then((r) => String(r.status), () => 'nobody there')
const connections = () => p.sql(`SELECT id, bound_org AS org, status FROM connections WHERE user_id='user_lin' ORDER BY created_at`)
let failed = 0
const check = (what: string, ok: boolean, seen: unknown = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'}  ${what}${seen === '' ? '' : `   [${typeof seen === 'string' ? seen : JSON.stringify(seen)}]`}`) }

console.log(`${LABEL}\n${HELPER}, Node ${process.version}, service ${p.commit}\n`)
try {
  await p.sql('UPDATE orgs SET auto_suggest=true')
  await p.sql(`INSERT INTO memberships(org_id,user_id,alias,permissions) VALUES ('studio','user_lin','lin',ARRAY['member']) ON CONFLICT DO NOTHING`)
  const one = computer('one'), a = await one.signIn([mcp, ...label('kode')], 'studio'), b = await one.signIn([mcp, ...label('5ire')], 'guild')
  check('first command: one page each, ends by itself', a.code === 0 && a.pages === 1 && b.code === 0 && b.pages === 1, [a.code, a.pages, b.code, b.pages])
  check('the name of the agent arrives at the sign-in address', new URL(a.url!).searchParams.get('agent') === 'kode' && new URL(b.url!).searchParams.get('agent') === '5ire', a.url!)
  const kode = one.agent([mcp, ...label('kode')]), ire = one.agent([mcp, ...label('5ire')])
  check('second command: connected without a page, both at once', await kode.hello() && await ire.hello() && kode.pages() + ire.pages() === 0)
  // During a sign-in it has to wait for the browser, afterwards for nobody. Either way nobody else on the network may reach it.
  const during = [...a.listens, ...b.listens], after = [...kode.listens(), ...ire.listens()]
  check('it waits for the browser on this computer only', a.listens.length > 0 && b.listens.length > 0 && [...during, ...after].every(atHome), { during, after })
  const who = async (x: typeof kode) => (await x.tool('whoami'))?.data?.connection, k = await who(kode), i = await who(ire), rows = await connections()
  check('two agents: two connections, two organizations, nothing left over', k?.fixed_org?.org_id === 'studio' && i?.fixed_org?.org_id === 'guild' && rows.length === 2, rows.map((r) => r['org']))
  const look = async (x: typeof kode) => { const r = await x.tool('suggest_assets', { task_kind: 'subtitle_check' }); return r?.code ?? (r?.data ? 'answered' : 'nothing') }
  const before = [await look(kode), await look(ire)]; await kode.tool('stop_automatic_lookup', { idempotency_key: 'helper-probe-stop' })
  check('stopping automatic lookup in one leaves the other', before.join() === 'answered,answered' && await look(kode) === 'PRECONDITION' && await look(ire) === 'answered', before)
  for (const [what, args] of [['without the name', [mcp]], ['with another name', [mcp, ...label('kwen')]]] as const) { const x = one.agent([...args]); check(`second command ${what} gets nothing without a page`, !await x.hello(4000) && x.pages() === 1); x.stop() }
  await kode.tool('run_change_tool', { tool: 'revoke_connection', arguments_json: JSON.stringify({ connection_id: k.connection_id, idempotency_key: 'helper-probe-revoke' }) })
  let pages = one.opened().length; const since = () => one.opened().length - pages
  const gone = await Promise.all([0, 1, 2].map(async (x) => { await sleep(x * 1500); return kode.tool('whoami', {}, 5000) }))
  check('disconnecting one: one new page for calls one after another, no answer, the other goes on', gone.every((x) => !x?.data) && since() === 1 && !!await who(ire), { pages: since() }); pages = one.opened().length
  await p.sql(`UPDATE connections SET status='revoked', epoch=epoch+1 WHERE id=$1`, [i.connection_id]); await Promise.all([0, 1, 2].map(() => ire.tool('whoami', {}, 5000)))
  console.log(`      three calls at the same moment, in the other one: ${since()} page(s)`); kode.stop(); ire.stop()

  const two = computer('two'), early = two.agent([mcp, ...label('pochi')]); void early.hello(); const url = await early.page(), n = (await connections()).length; early.stop()
  const landed = await finish(url!); check('the agent gives up, the person finishes: nobody takes it', landed === 'nobody there', landed)
  const left = (await connections()).slice(n); console.log(`      left behind: ${JSON.stringify(left.map((r) => [r['org'], r['status']]))}`)
  const again = await two.signIn([mcp, ...label('pochi')], 'studio'), later = two.agent([mcp, ...label('pochi')])
  check('signing in once more repairs it and ends what was left behind', again.code === 0 && await later.hello() && later.pages() === 0 && (await connections()).slice(n).filter((r) => r['status'] === 'active').length === 1); later.stop()
  const three = computer('three'), old = three.agent([mcp, ...label('kode')]); void old.hello(); const tab = await old.page(); old.stop()
  const next = three.agent([mcp, ...label('kode')]), up = next.hello(20_000); await next.page(); await finish(tab!); const fine = await up; await finish((await next.page())!)
  console.log(`      two pages open, the person finishes both: connected after the first: ${fine}; still connected after the second: ${!!(await next.tool('whoami', {}, 5000))?.data}`); next.stop()

  if (opt.entries) for (const agent of JSON.parse(readFileSync(join(ROOT, 'site/agents.json'), 'utf8')).agents.filter((x: any) => JSON.stringify(x.snippet ?? '').includes('mcp-remote'))) {
    const args = written(agent.snippet).map((x) => x.replaceAll('{endpoint}', mcp)), at = args.findIndex((x) => /^mcp-remote(@|$)/.test(x)), c = computer(`entry-${agent.id}`)
    const s = await c.signIn(args.slice(at + 1), 'studio'), x = c.start(args), ok = await x.hello(20_000)
    check(`${agent.id}: npx ${args.join(' ').replace(mcp, '{endpoint}')}`, s.code === 0 && ok && x.pages() === 0 && args[at] === HELPER, args[at] === HELPER ? '' : 'the entry does not name this version'); x.stop()
  }
} finally { for (const pid of running) end(pid); await p.close(); rmSync(folder, { recursive: true, force: true }) }
console.log(failed ? `\n${failed} failed` : '\nall as expected'); process.exitCode = failed ? 1 : 0

/** What comes after npx, from a list in JSON or from a command as it is typed. A command in quotation marks inside another is the one that counts. */
function written(snippet: unknown): string[] {
  if (typeof snippet === 'string') { const inner = /"(npx [^"]*mcp-remote[^"]*)"/.exec(snippet)?.[1] ?? snippet; return inner.slice(inner.indexOf('npx ') + 4).trim().split(/\s+/) }
  const list = (x: any): string[] | undefined => !x || typeof x !== 'object' ? undefined : Array.isArray(x['args']) ? x['args'] : Object.values(x).map(list).find(Boolean)
  return list(snippet) ?? []
}
