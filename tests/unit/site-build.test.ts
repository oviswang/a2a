import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { ROOT, buildSite, loadPlaywright, tempDir, vercel } from '../clients/site.kit.ts'

const REAL = 'https://mcp.a2a.fun/mcp'
const LANGS = ['en', 'es', 'fr', 'pt', 'de', 'it', 'pl', 'tr', 'ru', 'ar', 'ur', 'hi', 'bn', 'ja', 'ko', 'id', 'ms', 'vi', 'th']
const page = (dir: string): string => readFileSync(join(dir, 'index.html'), 'utf8')
const digest = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex')
const tree = (dir: string): Record<string, string> => Object.fromEntries(readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort()
  .filter(p => statSync(join(dir, p)).isFile()).map(p => [p, digest(join(dir, p))]))

/* A copy of only what the build reads: no node_modules, no server code. */
function copyOfSources(): string {
  const root = tempDir()
  for (const path of ['site', 'public', 'scripts/build-site.ts', 'package.json', 'vercel.json', 'reports/real-runs']) cpSync(join(ROOT, path), join(root, path), { recursive: true })
  return root
}
function editClient(root: string, id: string, change: Record<string, unknown>): void {
  const file = join(root, 'site/clients.json')
  const data = JSON.parse(readFileSync(file, 'utf8')) as { clients: { id: string }[] }
  Object.assign(data.clients.find(c => c.id === id)!, change)
  writeFileSync(file, JSON.stringify(data))
}
function refuses(run: ReturnType<typeof buildSite>, out: string, message: RegExp): void {
  assert.equal(run.code, 1, run.stdout)
  assert.match(run.stderr, message)
  assert.ok(!existsSync(join(out, 'index.html')), 'a failed build must leave nothing to publish')
}

test('production without an endpoint builds and offers nothing to copy', () => {
  const out = join(tempDir(), 'out')
  assert.equal(buildSite('production', out).code, 0)
  assert.match(readFileSync(join(out, 'index.html'), 'utf8'), /复制其他智能体的接入方式/)       // the last option is not a product name
  const html = page(out)
  assert.equal(html.match(/class="state">尚未开放</g)?.length, 6)
  assert.doesNotMatch(html, /<code|mcp add|复制示例|复制命令|\.example|noindex|设计预览/)
})

