import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { appendFileSync, cpSync, existsSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { lookup, offered, type Tag } from '#service/texts.ts'
import { ROOT, buildSite, loadPlaywright, tempDir, vercel } from '../clients/site.kit.ts'

const REAL = 'https://mcp.a2a.fun/mcp'
const LANGS = ['en', 'es', 'fr', 'pt', 'de', 'it', 'pl', 'tr', 'ru', 'ar', 'ur', 'hi', 'bn', 'ja', 'ko', 'id', 'ms', 'vi', 'th']
/** A page of the service, in the language of the page that leads there. */
const toService = (lang: string, next: string): string => `https://api.a2a.fun/language/${lang === 'zh-CN' ? 'zh' : lang}?next=${next}`
const page = (dir: string): string => readFileSync(join(dir, 'index.html'), 'utf8')
const digest = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex')
const tree = (dir: string): Record<string, string> => Object.fromEntries(readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort()
  .filter(p => statSync(join(dir, p)).isFile()).map(p => [p, digest(join(dir, p))]))

/* A copy of only what the build reads: no node_modules, and of the server only the names of its buttons. */
function copyOfSources(): string {
  const root = tempDir()
  for (const path of ['site', 'public', 'scripts/build-site.ts', 'package.json', 'vercel.json', 'reports/real-runs', 'apps/service/texts', 'apps/service/texts.ts']) cpSync(join(ROOT, path), join(root, path), { recursive: true })
  return root
}
type Agent = { id: string; name: string; vendor: string; group: string; usual?: true; state: string; add?: string; snippet?: unknown; then?: Record<string, unknown>; older?: { snippet: string }; link?: string; needs?: string[]; aliases?: string[]; docs: string; path?: string | Record<string, string>; serves?: string; solo?: true; each?: string; alone?: string; notes?: string[]; why?: string; instead?: string[] }
const directory = (root = ROOT) => JSON.parse(readFileSync(join(root, 'site/agents.json'), 'utf8')) as { front: string[]; home: string[]; makers: Record<string, string[]>; agents: Agent[] }
/** What a product mainly is for the person who uses it, in the order shown. */
const KINDS = ['personal', 'coding', 'client', 'builder', 'business']
const connects = (a: Agent): boolean => ['tested', 'documented', 'bridge'].includes(a.state)
function editAgent(root: string, id: string, change: Record<string, unknown>): void {
  const data = directory(root)
  Object.assign(data.agents.find(a => a.id === id)!, change)
  writeFileSync(join(root, 'site/agents.json'), JSON.stringify(data))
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
  assert.equal(html.match(/class="state">尚未开放</g)?.length, 7)
  assert.doesNotMatch(html, /<code|mcp add|复制示例|复制命令|\.example|noindex|设计预览/)
  const joining = readFileSync(join(out, 'join/index.html'), 'utf8')
  assert.match(joining, /正式地址只会在本站公布。/); assert.doesNotMatch(joining, /<code id=|mcp add|id="ways"/)
})