test('with an endpoint every client and every listed agent can be added, and nothing reads like a note to ourselves', () => {
  const out = join(tempDir(), 'out')
  assert.equal(buildSite('production', out, { A2A_PUBLIC_MCP_URL: REAL }).code, 0)
  const { agents } = JSON.parse(readFileSync(join(ROOT, 'site/agents.json'), 'utf8')) as { agents: { id: string; state: string }[] }, listed = agents.filter(a => a.state !== 'none')
  assert.ok(listed.length >= 50)
  for (const lang of ['zh-CN', ...LANGS]) {
    const html = readFileSync(join(out, lang === 'zh-CN' ? '' : lang, 'index.html'), 'utf8')
    assert.match(html, /<code id="command-claude-code" dir="auto">claude mcp add --transport http --scope user a2a https:\/\/mcp\.a2a\.fun\/mcp\nclaude mcp login a2a<\/code>/)
    assert.equal(html.match(/<code id="command-/g)?.length, 6)
    assert.deepEqual(html.match(/(?<=<code id="config-)[^"]+/g)?.sort(), listed.map(a => a.id).sort())
    for (const code of html.match(/<code [^>]*>[^<]*/g)!) assert.ok(code.includes(REAL), code)
    assert.doesNotMatch(html, /class="state"/)
  }
  assert.doesNotMatch(page(out), /未实测|待验证|未开放|尚未|待确认|试运行/)
})

test('the front page and the directory add a client the same way', () => {
  const json = (file: string) => JSON.parse(readFileSync(join(ROOT, 'site', file), 'utf8')), { agents } = json('agents.json') as { agents: { id: string; snippet: string }[] }
  // The order of the words does not matter, nor does the layout of a file. A sign-in that follows stands on its own line.
  const said = (text: string) => { try { return JSON.parse(text) } catch { return text.split('\n')[0]!.split(' ').sort() } }
  for (const c of (json('clients.json') as { clients: { id: string; command: string }[] }).clients) {
    if (c.id === 'other') continue
    const own = agents.find(a => a.id === (c.id === 'codex' ? 'codex-cli' : c.id)); assert.ok(own, c.id)
    assert.deepEqual(said(c.command), said(own.snippet || '{endpoint}'), c.id)
  }
})

test('an agent without a way in is not listed, and one of ours stays off the page until it has an address', () => {
  const root = copyOfSources(), out = join(root, 'out'), none = (JSON.parse(readFileSync(join(root, 'site/agents.json'), 'utf8')) as { agents: { name: string; state: string }[] }).agents.filter(a => a.state === 'none')
  editClient(root, 'codex', { status: 'pending' })
  assert.equal(buildSite('production', out, { A2A_PUBLIC_MCP_URL: REAL }, root).code, 0)
  assert.ok(none.length)
  for (const a of none) assert.ok(!page(out).includes(`<b lang="en">${a.name}</b>`), a.name)
  assert.match(page(out), /id="panel-client-codex"[\s\S]*?class="state">尚未开放</)
  assert.doesNotMatch(page(out), /<code id="command-codex/)
})

test('the directory names its source for every agent, and calls one tested only with a record', () => {
  for (const [change, message] of [
    [{ state: 'tested', evidence: 'reports/none.md' }, /called tested, but its evidence file/], [{ state: 'supported' }, /unknown group, state/],
    [{ docs: '' }, /must name its source/], [{ add: null }, /does not say how it is added/],
  ] as const) {
    const root = copyOfSources(), out = join(root, 'out'), file = join(root, 'site/agents.json')
    const data = JSON.parse(readFileSync(file, 'utf8')) as { agents: { state: string }[] }
    Object.assign(data.agents.find(a => a.state === 'documented')!, change)
    writeFileSync(file, JSON.stringify(data))
    refuses(buildSite('production', out, {}, root), out, message)
  }
})

test('production fails for an available client without a command or the documentation behind it', () => {
  const root = copyOfSources(), out = join(root, 'out')
  for (const [change, message] of [[{ docs: '' }, /codex is marked available, but names no documentation/], [{ docs: 'http://x.test' }, /names no documentation/], [{ command: null }, /codex is available but has no command/], [{ status: 'connected' }, /codex has status "connected"/]] as const) {
    editClient(root, 'codex', { status: 'available', docs: 'https://learn.chatgpt.com/docs/extend/mcp', command: 'x {endpoint}', ...change })
    for (const env of [{}, { A2A_PUBLIC_MCP_URL: REAL }] as Record<string, string>[]) refuses(buildSite('production', out, env, root), out, message)
  }
})

test('production fails for placeholder, local or unsafe endpoints', () => {
  for (const url of [
    'https://api.a2a.example/mcp', 'https://api.a2a.invalid/mcp', 'https://localhost/mcp', 'https://localhost:8787/mcp', 'https://api.localhost/mcp',
    'https://127.0.0.1/mcp', 'https://10.0.0.4/mcp', 'https://[::1]/mcp', 'https://example.com/mcp', 'https://api.a2a.example./mcp', 'https://service/mcp',
    'http://mcp.a2a.fun/mcp', 'https://your-service.onrender.com/mcp', 'https://mcp.a2a.fun/<path>', 'https://user:pass@mcp.a2a.fun/mcp',
    'https://mcp.a2a.fun/mcp?token=x', 'TODO', 'api.a2a.fun/mcp',
  ]) {
    const out = join(tempDir(), 'out')
    const run = buildSite('production', out, { A2A_PUBLIC_MCP_URL: url })
    refuses(run, out, /A2A_PUBLIC_MCP_URL/)
    assert.ok(!run.stderr.includes(url), 'the message names the setting, not its value')
  }
})

test('production fails when any published text file carries a placeholder', () => {
  for (const [file, text] of [
    ['site/app.js', "\nfetch('https://api.a2a.example/mcp')\n"], ['site/styles.css', '\n/* http://localhost:3000 */\n'], ['site/index.html', '<!-- https://a2a.invalid -->'],
  ] as const) {
    const root = copyOfSources(), out = join(root, 'out')
    appendFileSync(join(root, file), text)
    refuses(buildSite('production', out, {}, root), out, /contains placeholder text/)
  }
})

test('the cleanup worker cannot be lost or replaced by the homepage', () => {
  const root = copyOfSources(), out = join(root, 'out')
  assert.equal(buildSite('production', out, {}, root).code, 0)
  assert.equal(digest(join(out, 'sw.js')), digest(join(ROOT, 'public/sw.js')))
  rmSync(join(root, 'public/sw.js'))
  assert.match(buildSite('production', join(root, 'out2'), {}, root).stderr, /public\/sw\.js must stay/)
  writeFileSync(join(root, 'public/sw.js'), '<!doctype html>')
  assert.match(buildSite('preview', join(root, 'out2'), {}, root).stderr, /public\/sw\.js must stay/)
})

test('the Vercel command needs no packages and gives the same files as a local build', () => {
  const root = copyOfSources(), local = join(tempDir(), 'out')
  assert.equal(vercel.installCommand, '')
  const { A2A_PUBLIC_MCP_URL: _, ...env } = process.env
  const run = spawnSync(vercel.buildCommand, { cwd: root, env, shell: true, encoding: 'utf8' })
  assert.equal(run.status, 0, run.stderr)
  assert.equal(buildSite('production', local, { A2A_PUBLIC_MCP_URL: 'https://api.a2a.fun/mcp' }).code, 0)
  assert.deepEqual(tree(join(root, vercel.outputDirectory)), tree(local))
})

test('the build refuses to empty a directory it did not make', () => {
  const dir = tempDir()
  writeFileSync(join(dir, 'keep.txt'), 'x')
  assert.match(buildSite('preview', dir).stderr, /was not made by this script/)
  assert.deepEqual(readdirSync(dir), ['keep.txt'])
  assert.equal(buildSite('live', join(dir, 'x')).code, 1)
})

test('every language is published whole, points to the others, and makes the same promises', () => {
  const out = join(tempDir(), 'out')
  assert.equal(buildSite('production', out).code, 0)
  const count = (html: string, what: RegExp) => html.match(what)?.length ?? 0
  const original = page(out)
  for (const lang of ['zh-CN', ...LANGS]) {
    const html = lang === 'zh-CN' ? original : readFileSync(join(out, lang, 'index.html'), 'utf8'), at = `https://a2a.fun/${lang === 'zh-CN' ? '' : `${lang}/`}`
    assert.ok(html.includes(`<html lang="${lang}" dir="${['ar', 'ur'].includes(lang) ? 'rtl' : 'ltr'}">`) && html.includes(`<link rel="canonical" href="${at}">`) && html.includes(`<meta property="og:url" content="${at}">`), lang)
    assert.equal(count(html, /<link rel="alternate" hreflang=/g), 21)
    assert.match(html, new RegExp(`lang="${lang}" hreflang="${lang}" aria-current="page"`))
    for (const what of [/class="state"/g, /role="tabpanel"/g, /<dialog /g, /data-copy=/g]) assert.equal(count(html, what), count(original, what), `${lang} ${what}`)
    assert.doesNotMatch(html, /<code|\{\{|\{client\}|noindex/)
    // Nothing may be left in Chinese except the name of that language in the menu. Japanese shares the characters.
    if (!['zh-CN', 'ja'].includes(lang)) assert.deepEqual(html.replace('>简体中文<', '><').replace('>日本語<', '><').match(/[\p{Script=Han}，。？！：；“”]+/gu)?.filter(s => !/^[“”]+$/.test(s)) ?? [], [], lang)
  }
})

test('a language that lacks a text, adds one or loses a placeholder stops the build', () => {
  for (const [change, message] of [
    [(d: any) => { delete d.text['open-notice'] }, /lacks text\.open-notice/], [(d: any) => { d.text.extra = 'x' }, /has text\.extra/], [(d: any) => { d.text.promise = '' }, /text\.promise is empty/],
    [(d: any) => { d.text['closed-text'] = 'x' }, /must keep \{client\}/], [(d: any) => { d.assets.pop() }, /lacks assets\.9/], [(d: any) => { d.lang = 'zh-CN' }, /says it is "zh-CN"/],
  ] as const) {
    const root = copyOfSources(), out = join(root, 'out'), file = join(root, 'site/locales/en.json'), data = JSON.parse(readFileSync(file, 'utf8'))
    change(data); writeFileSync(file, JSON.stringify(data))
    refuses(buildSite('production', out, {}, root), out, message)
  }
})

test('no published page needs inline code or styles, and the policy forbids them', () => {
  const out = join(tempDir(), 'out')
  assert.equal(buildSite('production', out).code, 0)
  for (const file of ['index.html', ...LANGS.map(l => `${l}/index.html`), 'unfold/index.html']) {
    const html = readFileSync(join(out, file), 'utf8')
    assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)|<style|\sstyle=|\son[a-z]+=|javascript:|\bdata:/i, file)
  }
  const header = (source: string, key: string) => vercel.headers.find(r => r.source === source)!.headers.find(h => h.key === key)!.value
  const csp = header('/(.*)', 'Content-Security-Policy')
  assert.doesNotMatch(csp, /unsafe|\*|http/)
  assert.match(csp, /default-src 'none'.*frame-ancestors 'self'/)
  assert.equal(header('/(.*)', 'X-Content-Type-Options'), 'nosniff')
  assert.equal(header('/(.*)', 'X-Frame-Options'), 'SAMEORIGIN')
  assert.ok(header('/(.*)', 'Referrer-Policy'))
  assert.equal(header('/sw.js', 'Cache-Control'), 'no-cache')
  assert.deepEqual(vercel.redirects.filter(r => r.source !== '/'), [{ source: '/guide.html', destination: '/', permanent: false }])
})

test('without a browser the page tests fail and say what to do, instead of passing with nothing checked', () => {
  assert.throws(() => loadPlaywright(() => { throw new Error('Cannot find module') }), /not installed.*CONTRIBUTING\.md.*SKIP_BROWSER=1/)
  const run = (skip: string) => spawnSync(process.execPath, ['--test', '--test-reporter=tap', join(ROOT, 'tests/clients/site.test.ts')], { cwd: ROOT, encoding: 'utf8', env: { PATH: process.env['PATH'], SKIP_BROWSER: skip } })
  const skipped = run('1'); assert.equal(skipped.status, 0); assert.match(skipped.stdout, /# SKIP SKIP_BROWSER=1/); assert.match(skipped.stdout, /^# pass 0$/m)
})

test('sizes stay in budget and the kit scripts are shipped unchanged', () => {
  const out = join(tempDir(), 'out')
  assert.equal(buildSite('production', out).code, 0)
  const first = ['index.html', 'styles.css', 'app.js', 'hero.js', 'unfold/paper.js', 'favicon.svg', 'media/folded.webp']
  assert.ok(first.reduce((n, f) => n + statSync(join(out, f)).size, 0) < 200_000)
  assert.doesNotMatch(page(out), /\.mp4|\.webm/)
  assert.ok(statSync(join(out, 'unfold/A2A.FUN_Unfold.mp4')).size < 3_000_000)
  for (const extra of ['clients.json', 'locales', 'icons', 'media/render.mjs']) assert.ok(!existsSync(join(out, extra)), extra)
  assert.equal(digest(join(out, 'unfold/paper.js')), '7962313f1d325b657d231197d7c9d52afe7a10ebf32a8c1d8942e0b24f660343')
  assert.equal(digest(join(out, 'unfold/player.js')), '57e2ee1f2572d5e7f3fd7a050239418706689b5ed4fa8d26a75bd90e6c761d50')
})