test('with an endpoint every tab and every listed agent can be added, and nothing reads like a note to ourselves', () => {
  const out = join(tempDir(), 'out')
  assert.equal(buildSite('production', out, { A2A_PUBLIC_MCP_URL: REAL }).code, 0)
  const { front, home, agents } = directory(), listed = agents.filter(connects), ids = (html: string) => html.match(/(?<=<code id="dir-add-)[^"]+/g)?.sort()
  assert.equal(new Set(home).size, 9); assert.ok(listed.length > 150)
  for (const file of ['README.md', 'README.zh-CN.md']) assert.match(readFileSync(join(ROOT, file), 'utf8'), new RegExp(` ${listed.length} (agents|种)`), file)
  for (const lang of ['zh-CN', ...LANGS]) {
    const at = lang === 'zh-CN' ? '' : lang, html = readFileSync(join(out, at, 'index.html'), 'utf8'), all = readFileSync(join(out, at, 'agents/index.html'), 'utf8'), join_ = readFileSync(join(out, at, 'join/index.html'), 'utf8')
    assert.match(html, /<code id="command-claude-code" dir="auto">claude mcp add --transport http a2a --scope user https:\/\/mcp\.a2a\.fun\/mcp<\/code>/)
    assert.equal(html.match(/<code id="command-/g)?.length, front.length + 1)
    // The front page holds a few and leads to all of them.
    assert.deepEqual(ids(html), [...home].sort()); assert.deepEqual(ids(all), listed.map(a => a.id).sort())
    assert.deepEqual([...all.matchAll(/<section class="group" id="(\w+)"><h3>/g)].map(m => m[1]), KINDS); assert.deepEqual([...html.matchAll(/<section class="group" id="(\w+)" hidden><h3>/g)].map(m => m[1]), KINDS)
    assert.match(html, new RegExp(`<p id="all"><a class="open" href="/${at && `${at}/`}agents/">`))
    for (const page of [html, all]) assert.ok(page.includes(String(listed.length)), `${lang} says how many`)
    for (const code of [html, all, join_].join('').match(/<code id="(?![\w-]+-(run|serves)-)[^>]*>[^<]*/g)!) assert.ok(code.includes(REAL), code)
    assert.doesNotMatch((html + all + join_).replace(/ data-(text|next)="[^"]*"/g, ''), /class="state"|\{endpoint|\{register|\{base64|\{(count|path|node)\}|\{\{/)
  }
  for (const file of ['index.html', 'agents/index.html', 'join/index.html']) assert.doesNotMatch(readFileSync(join(out, file), 'utf8'), /未实测|待验证|未开放|尚未|待确认|试运行/, file)
  for (const file of ['en/index.html', 'en/agents/index.html', 'en/join/index.html']) assert.doesNotMatch(readFileSync(join(out, file), 'utf8'), /not tested|not verified|untested|unverified/i, file)
})

test('every setup is well formed, for all folders where the maker offers that, and says how to sign in', () => {
  const { agents, front } = directory()
  for (const a of agents.filter(connects)) {
    for (const text of [typeof a.snippet === 'object' ? JSON.stringify(a.snippet) : a.snippet, a.older?.snippet, a.link]) if (text) {
      assert.match(String(text), /\{endpoint%?\}/, a.id)
      assert.doesNotMatch(String(text), /[“”‘’]|\bTOKEN\b|<[a-z]/i, a.id)
    }
  }
  const of = (id: string) => agents.find(a => a.id === id)!
  assert.match(String(of('claude-code').snippet), /--scope user/)
  assert.match(String(of('opencode').snippet), /--global/); assert.ok(of('opencode').older)
  // Without it OpenClaw refuses the command while it is running, which is the usual case.
  assert.match(String(of('openclaw').snippet), / --no-probe$/)
  assert.match(of('claude').link!, /^https:\/\/claude\.ai\//)
  assert.deepEqual(agents.filter(a => a.state === 'tested').map(a => a.id), ['claude'])
  // Our service accepts all that their makers let in, so nothing waits for us.
  assert.deepEqual(agents.filter(a => a.state === 'waiting'), [])
  assert.deepEqual([of('cursor').usual, of('cursor').then], [true, { asks: true }]); assert.ok(!front.includes('cursor'))
  assert.deepEqual([of('gemini-app').then, of('gemini-app').needs], [{ press: 'Next' }, ['us', 'adult', 'google', 'history', 'english', 'computer']])
  assert.deepEqual([of('grok-bot').then, of('grok-bot').needs], [{ press: 'Authenticate' }, ['paid', 'computer']])
  assert.ok(agents.filter(a => a.state === 'none').length <= 40)
  // This helper answers everybody in the same network unless it is told not to, and whoever reaches it acts as the person who signed in.
  for (const a of agents) if (/supergateway/.test(JSON.stringify(a.snippet ?? ''))) assert.match(String(a.snippet), /supergateway@\d+\.\d+\.\d+ .* --host 127\.0\.0\.1$/, a.id)
})

test('every agent has a known kind, and products of one brand are told apart by name', () => {
  const { agents } = directory(), plain = (s: string) => s.normalize('NFKD').toLowerCase().replace(/[\p{M}\p{P}\p{S}\s]/gu, ''), of = (id: string) => agents.find(a => a.id === id)!
  for (const a of agents) assert.ok(KINDS.includes(a.group), a.id)
  for (const kind of KINDS) assert.ok(agents.some(a => a.group === kind && a.usual), `${kind} starts with a usual one`)
  // As shown to readers of Chinese, and to all others, who do not see the Chinese name in brackets.
  for (const shown of [(s: string) => s, (s: string) => s.replace(/\s*\([^)]*\p{Script=Han}[^)]*\)/gu, '')]) {
    const names = agents.map(a => plain(shown(a.name)))
    assert.deepEqual(names.filter((n, i) => names.indexOf(n) !== i), [])
    // Whoever types the exact name of one product must not be led to another that merely claims it.
    for (const a of agents) for (const other of a.aliases ?? []) assert.ok(!agents.some(b => b !== a && plain(shown(b.name)) === plain(other)), `${a.id} claims the name of another: ${other}`)
  }
  for (const [brand, ...ids] of [
    ['muse', 'meta-muse', 'muse'], ['claude', 'claude', 'claude-code'], ['openai', 'chatgpt', 'codex-cli'], ['grok', 'grok', 'grok-bot', 'cursor', 'grok-build-cli'], ['kimi', 'kimi', 'kimi-code'],
    ['mistral vibe', 'le-chat', 'mistral-vibe'], ['workbuddy', 'workbuddy', 'codebuddy'], ['qoder', 'qoder', 'qoder-ide', 'lingma', 'qoderwork'], ['copilot', 'microsoft-copilot', 'microsoft-365-copilot', 'copilot-studio', 'github-copilot-vscode', 'github-copilot-cli'], ['kiro', 'kiro', 'kiro-crew'], ['devin', 'devin', 'windsurf', 'devin-cli'],
    ['t3', 't3-chat', 't3-code'], ['rovo', 'atlassian-rovo', 'rovo-dev'], ['gemini', 'gemini-app', 'gemini-cli', 'gemini-android-studio', 'gemini-enterprise'], ['databricks', 'databricks', 'databricks-genie-code', 'databricks-genie-one'],
  ] as const) {
    for (const id of ids) assert.ok([of(id).name, of(id).vendor, ...of(id).aliases ?? []].some(n => plain(n).includes(plain(brand))), `${brand} finds ${id}`)
    assert.equal(new Set(ids.map(id => of(id).name)).size, ids.length, brand)
  }
  // The app that helps one person, and the agent that writes code, both by Meta.
  assert.deepEqual([of('meta-muse'), of('muse')].map(a => [a.name, a.vendor, a.group]), [['Muse', 'Meta', 'personal'], ['Muse Code', 'Meta', 'coding']])
})

test('a file or box that may hold other servers comes with the advice to keep them', () => {
  const out = join(tempDir(), 'out')
  assert.equal(buildSite('production', out, { A2A_PUBLIC_MCP_URL: REAL }).code, 0)
  const html = readFileSync(join(out, 'agents/index.html'), 'utf8'), item = (id: string) => html.split(`<li id="agent-${id}"`)[1]!.split('</li>')[0]!
  for (const a of directory().agents.filter(connects)) assert.equal(item(a.id).includes('请保留，只加上 a2a 这一项'), a.add === 'file' || (a.add === 'settings' && typeof a.snippet === 'object'), a.id)
  // The address where a client registers itself follows the endpoint.
  assert.ok(item('meta-muse').includes('https://mcp.a2a.fun/oauth/register'))
})

test('one-click addresses carry the endpoint in the form the maker asks for', () => {
  const out = join(tempDir(), 'out')
  assert.equal(buildSite('production', out, { A2A_PUBLIC_MCP_URL: REAL }).code, 0)
  const html = readFileSync(join(out, 'agents/index.html'), 'utf8'), links = html.match(/(?<=class="open action" href=")[^"]+/g)!.map(l => new URL(l.replaceAll('&#38;', '&')))
  assert.equal(links.length, directory().agents.filter(a => a.link).length)
  const link = (host: string) => links.find(l => l.hostname === host)!.searchParams
  assert.equal(link('claude.ai').get('connectorUrl'), REAL)
  assert.deepEqual(JSON.parse(link('kiro.dev').get('config')!), { url: REAL })
  assert.deepEqual(JSON.parse(Buffer.from(link('replit.com').get('mcp')!, 'base64').toString()), { displayName: 'A2A.FUN', baseUrl: REAL })
})

/** How an agent is added, in one word. Worked out here again from the entry, so that the build cannot say something else than the steps. */
const WAYS = ['tap', 'settings', 'command', 'file', 'type', 'helper', 'admin']
const wayOf = (a: Agent): string => a.state === 'bridge' ? 'helper' : a.link ? 'tap' : a.needs?.includes('admin') ? 'admin' : ['inside', 'chat'].includes(a.add!) ? 'type' : a.add!
function textOf(lang: string): Record<string, string> {
  const { text } = JSON.parse(readFileSync(join(ROOT, `site/locales/${lang}.json`), 'utf8')) as { text: Record<string, string> }
  // The two pages of the service go by the names they have there, once they speak the language.
  if (lang !== 'zh-CN' && lang !== 'en' && offered.has(lang as Tag)) { text['connections'] = lookup('My connections', lang as Tag)!; text['do-link'] = lookup('Waiting for you', lang as Tag)! }
  return Object.fromEntries(Object.entries(text).map(([key, said]) => [key, said.replace('{page_connections}', text['connections']!)]))
}
const seen = (s: string): string => s.replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`)
const itemIn = (html: string, id: string): string => html.split(`<li id="agent-${id}"`)[1]!.split('</li>')[0]!

test('every agent shows exactly one way in, and the list comes without a part about ways, programs or agents that cannot be connected', () => {
  const out = join(tempDir(), 'out'), { agents } = directory()
  assert.equal(buildSite('production', out, { A2A_PUBLIC_MCP_URL: REAL }).code, 0)
  for (const lang of ['zh-CN', ...LANGS]) {
    const text = textOf(lang), at = lang === 'zh-CN' ? '' : lang, all = readFileSync(join(out, at, 'agents/index.html'), 'utf8')
    for (const html of [readFileSync(join(out, at, 'index.html'), 'utf8'), all]) {
      assert.doesNotMatch(html, /data-way|ways-in|A2A Companion/, lang)
      assert.ok(html.includes(`<p id="shown" class="js" role="status" data-text="${seen(text['agents-shown']!)}"></p>`), `${lang}: how many are found is said aloud`)
      assert.ok(html.indexOf('id="find"') < html.indexOf('class="group"'), 'above the list')
    }
    // What is counted can be connected.
    assert.deepEqual([...all.matchAll(/<h3>[^<]*<span>(\d+)<\/span><\/h3>/g)].map(m => Number(m[1])), KINDS.map(k => agents.filter(a => a.group === k && connects(a)).length), lang)
    for (const a of agents) {
      const item = itemIn(all, a.id)
      assert.equal(WAYS.filter(w => item.includes(`<em>${seen(text[`way-${w}`]!)}</em>`)).join(), connects(a) ? wayOf(a) : '', `${lang} ${a.id}`)     // those that cannot be connected say it in a sentence
    }
    // Short words for people: no protocol, no program for insiders, none of our own notes.
    for (const w of WAYS) assert.doesNotMatch(text[`way-${w}`]!, /\b(MCP|OAuth|HTTP|SSE|JSON|npx|stdio|plugin|bridge|documented|tested)\b/i, `${lang} ${w}`)
    assert.equal(new Set(WAYS.map(w => text[`way-${w}`])).size, WAYS.length, lang)
  }
})

test('whoever has no invitation is told in three steps how to begin, with the names and pages of the service', () => {
  const out = join(tempDir(), 'out'); assert.equal(buildSite('production', out, { A2A_PUBLIC_MCP_URL: REAL }).code, 0)
  for (const lang of ['zh-CN', ...LANGS]) {
    const at = lang === 'zh-CN' ? '' : `${lang}/`, html = readFileSync(join(out, at, 'index.html'), 'utf8'), start = html.split('<section id="start"')[1]!.split('</section>')[0]!
    assert.equal(start.match(/<li>/g)?.length, 3, lang)
    assert.deepEqual([...start.matchAll(/ href="([^"]+)"/g)].map(m => m[1]), [`/${at}agents/`, at ? `/${at}join/` : '/join/?lang=zh-CN'], lang)
    // The menu and the end of the first screen lead there.
    assert.equal(html.match(/ href="#start"/g)?.length, 2, lang)
    assert.doesNotMatch(start, /\{|\}/, lang)
  }
  const step = (lang: string, n: number): string => readFileSync(join(out, lang, 'index.html'), 'utf8').split('<section id="start"')[1]!.split('<li>')[n]!
  assert.match(step('', 2), /“创建新组织并固定使用它”[\s\S]*点“连接，并自动查找方法（推荐）”。这样，智能体就会在工作时自己查找方法/); assert.match(step('en', 2), /“Create a new organization and always use it”[\s\S]*press “Connect with automatic lookup”\. Your agent then finds methods by itself while you work/)
  assert.match(step('', 3), /跟你的智能体说：“邀请同事加入组织[\s\S]*按一次[\s\S]*普通方法，同事马上能用/); assert.match(step('en', 3), /Tell your agent: “Invite a colleague to the organization[\s\S]*press once[\s\S]*can use an ordinary method as soon as you keep it/)
})

test('the first screen says to pick an agent, makes the page that is filled in already the main button, and names what cannot be done on a phone', () => {
  const out = join(tempDir(), 'out'); assert.equal(buildSite('production', out, { A2A_PUBLIC_MCP_URL: REAL }).code, 0)
  for (const lang of ['zh-CN', ...LANGS]) {
    const html = readFileSync(join(out, lang === 'zh-CN' ? '' : lang, 'index.html'), 'utf8'), text = textOf(lang), panel = (id: string) => html.split(`<div id="panel-client-${id}"`)[1]!.split('role="tabpanel"')[1]!
    assert.ok(html.includes(`<p id="choose" class="js">${seen(text['choose-client']!)}</p>\n<div id="choices" class="js" role="tablist" aria-labelledby="choose">`), lang)
    assert.match(panel('claude'), /<a class="open action" href="https:\/\/claude\.ai\/[^>]*>[^<]+<\/a><code id="command-claude"/)
    assert.equal(panel('claude').match(/class="[^"]*\baction\b/g)?.length, 1, `${lang}: one main button`)
    for (const id of ['claude', 'chatgpt', 'other']) assert.ok(panel(id).includes(seen(text['copy-address']!)), `${lang} ${id}`)
    for (const key of ['need-computer', 'note-no-phone']) for (const id of directory().front) assert.equal(panel(id).includes(seen(text[key]!)), id === 'chatgpt', `${lang} ${id} ${key}`)
  }
})

test('after connecting one reads what to try, what to do in an organization that is still empty, and last how to stop', () => {
  const out = join(tempDir(), 'out'); assert.equal(buildSite('production', out, { A2A_PUBLIC_MCP_URL: REAL }).code, 0)
  for (const lang of ['zh-CN', ...LANGS]) {
    const text = textOf(lang), dialog = readFileSync(join(out, lang === 'zh-CN' ? '' : lang, 'index.html'), 'utf8').split('<dialog id="after-dialog"')[1]!.split('</dialog>')[0]!
    const at = ['after-try', 'after-keep', 'after-prompts', 'after-stop'].map(key => dialog.indexOf(seen(text[key]!).split('{')[0]!)); assert.ok(at.every((n, i) => n > (at[i - 1] ?? 0)), `${lang} ${at}`)
  }
  assert.match(textOf('zh-CN')['after-keep']!, /看过全文并确认以后，才会交给组织/); assert.match(textOf('en')['after-keep']!, /only after you have read all of it and confirmed/)
})

test('the join page says what is sent and what it costs, the front page only that it is free, as the privacy policy and the terms have it', () => {
  const out = join(tempDir(), 'out'); assert.equal(buildSite('production', out, { A2A_PUBLIC_MCP_URL: REAL }).code, 0)
  for (const lang of ['zh-CN', ...LANGS]) for (const file of ['index.html', 'agents/index.html', 'join/index.html']) {
    const html = readFileSync(join(out, lang === 'zh-CN' ? '' : lang, file), 'utf8'), text = textOf(lang), said = html.split('<p class="before">'), here = file.startsWith('join'); assert.equal(said.length, here ? 2 : 1, `${lang} ${file}`)
    for (const key of ['connect-private', 'connect-free']) assert.equal((here ? said[1]!.split('</p>')[0]! : html).includes(seen(text[key]!)), here, `${lang} ${file} ${key}`)
  }
  for (const [lang, free] of [['', /<p>[^<]*只要三步，目前免费。<\/p>\n<ol>/], ['en', /<p>[^<]*it is free for now\.<\/p>\n<ol>/]] as const) assert.match(readFileSync(join(out, lang, 'index.html'), 'utf8').split('<section id="start"')[1]!, free)
  assert.deepEqual([textOf('zh-CN')['connect-private'], textOf('zh-CN')['connect-free']], ['你的对话和文件不会自动发给我们。', '服务刚推出，目前免费。'])
  const terms = readFileSync(join(ROOT, 'site/terms/index.html'), 'utf8'), policy = readFileSync(join(ROOT, 'site/privacy/index.html'), 'utf8')
  assert.match(terms, /服务刚推出，目前免费/); assert.match(terms, /new, free of charge for now/); assert.match(policy, /不会发送对话、文件和代码/); assert.match(policy, /does not send conversations, files or code/)
})

test('an agent that needs the helper gets two commands with one version, one address and its own name', () => {
  const root = copyOfSources(), out = join(root, 'out'), helped = directory().agents.filter(a => a.state === 'bridge')
  assert.ok(helped.length > 15); assert.equal(buildSite('production', out, { A2A_PUBLIC_MCP_URL: REAL }, root).code, 0)
  for (const lang of ['', 'en/']) {
    const html = readFileSync(join(out, lang, 'agents/index.html'), 'utf8').replaceAll('&#34;', '"')
    for (const a of helped) {
      const item = itemIn(html, a.id), code = (id: string) => new RegExp(`<code id="${id}"[^>]*>([^<]*)</code>`).exec(item)![1]!, same = `${REAL} --authorize-param agent=${a.id}`
      assert.equal(code(`dir-first-${a.id}`), `npx -y -p mcp-remote@0.19.1 mcp-remote-client ${same}`)
      const second = code(`dir-add-${a.id}`), args = /"args": (\[[^\]]*\])/.exec(second), said = args ? `npx ${(JSON.parse(args[1]!) as string[]).join(' ')}` : second
      assert.match(said, new RegExp(`npx -y mcp-remote@0\\.19\\.1 ${same.replace(/[.?]/g, '\\$&')}(?=$|")`), a.id)
      assert.ok(item.indexOf('dir-first-') < item.indexOf('dir-add-'), 'signing in comes first')
      assert.match(item, /<a href="https:\/\/nodejs\.org\/en\/download" rel="noopener noreferrer" target="_blank">Node\.js 22<\/a>/); assert.match(item, /Exiting OK\.\.\./)
      assert.match(item, lang ? /Close the agent, then run/ : /先关掉这个智能体/)               // while it runs, the first command only waits
    }
  }
  // Anything else would ask twice, start another version, or share one sign-in between two agents.
  for (const [i, snippet] of ['kode mcp add a2a -- npx -y mcp-remote {endpoint} --authorize-param agent=kode', 'kode mcp add a2a -- npx -y mcp-remote@0.19.1 {endpoint}', 'kode mcp add a2a -- npx -y mcp-remote@0.19.1 {endpoint} --authorize-param agent=pochi',
    'kode mcp add a2a -- npx -y mcp-remote@0.19.1 {endpoint} --authorize-param=agent=kode', { mcpServers: { a2a: { command: 'npx', args: ['-y', 'mcp-remote@0.19.1', '{endpoint}', '--authorize-param agent=kode'] } } }].entries()) {
    editAgent(root, 'kode', { snippet }); refuses(buildSite('production', join(root, `no${i}`), {}, root), join(root, `no${i}`), /kode must start the helper/)
  }
})

test('BrowserOS has three steps of its own: sign in, start the helper and leave it open, then add its address', () => {
  const out = join(tempDir(), 'out'); assert.equal(buildSite('production', out, { A2A_PUBLIC_MCP_URL: REAL }).code, 0)
  assert.deepEqual(directory().agents.filter(a => a.serves).map(a => [a.id, a.serves]), [['browseros', 'http://127.0.0.1:8000/sse']])
  for (const lang of ['zh-CN', ...LANGS]) {
    const text = textOf(lang), item = itemIn(readFileSync(join(out, lang === 'zh-CN' ? '' : lang, 'agents/index.html'), 'utf8'), 'browseros')
    const at = ['<p>1. ', 'id="dir-first-browseros"', `<p>2. ${seen(text['agent-serves']!)}</p>`, 'id="dir-add-browseros"', '<p>3. ', 'MCP Server URL', '<code id="dir-serves-browseros" dir="ltr">http://127.0.0.1:8000/sse</code><button type="button" class="action js" data-copy="dir-serves-browseros">'].map(x => item.indexOf(x))
    assert.ok(at.every((n, i) => n > (at[i - 1] ?? 0)), `${lang} ${at}`); assert.doesNotMatch(item, />Terminal</)
  }
  assert.match(textOf('en')['agent-serves']!, /Keep that window open while you use the agent.* again after restarting the computer/)
})

test('a link that opens an app has the form that its maker documents, for that product alone', () => {
  const root = copyOfSources(), out = join(root, 'out'); assert.equal(buildSite('production', out, { A2A_PUBLIC_MCP_URL: REAL }, root).code, 0)
  const html = readFileSync(join(out, 'agents/index.html'), 'utf8'), href = (id: string) => /class="open action" href="([^"]+)"/.exec(itemIn(html, id))![1]!.replaceAll('&#38;', '&'), query = (id: string) => new URL(href(id)).searchParams
  assert.ok(href('cursor').startsWith('cursor://anysphere.cursor-deeplink/mcp/install?name=a2a&config=')); assert.deepEqual(JSON.parse(atob(query('cursor').get('config')!)), { url: REAL })
  assert.ok(href('goose').startsWith('goose://extension?url=')); assert.deepEqual(['url', 'type', 'id', 'name'].map(k => query('goose').get(k)), [REAL, 'streamable_http', 'a2a', 'a2a'])
  // Qoder wants it encoded for an address before and after base64, and documents the link for its IDE only. LM Studio wants the entry as it is in base64.
  assert.equal(href('qoder-ide'), `qoder://aicoding.aicoding-deeplink/mcp/add?name=a2a&config=${encodeURIComponent(btoa(encodeURIComponent(JSON.stringify({ url: REAL }))))}`); assert.doesNotMatch(itemIn(html, 'qoder'), /class="open action"|qoder:/)
  assert.equal(href('lm-studio'), `lmstudio://add_mcp?name=a2a&config=${encodeURIComponent(btoa(JSON.stringify({ url: REAL })))}`)
  assert.ok(href('github-copilot-vscode').startsWith('vscode:mcp/install?')); assert.deepEqual(JSON.parse(decodeURIComponent(href('github-copilot-vscode').split('?')[1]!)), { name: 'a2a', type: 'http', url: REAL })
  assert.deepEqual([...new Set([...html.matchAll(/ href="([a-z][\w+.-]*):/g)].map(m => m[1]))].sort(), ['cursor', 'goose', 'https', 'lmstudio', 'qoder', 'vscode'])
  // Such a link opens a program, not a page, and there is always the way without it.
  for (const a of directory().agents.filter(a => a.link)) { const item = itemIn(html, a.id); assert.equal(/class="open action"[^>]* target=/.test(item), a.link!.startsWith('https:'), a.id); assert.ok(item.includes(textOf('zh-CN')['agent-other']!), a.id); assert.ok(item.includes(`id="dir-add-${a.id}"`), a.id) }
  // Nobody has pressed these links in a trial, and without the program nothing happens: the words say what is known, and that a phone is of no use.
  for (const lang of ['zh-CN', ...LANGS]) { const all = readFileSync(join(out, lang === 'zh-CN' ? '' : lang, 'agents/index.html'), 'utf8'); for (const a of directory().agents.filter(connects)) assert.equal(itemIn(all, a.id).includes(seen(textOf(lang)['agent-app-none']!)), !!a.link && !a.link.startsWith('https:'), `${lang} ${a.id}`) }
  for (const a of directory().agents.filter(a => a.link && !a.link.startsWith('https:'))) assert.ok(a.needs?.includes('computer'), a.id)
  assert.deepEqual([textOf('en')['way-tap'], textOf('zh-CN')['way-tap']], ['Link, address filled in', '链接，地址已填好'])
  for (const [i, [id, link]] of ([['goose', 'cursor://anysphere.cursor-deeplink/mcp/install?name=a2a&config={endpoint%}'], ['cursor', 'cursor://anysphere.other/run?{endpoint}'], ['zed', 'zed://extension?url={endpoint%}'], ['zed', 'javascript:alert({endpoint})']] as const).entries()) {
    const own = copyOfSources(); editAgent(own, id, { link }); refuses(buildSite('production', join(own, `no${i}`), {}, own), join(own, `no${i}`), /has a link that is not a web address or the known form/)
  }
})

test('whoever cannot connect an agent reads one plain reason, and which product works instead', () => {
  const root = copyOfSources(), out = join(root, 'out'), { agents } = directory(), of = (id: string) => agents.find(a => a.id === id)!
  assert.equal(buildSite('production', out, { A2A_PUBLIC_MCP_URL: REAL }, root).code, 0)
  for (const lang of ['zh-CN', ...LANGS]) {
    const text = textOf(lang), html = readFileSync(join(out, lang === 'zh-CN' ? '' : lang, 'agents/index.html'), 'utf8'), reasons = Object.keys(text).filter(k => /^cannot-(?!instead)/.test(k))
    for (const a of agents.filter(a => !connects(a))) {
      const item = itemIn(html, a.id); assert.deepEqual(reasons.filter(k => item.includes(seen(text[k]!))), [`cannot-${a.why}`], `${lang} ${a.id}`)
      // Somebody who finds no way in is never left there: another product is named, or the reason says which one to connect.
      const named = [...item.matchAll(/<a href="#agent-([\w-]+)"/g)].map(m => m[1]!); assert.equal(named.length > 0, a.why !== 'engine' || !!a.instead, `${lang} ${a.id}`); if (a.instead) assert.deepEqual(named, a.instead); for (const id of named) assert.ok(connects(of(id)), id)
      for (const id of a.instead ?? []) { assert.ok(connects(of(id)), id); assert.ok(item.includes(`<a href="#agent-${id}" lang="en">${seen(lang === 'zh-CN' ? of(id).name : of(id).name.replace(/\s*\([^)]*\p{Script=Han}[^)]*\)/gu, ''))}</a>`), `${lang} ${a.id} ${id}`) }
      assert.equal(item.includes('{agents}'), false)
    }
  }
  // One sign-in would serve everybody who talks to them.
  assert.deepEqual(['intercom-fin', 'voiceflow', 'home-assistant', 'xiaozhi', 'rootly-ai', 'zendesk-ai'].map(id => of(id).why), Array(6).fill('shared'))
  assert.deepEqual(['tencent-yuanqi', 't3-chat', 'deepseek-app', 'meta-ai', 'yuanbao', 'microsoft-365-copilot'].map(id => of(id).instead?.join()), ['tencent-adp', 't3-code', 'claude,chatgpt,deepseek-harness', 'meta-muse', 'workbuddy', 'copilot-studio'])
  // One fixed key for all; an ID and a secret that only an administrator can enter; and pages that nobody could open, of which we say no more than that.
  assert.deepEqual(['dingtalk-assistant', 'feishu-aily', 'gemini-enterprise', 'microsoft-365-copilot', 'microsoft-copilot', 'coze', 'you-com', 'tencent-yuanqi', 'fastgpt', 'monica', 'salesforce-agentforce', 'hubspot-breeze'].map(id => of(id).why), ['key', 'key', 'id', 'id', 'unknown', 'unknown', 'unknown', 'unknown', 'key', 'key', 'id', 'id'])
  assert.match(textOf('en')['cannot-id']!, /administrator.* an ID and a secret/)
  for (const [i, [id, change, message]] of ([['poe', { why: undefined }, /does not say why/], ['poe', { why: 'luck' }, /does not say why/], ['poe', { instead: ['aider'] }, /names something instead that cannot be connected/], ['zed', { why: 'maker' }, /does not say why/], ['zed', { notes: ['luck'] }, /unknown note/]] as const).entries()) {
    const own = copyOfSources(); editAgent(own, id, change); refuses(buildSite('production', join(own, `no${i}`), {}, own), join(own, `no${i}`), message)
  }
})

test('an agent that also answers others says that they act as the person who connected it', () => {
  const out = join(tempDir(), 'out'), { agents } = directory(); assert.equal(buildSite('production', out, { A2A_PUBLIC_MCP_URL: REAL }).code, 0)
  assert.equal(textOf('en')['agent-solo'], 'Connect it only for yourself. Whoever else uses this agent acts as you.')
  const solo = ['openclaw', 'hermes-agent', 'nanobot', 'moltis', 'zeroclaw', 'qwenpaw', 'cowagent', 'ironclaw', 'picoclaw', 'nullclaw', 'astrbot', 'langflow', 'dify', 'n8n', 'zapier', 'activepieces', 'tines', 'stackai', 'mindpal', 'tencent-adp', 'servicenow-ai-agents', 'azure-sre-agent', 'kiro-crew', 'viktor', 'zo-computer', 'builder-io', 'tasklet', 'coderabbit']
  assert.deepEqual(agents.filter(a => a.solo).map(a => a.id).sort(), solo.sort())
  for (const lang of ['zh-CN', ...LANGS]) { const html = readFileSync(join(out, lang === 'zh-CN' ? '' : lang, 'agents/index.html'), 'utf8'); for (const a of agents) assert.equal(itemIn(html, a.id).includes(seen(textOf(lang)['agent-solo']!)), !!a.solo, `${lang} ${a.id}`) }
  // Where the maker lets an administrator choose, everybody gets a sign-in of their own.
  const en = readFileSync(join(out, 'en/agents/index.html'), 'utf8'); assert.match(itemIn(en, 'devin'), /Personal<\/bdi>/); assert.match(itemIn(en, 'langsmith-fleet'), /Set identity &#62; User credentials<\/bdi>/)
  assert.match(itemIn(en, 'n8n'), /End-user credential \(Enterprise\)<\/bdi>/); assert.match(itemIn(en, 'retool-agents'), /Automatic \(OAuth 2\.0\)<\/bdi>/)
  assert.match(itemIn(en, 'onyx'), /Connect As &#62; Each User<\/bdi>/); assert.match(itemIn(en, 'tencent-adp'), /User authorization<\/bdi>/)
  // Without this choice one sign-in serves the whole workspace.
  assert.match(itemIn(en, 'viktor'), /Private \(Invite only\)<\/bdi>”/); assert.match(itemIn(en, 'tembo'), /nobody else can use it, choose “<bdi class="path" lang="en">Personal connection<\/bdi>”/); assert.match(itemIn(en, 'town'), /nobody else can use it, choose “<bdi class="path" lang="en">Personal scope<\/bdi>”/)
  // Until this is chosen Base44 only reads, so that reporting a use and sharing would be refused there.
  assert.match(itemIn(en, 'base44'), /Sign in and add &#62; Tools &#62; Read &#38; write/)
  // LobeHub gives a connector to no agent until it is selected in that agent's own settings.
  assert.match(itemIn(en, 'lobehub'), /Auth type: OAuth<\/bdi>[\s\S]*Authorize &#38; connect &#62; Agent Settings &#62; Connectors &#62; a2a<\/bdi>/)
  // CowAgent answers everybody until this is chosen.
  assert.match(itemIn(en, 'cowagent'), /nobody else can use it, choose “<bdi class="path" lang="en">Access &#62; Admins only<\/bdi>”/)
  // In Sim everybody runs with a sign-in of their own, but not where nobody runs it.
  assert.match(itemIn(en, 'sim'), /Each member then signs in with their own account\.[\s\S]*schedules, webhooks and public chats/)
})

test('what the makers’ pages say about plans, administrators, phones and signing in is said, and nothing more', () => {
  const out = join(tempDir(), 'out'), { agents } = directory(), of = (id: string) => agents.find(a => a.id === id)!; assert.equal(buildSite('production', out, { A2A_PUBLIC_MCP_URL: REAL }).code, 0)
  for (const lang of ['zh-CN', ...LANGS]) {
    const text = textOf(lang), html = readFileSync(join(out, lang === 'zh-CN' ? '' : lang, 'agents/index.html'), 'utf8'), says = (id: string, ...keys: string[]) => { for (const k of keys) assert.ok(itemIn(html, id).includes(seen(text[k] ?? `no ${k}`)), `${lang} ${id} ${k}`) }
    // Slackbot: one person adds it to the workspace, which may take its administrator; then everybody signs in alone.
    says('slackbot', 'need-admin', 'note-members'); assert.match(itemIn(html, 'slackbot'), /Dynamic Client Registration &#62; Save &#62; OAuth &#38; Permissions &#62; Install to Workspace<[\s\S]*Slackbot &#62; Apps &#62; \+</)
    says('genspark', 'need-paid', 'need-admin', 'note-members'); says('claude', 'note-owner', 'note-phone'); says('chatgpt', 'note-no-phone'); says('grok', 'note-grok-team'); says('oh-my-pi', 'note-codex-name'); says('harvey', 'note-members'); says('gemini-app', 'note-phone', 'need-us'); says('anythingllm', 'note-program')
    // Both give themselves the name of another product on the authorization page. Kiro signs in from its programs only, and Muse Code reads its settings only when it starts.
    for (const id of ['openclaude', 'craft-agents']) { says(id, 'note-claude-name'); assert.match(text['note-claude-name']!, /Claude Code/) }
    says('kiro', 'need-computer', 'note-no-web'); says('muse', 'note-restart')
    // On the join page that belongs to the way itself, not to what helps when nothing happens.
    assert.ok(readFileSync(join(out, lang === 'zh-CN' ? '' : lang, 'join/index.html'), 'utf8').split('id="way-muse"')[1]!.split('<details>')[0]!.includes(seen(text['note-restart']!)), lang)
    // Its maker names only a key for an address of one's own, so no sign-in page is promised.
    for (const id of ['doubao', 'qoder-ide', 'qoderwork', 'qwenwork', 'stackai', 'meta-muse']) { says(id, 'then-maybe'); for (const k of ['then-opens', 'then-asks']) assert.ok(!itemIn(html, id).includes(seen(text[k]!)), `${lang} ${id} ${k}`) }
    // Two ways stand in two lines, each with the place it belongs to.
    for (const [id, ...places] of [['chatgpt', 'desktop', 'plans'], ['raycast', 'desktop', 'iphone']] as const) for (const at of places) { const [before, after] = seen(text[`at-${at}`]!).split('{path}'); assert.ok(itemIn(html, id).includes(`<p>${before}<bdi class="path" lang="en">${seen((of(id).path as Record<string, string>)[at]!)}</bdi>${after}</p>`), `${lang} ${id} ${at}`) }
    // A server has no browser: one or two sentences, only where the helper can run on one.
    for (const a of agents.filter(a => a.state === 'bridge')) assert.equal(itemIn(html, a.id).includes(seen(text['agent-bridge-server']!)), !a.needs?.includes('computer'), `${lang} ${a.id}`)
    assert.match(text['agent-bridge-server']!, /curl/)
  }
  // The answer of the sign-in page holds for one minute only, and curl says that all is well even when it came too late.
  assert.match(textOf('en')['agent-bridge-server']!, /within one minute.* second terminal window.* first window does not end with “Exiting OK\.\.\.”, run the first command again\.$/); assert.match(textOf('zh-CN')['agent-bridge-server']!, /一分钟内.*第二个终端窗口.*“Exiting OK\.\.\.”.*再运行一次/)
  // The names people search for, old and new.
  const names = (id: string) => [of(id).name, ...of(id).aliases ?? []].join('|'); assert.match(names('coze'), /Coze.*TRAE 轻量版.*扣子/); assert.match(names('feishu-aily'), /豆包工作伙伴.*飞书.*企业工作伙伴/); assert.match(names('dingtalk-assistant'), /钉钉.*DEAP/)
  assert.doesNotMatch(names('microsoft-copilot'), /365|Office/)
})

test('changing or stopping is told in every language: take it out of the agent, and end its access on the page', () => {
  const out = join(tempDir(), 'out'); assert.equal(buildSite('production', out, { A2A_PUBLIC_MCP_URL: REAL }).code, 0)
  for (const lang of ['zh-CN', ...LANGS]) {
    const text = textOf(lang), html = readFileSync(join(out, lang === 'zh-CN' ? '' : lang, 'index.html'), 'utf8'), [before, after] = seen(text['after-stop']!).split('{connections}')
    assert.ok(text['after-stop']!.includes('a2a') && html.split('<dialog id="after-dialog"')[1]!.split('</dialog>')[0]!.includes(`${before}<a href="${toService(lang, '/connections')}" rel="noopener noreferrer" target="_blank">${seen(text['connections']!)}</a>${after}`), lang)
  }
})

test('an agent that cannot be connected waits hidden for the search, and never takes a tab', () => {
  const root = copyOfSources(), out = join(root, 'out'), cannot = directory(root).agents.filter(a => !connects(a))
  assert.equal(buildSite('production', out, { A2A_PUBLIC_MCP_URL: REAL }, root).code, 0)
  const all = readFileSync(join(out, 'agents/index.html'), 'utf8'), [shown, hidden] = all.split('<ul id="cannot" hidden>')
  for (const a of cannot) {
    for (const html of [page(out), shown!]) assert.ok(!html.includes(`id="agent-${a.id}"`), a.name)
    assert.ok(hidden!.includes(`id="agent-${a.id}"`), a.name)
  }
  assert.equal(hidden!.match(/目前还不能连接 A2A\.FUN。/g)?.length, cannot.length)
  editAgent(root, 'codex-cli', { state: 'waiting', usual: undefined })
  refuses(buildSite('production', join(root, 'out2'), {}, root), join(root, 'out2'), /codex-cli is on the front page, but cannot be connected/)
})

test('the directory names its source for every agent, and calls one tested only with a record', () => {
  for (const [change, message] of [
    [{ state: 'tested', evidence: 'reports/none.md' }, /called tested, but no record of people/], [{ state: 'tested', evidence: 'reports/real-runs/2026-12-25.md' }, /called tested, but no record of people/], [{ state: 'supported' }, /unknown group, state/],
    [{ docs: '' }, /must name its source/], [{ docs: 'http://x.test' }, /must name its source/], [{ add: null }, /does not say how it is added/], [{ then: {} }, /does not say how to sign in/],
    [{ then: { guess: 'x' } }, /unknown sign-in step or need/], [{ needs: ['luck'] }, /unknown sign-in step or need/], [{ snippet: 'codex mcp add a2a' }, /without \{endpoint\}/],
    [{ snippet: '{"url":"{endpoint}"' }, /JSON written as text/], [{ link: 'vscode:mcp?{endpoint}' }, /not a web address/],
  ] as const) {
    const root = copyOfSources(), out = join(root, 'out')
    editAgent(root, 'gemini-cli', change)
    for (const env of [{}, { A2A_PUBLIC_MCP_URL: REAL }] as Record<string, string>[]) refuses(buildSite('production', out, env, root), out, message)
  }
})

test('what a person did with the Companion does not make the way shown here a tested one', () => {
  const root = copyOfSources(), out = join(root, 'out'), file = join(root, 'reports/real-runs/2026-12-25.json'), run = JSON.parse(readFileSync(file, 'utf8')), evidence = 'reports/real-runs/2026-12-25.md'
  assert.deepEqual(run.clients.map((c: any) => [c.agent, c.route]), [['claude', 'native'], ['claude-code', 'companion']])
  editAgent(root, 'claude-code', { state: 'tested', evidence })
  refuses(buildSite('production', out, {}, root), out, /claude-code is called tested, but no record of people/)
  run.clients[1].route = 'native'; writeFileSync(file, JSON.stringify(run))
  assert.equal(buildSite('production', out, {}, root).code, 0)
  rmSync(join(root, evidence))
  refuses(buildSite('production', join(root, 'out2'), {}, root), join(root, 'out2'), /claude is called tested, but no record of people/)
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
    const texts = new Set(Object.values((JSON.parse(readFileSync(join(ROOT, `site/locales/${lang}.json`), 'utf8')) as { text: Record<string, string> }).text).map(s => s.replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`)))
    // Every name that a screen reader speaks is a text of this language, never an address or a leftover.
    for (const [, spoken] of html.matchAll(/ aria-label="([^"]*)"/g)) assert.ok(texts.has(spoken!), `${lang} speaks "${spoken}"`)
    for (const what of [/class="state"/g, /role="tabpanel"/g, /<dialog /g, /data-copy=/g]) assert.equal(count(html, what), count(original, what), `${lang} ${what}`)
    assert.doesNotMatch(html, /<code|\{\{|\{client\}|noindex/)
    // Nothing shown may be left in Chinese except the name of that language in the menu; the search knows names in every script. Japanese shares the characters.
    if (!['zh-CN', 'ja'].includes(lang)) assert.deepEqual(html.replace(/ data-find="[^"]*"/g, '').replace('>简体中文<', '><').replace('>日本語<', '><').match(/[\p{Script=Han}，。？！：；“”]+/gu)?.filter(s => !/^[“”]+$/.test(s)) ?? [], [], lang)
  }
})

type Shown = { assets: { name: string; title: string; body: string }[]; story: { name: string; who: string; quote: string; body: string }[]; text: Record<string, string> }
const shown = (lang: string) => JSON.parse(readFileSync(join(ROOT, `site/locales/${lang}.json`), 'utf8')) as Shown

test('an organization keeps ten kinds of assets, each with one example, on the website and in the README alike', () => {
  const NAMES = ['企业事实与知识', '生产技能', '生产流程', '判断标准与审美', '成功案例', '失败经验', '决策与战略', '业务数据与结果', '组织关系与资源', '组织学习与改进']
  assert.deepEqual(shown('zh-CN').assets.map(a => a.name), NAMES)
  for (const lang of ['zh-CN', ...LANGS]) {
    const { assets } = shown(lang)
    assert.equal(assets.length, 10, lang)
    for (const what of ['name', 'title', 'body'] as const) assert.equal(new Set(assets.map(a => a[what])).size, 10, `${lang} ${what}`)
  }
  for (const key of ['nav-assets', 'assets-label']) assert.equal(shown('zh-CN').text[key], '组织资产'); assert.equal(shown('zh-CN').text['assets-title'], '组织的智慧，\n可以积累成十类资产。')
  for (const [file, lang] of [['README.md', 'en'], ['README.zh-CN.md', 'zh-CN']] as const) {
    const rows = [...readFileSync(join(ROOT, file), 'utf8').matchAll(/^\| \*\*([^*]+)\*\* \| [^|]+ \|$/gm)].map(m => m[1])
    assert.deepEqual(rows, shown(lang).assets.map(a => a.name), file)
  }
  // One invented shop runs through all ten and the story. That it is invented, and that this is not only for shops, is said once, above them.
  assert.equal(shown('zh-CN').text['assets-lead'], '以一家卖露营灯的跨境电商团队为例，内容是虚构的。别的行业也一样用。')
  assert.match(shown('en').text['assets-lead']!, /made-up.*camping lamps.*any other business/)
  assert.match(JSON.stringify(shown('zh-CN').story), /日本站商品页/); assert.match(JSON.stringify(shown('en').story), /product page for Japan/)
  // The service keeps texts, so the example of a photo speaks of its description.
  assert.match(shown('zh-CN').assets[3]!.body, /两张图的说明/); assert.match(shown('en').assets[3]!.body, /photos, each described in words/)
})

test('no example of an asset and no step of the story is left in English', () => {
  const { assets: english, story } = shown('en')
  for (const lang of LANGS.filter(l => l !== 'en')) assert.deepEqual(shown(lang).assets.flatMap((a, i) => (['name', 'title', 'body'] as const).filter(k => a[k] === english[i]![k]).map(k => `assets.${i}.${k}`)), [], lang)
  for (const lang of LANGS.filter(l => l !== 'en')) assert.deepEqual(shown(lang).story.flatMap((a, i) => (['name', 'quote', 'body'] as const).filter(k => a[k] === story[i]![k]).map(k => `story.${i}.${k}`)), [], lang)
})

test('no translation is left in English, and every one keeps the names of our own tools and settings', () => {
  const texts = (lang: string) => (JSON.parse(readFileSync(join(ROOT, `site/locales/${lang}.json`), 'utf8')) as { text: Record<string, string> }).text, english = texts('en')
  for (const lang of LANGS.filter(l => l !== 'en')) {
    const own = texts(lang), same = Object.keys(english).filter(k => own[k] === english[k] && !/-en$|^(headline-stop|menu|home)$/.test(k))
    assert.deepEqual(same, [], lang)
    // Buttons on the pages of the service: see site-service.test.ts.
    for (const [key, words] of [['after-prompts', ['suggest_assets', 'get_version', 'report_use']], ['other-help', ['MCP', 'Streamable HTTP', 'OAuth']]] as const) {
      for (const w of words) assert.ok(own[key]!.includes(w), `${lang} ${key} lacks "${w}"`)
    }
  }
})

test('what a person brings along is called an agent, never a client', () => {
  for (const [key, said] of Object.entries(textOf('zh-CN'))) assert.doesNotMatch(said, /客户端|插件/, key)
  for (const [key, said] of Object.entries(textOf('en'))) assert.doesNotMatch(said.replace(/MCP CLI Client|\{client\}/g, ''), /\bclients?\b|\bplugin/i, key)
})

test('every language leads to the page where a person invites, accepts, checks and approves: after connecting, in the invitation dialog and on the join page', () => {
  const out = join(tempDir(), 'out'); assert.equal(buildSite('production', out, { A2A_PUBLIC_MCP_URL: REAL }).code, 0)
  for (const lang of ['zh-CN', ...LANGS]) {
    const text = textOf(lang), at = lang === 'zh-CN' ? '' : `${lang}/`
    const link = `<a href="${toService(lang, '/do')}" rel="noopener noreferrer" target="_blank">${text['do-link']}</a>`, read = (file: string) => readFileSync(join(out, at, file), 'utf8'), home = read('index.html'), join_ = read('join/index.html')
    const dialog = (id: string) => home.slice(home.indexOf(`<dialog id="${id}"`)).split('</dialog>')[0]!
    for (const [name, html] of [['after-dialog', dialog('after-dialog')], ['help-claude', dialog('help-claude')], ['invite-dialog', dialog('invite-dialog')], ['join', join_]] as const) assert.ok(html.includes(link), `${lang}: ${name}`)
    assert.doesNotMatch(home + join_, /\{do\}|\{connections\}/, lang)
  }
})

test('the privacy policy says in both languages what is kept about a reminder, what the pages keep, and who sees a name', () => {
  const policy = readFileSync(join(ROOT, 'site/privacy/index.html'), 'utf8')
  for (const said of [/the market or environment, the purpose,/, /市场或环境、用途/, /when you were last told that something is waiting for you there\. This is only a time, and nobody else/, /stored only when you submit it/, /上一次提醒你有事等你处理的时间。只记一个时间，组织里的其他人看不到/, /提交以后才会保存/,
    // Who wrote a method is told to whoever may read it, by the owner's decision of 2026-12-26; who left a question is not.
    /tell members who may read a method who wrote it/, /让能查看一个方法的成员知道是谁写的/, /see the question but not your name/, /能看到提问，看不到你的名字/,
    // The names that every member finds elsewhere, and what an owner takes along.
    /show the other members of your organizations who belongs to them, who confirmed a check of a workflow and who approved a decision/, /What an owner exports can contain these names/, /让你所在组织的其他成员知道组织里有谁、谁确认了流程中的一项检查、谁批准了一项决定/, /所有者导出的内容里可能有这些名字/]) assert.match(policy, said)
})

test('the privacy policy names the day it is published, the same in both languages', () => {
  const [en, zh] = readFileSync(join(ROOT, 'site/privacy/index.html'), 'utf8').split('<article id="zh"') as [string, string]
  assert.match(en, /<p>Last changed on 28 December 2026\.<\/p>/); assert.match(zh, /<p>最近修改：2026 年 12 月 28 日。<\/p>/)
})

test('the privacy policy and the terms promise no more than the service does, the same in both languages', () => {
  const read = (name: string) => readFileSync(join(ROOT, `site/${name}/index.html`), 'utf8').split('<article id="zh"'), [en, zh] = read('privacy') as [string, string], [termsEn, termsZh] = read('terms') as [string, string]
  for (const [text, all] of [
    // What is confirmed on a page, what is not, and where the text is meanwhile. Whose yes carries it out differs for the Companion.
    [en, [/your yes there carries it out\. Only with the A2A Companion/, /share something or to leave a question, the text you chose arrives here first/, /Feedback[^<]*sends it after your yes in the chat; there is no page for it, and you cannot take it back/]],
    [zh, [/你在页面上同意，就执行了。只有通过 A2A Companion/, /决定分享或留下提问时，选中的那段文字会先到达这里/, /反馈：你在对话里同意后，由智能体直接发出，没有确认页面，也不能撤回/]],
    // Nobody in an organization can delete, a name stays after leaving, and so does the record of a connection.
    [en, [/Nobody in the organization can delete it/, /stopped[^<]*does not delete it/, /once the period its owner chose has ended/, /goes on showing your name/, /agent you disconnected stays/]],
    [zh, [/组织里没有人能删除/, /停用[^<]*不等于删除/, /所有者选定的保留期满后/, /继续显示你的名字/, /断开的智能体[^<]*会保留/]],
    // Shared tables and long texts: only where they are switched on, who sees what, how long, and that an owner alone erases them.
    [en, [/files you did not choose to share/, /share, where the operator has switched this on/, /changed row before is deleted after 90 days/, /one exception is a shared table or long text: an owner can erase/]],
    [zh, [/没有选择分享的文件/, /只在运营方打开了这项功能时有/, /改动之前那几行里的内容，90 天后删除/, /只有一种例外，就是共用的表格和长文：所有者可以/]],
    [termsEn, [/an owner can export what may be exported, as long as exports are not paused and the organization is not being closed/]], [termsZh, [/只要导出没有暂停、组织没有在注销，所有者可以导出允许导出的内容/]],
  ] as const) for (const said of all) assert.match(text, said)
  assert.doesNotMatch(en + zh, /until the organization removes it|直到组织移除内容|<li>What you confirm:[^<]*feedback|<li>经你确认的内容：[^<]*反馈/); assert.doesNotMatch(termsEn + termsZh, /assets at any time|可以随时导出/)
  for (const [a, b] of [[en, zh], [termsEn, termsZh]]) assert.deepEqual([a!.match(/<(p|li|h2)>/g)!.length, /\d+ \w+ 20\d\d/.exec(a!)![0].split(' ')[0]], [b!.match(/<(p|li|h2)>/g)!.length, /月 (\d+) 日/.exec(b!)![1]], 'as many paragraphs, the same date')
})

test('a language that lacks a text, adds one or loses a placeholder stops the build', () => {
  for (const [change, message] of [
    [(d: any) => { delete d.text['privacy-1'] }, /lacks text\.privacy-1/], [(d: any) => { d.text.extra = 'x' }, /has text\.extra/], [(d: any) => { d.text.promise = '' }, /text\.promise is empty/],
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
  for (const file of [...['', 'agents/', 'join/'].flatMap(at => ['', ...LANGS.map(l => `${l}/`)].map(l => `${l}${at}index.html`)), 'unfold/index.html']) {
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
  // The join page is led by the browser's language in the same way as the front page.
  const front = vercel.redirects.filter(r => r.source === '/'); assert.equal(front.length, LANGS.length)
  assert.deepEqual(vercel.redirects.filter(r => r.source !== '/'), [...front.map(r => ({ ...r, source: '/(join/?)', destination: `${r.destination}join/` })), { source: '/guide.html', destination: '/', permanent: false }])
})

test('without a browser the page tests fail and say what to do, instead of passing with nothing checked', () => {
  assert.throws(() => loadPlaywright(() => { throw new Error('Cannot find module') }), /not installed.*CONTRIBUTING\.md.*SKIP_BROWSER=1/)
  const run = (skip: string) => spawnSync(process.execPath, ['--test', '--test-reporter=tap', join(ROOT, 'tests/clients/site.test.ts')], { cwd: ROOT, encoding: 'utf8', env: { PATH: process.env['PATH'], SKIP_BROWSER: skip } })
  const skipped = run('1'); assert.equal(skipped.status, 0); assert.match(skipped.stdout, /# SKIP SKIP_BROWSER=1/); assert.match(skipped.stdout, /^# pass 0$/m)
})

test('sizes stay in budget and the kit scripts are shipped unchanged', () => {
  const out = join(tempDir(), 'out')
  assert.equal(buildSite('production', out).code, 0)
  const first = ['index.html', 'styles.css', 'common.js', 'app.js', 'hero.js', 'unfold/paper.js', 'favicon.svg', 'media/folded.webp']
  assert.ok(first.reduce((n, f) => n + statSync(join(out, f)).size, 0) < 200_000)
  assert.doesNotMatch(page(out), /\.mp4|\.webm/)
  assert.ok(statSync(join(out, 'unfold/A2A.FUN_Unfold.mp4')).size < 3_000_000)
  for (const extra of ['agents.json', 'page.html', 'agents.html', 'join.html', 'locales', 'icons', 'media/render.mjs']) assert.ok(!existsSync(join(out, extra)), extra)
  assert.equal(digest(join(out, 'unfold/paper.js')), '7962313f1d325b657d231197d7c9d52afe7a10ebf32a8c1d8942e0b24f660343')
  assert.equal(digest(join(out, 'unfold/player.js')), '57e2ee1f2572d5e7f3fd7a050239418706689b5ed4fa8d26a75bd90e6c761d50')
})

test('what a test process builds is gone when it ends, also when a test failed', () => {
  for (const [end, code] of [['', 0], ['; throw new Error("x")', 1]] as const) {
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', `import { tempDir } from './tests/clients/site.kit.ts'; import { writeFileSync } from 'node:fs'; for (let i = 0; i < 2; i++) { const dir = tempDir(); writeFileSync(dir + '/x', 'x'); console.log(dir) }${end}`], { cwd: ROOT, encoding: 'utf8' }), made = run.stdout.trim().split('\n')
    assert.equal(run.status, code, run.stderr); assert.equal(made.length, 2); assert.deepEqual(made.filter(dir => existsSync(dir)), [])
  }
})
