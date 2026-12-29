/* Builds the public site from site/ and public/ with plain Node, no packages. The names of buttons on the pages of the
 * service come from apps/service/texts/ for every language that those pages are offered in.
 *
 *   node scripts/build-site.ts preview|production <output directory>
 *
 * preview     shows example commands on a reserved address, labelled as examples.
 * production  reads A2A_PUBLIC_MCP_URL and refuses to build if anything in it is a placeholder.
 *
 * site/agents.json is the one source for every agent: the tabs on the front page, the directory and the search.
 */
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { lookup, offered, type Tag } from '../apps/service/texts.ts'

const ROOT = resolve(import.meta.dirname, '..')
const EXAMPLE_ENDPOINT = 'https://api.a2a.example/mcp'
/** A page of the service in the language of this one: the service keeps the choice in a cookie of its own and goes on to the page. */
const service = (lang: string, page: 'connections' | 'do'): string => `https://api.a2a.fun/language/${tagOf(lang)}?next=/${page}`
const NODE = 'https://nodejs.org/en/download'

/** How to sign in after adding. The first one given is the usual way, any other is offered as "or". `opens` and `asks` need nothing typed; `maybe` promises nothing, because the maker names only a key. */
type Then = { opens?: true; asks?: true; maybe?: true; run?: string; type?: string; press?: string }
type Snippet = string | Record<string, unknown>
/**
 * One product. `path`, `then` and `needs` hold only makers' own menu names, paths and commands, or keys of a translated text, so that no
 * language needs its own copy. `state` and `evidence` are our own record and never shown, `aliases` only feed the search.
 * `solo`: it also answers other people, with the sign-in of whoever connected it. `each`: what an administrator chooses so that everybody signs in alone.
 * `alone`: what its owner chooses so that it answers nobody else. `path` has a line for each place (a text `at-…`) where a product is set up in different ways.
 * `serves`: the address on the person's own computer that `snippet`, a program they keep running, answers; that address is what the agent gets.
 * An agent that cannot be connected says `why`, and which products work `instead`.
 */
type Agent = {
  id: string; name: string; vendor: string; group: string; usual?: true; aliases?: string[]; state: string; docs: string; evidence?: string
  add?: string; path?: string | Record<string, string>; serves?: string; snippet?: Snippet; snippetFor?: string; older?: { for: string; snippet: string }; then?: Then; needs?: string[]; link?: string; phone?: true
  solo?: true; each?: string; alone?: string; notes?: string[]; why?: string; instead?: string[]
}
/** `front`: the tabs of the first screen. `makers`: other names of the companies, for the search. */
type Directory = { front: string[]; /** The few that the front page shows. All others stand on the page of the directory. */ home: string[]; makers: Record<string, string[]>; agents: Agent[] }
type Asset = { name: string; title: string; body: string }
type Step = { name: string; who: string; quote: string; body: string }
/** Everything a visitor reads, in one language. site/locales/zh-CN.json is the original; the others have the same shape. */
type Locale = { lang: string; name: string; text: Record<string, string>; assets: Asset[]; story: Step[] }
type Target = 'preview' | 'production'

class BuildError extends Error {}
const check = (ok: unknown, message: string): void => { if (!ok) throw new BuildError(message) }
const esc = (s: string): string => s.replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`)
const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8')

const SITE = 'https://a2a.fun'
/** Chinese is served at /, the others each in a folder of their own. The order is that of the menu. */
const LANGUAGES = ['zh-CN', 'en', 'es', 'fr', 'pt', 'de', 'it', 'pl', 'tr', 'ru', 'ar', 'ur', 'hi', 'bn', 'ja', 'ko', 'id', 'ms', 'vi', 'th']
const RIGHT_TO_LEFT = ['ar', 'ur']
/** The service knows Simplified Chinese as zh. */
const tagOf = (lang: string): Tag => (lang === LANGUAGES[0] ? 'zh' : lang) as Tag
const folder = (lang: string): string => (lang === LANGUAGES[0] ? '' : `${lang}/`)
/** The choice in the menu wins over the browser's language, which vercel.json reads for / and /join only when the address has no `lang`. */
const choose = (lang: string, at = ''): string => `/${folder(lang)}${at}${folder(lang) || at === 'agents/' ? '' : `?lang=${lang}`}`

const PLACEHOLDER_HOST = /(^|\.)(example|invalid|test|localhost|local|internal|example\.(com|net|org))$/i
const PLACEHOLDER_TEXT = /[\w-]\.(example|invalid)(?![\w-])|\bexample\.(com|net|org)\b|\blocalhost\b|\b127\.0\.0\.1\b|\b0\.0\.0\.0\b|\[::1?\]|\{\{|\{(endpoint|register|when)\b|\{base64:/i
/** The one address on the visitor's own computer that an agent's setup needs, and what keeps the helper program there from answering the network. */
const OWN_COMPUTER = /http:\/\/127\.0\.0\.1:8000\/sse|--host 127\.0\.0\.1\b/g

function checkEndpoint(value: string): string {
  let url: URL
  try { url = new URL(value) } catch { throw new BuildError('A2A_PUBLIC_MCP_URL is not a URL') }
  const host = url.hostname.replace(/\.$/, '')
  check(url.protocol === 'https:', 'A2A_PUBLIC_MCP_URL must start with https://')
  check(!PLACEHOLDER_HOST.test(host) && host.includes('.') && !/^[\d.]+$/.test(host) && !host.startsWith('['),
    'A2A_PUBLIC_MCP_URL is a placeholder or local address')
  check(!/todo|changeme|change-me|placeholder|your[-_]|<|%3c/i.test(value), 'A2A_PUBLIC_MCP_URL still contains placeholder text')
  check(!url.username && !url.password && !url.search && !url.hash, 'A2A_PUBLIC_MCP_URL must not contain credentials, a query or a fragment')
  return url.href
}

/** Has a way in: directly, or through a program on the person's own computer. */
const LISTED = ['tested', 'documented', 'bridge']
/** Found only by the search, which says that they cannot be connected: `waiting` until our service accepts them, `none` until the maker does. */
const REFUSED = ['waiting', 'none']
/** What a product mainly is for the person who uses it, by its maker's own description. Every one is a text `group-…`, and they are shown in this order: what everybody uses comes before what programmers use. */
const GROUPS = ['personal', 'coding', 'client', 'builder', 'business'], WAYS = ['command', 'inside', 'chat', 'file', 'settings']
const THEN = ['opens', 'asks', 'maybe', 'run', 'type', 'press'] as const, NEEDS = ['paid', 'admin', 'us', 'adult', 'google', 'history', 'english', 'computer', 'node', 'mac', 'windows', 'android', 'self']
const NOTES = ['owner', 'phone', 'no-phone', 'no-web', 'desktop', 'bot', 'claude-code', 'chat', 'model', 'grok-team', 'codex-name', 'claude-name', 'restart', 'members', 'runs', 'program', 'cloud'], PLACES = ['desktop', 'plans', 'iphone'], WHY = ['maker', 'key', 'id', 'shared', 'engine', 'unknown']
/** Links that open an app in place of a web page: one form per product, as its maker documents it. */
const APPS: Record<string, string> = {
  cursor: 'cursor://anysphere.cursor-deeplink/mcp/install?name=a2a&config=', goose: 'goose://extension?url=', 'qoder-ide': 'qoder://aicoding.aicoding-deeplink/mcp/add?name=a2a&config=', 'lm-studio': 'lmstudio://add_mcp?name=a2a&config=', 'github-copilot-vscode': 'vscode:mcp/install?',
}
/** The program that signs in for agents that cannot. It keeps one sign-in per address and options, so both commands carry the same, and the name keeps two agents on one computer apart. */
const HELPER = 'mcp-remote@0.19.1', helped = (a: Agent): string[] => ['{endpoint}', '--authorize-param', `agent=${a.id}`]
const firstCommand = (a: Agent): string => `npx -y -p ${HELPER} mcp-remote-client ${helped(a).join(' ')}`
const startsHelper = (a: Agent): boolean => { const args = ['-y', HELPER, ...helped(a)], text = typeof a.snippet === 'string' ? a.snippet : JSON.stringify(a.snippet); return new RegExp(`npx ${args.join(' ').replace(/[{}.]/g, '\\$&')}(?=$|")`).test(text) || text.includes(`"command":"npx","args":${JSON.stringify(args)}`) }
/** The one word for how an agent is connected, a text `way-…`. */
const wayIn = (a: Agent): 'tap' | 'settings' | 'command' | 'file' | 'type' | 'helper' | 'admin' => a.state === 'bridge' ? 'helper' : a.link ? 'tap' : a.needs?.includes('admin') ? 'admin' : a.add === 'inside' || a.add === 'chat' ? 'type' : a.add as 'settings' | 'command' | 'file'
const listed = (a: Agent): boolean => LISTED.includes(a.state)
const RUNS = 'reports/real-runs/'
/** Whether a person is on record as having connected this agent the way we show. Our Companion is another way and proves nothing about this one. */
function onRecord(a: Agent): boolean {
  return readdirSync(join(ROOT, RUNS)).filter(f => f.endsWith('.json')).map(f => JSON.parse(read(RUNS + f)) as { record: string; people: number; clients: { agent: string; route: string }[] })
    .some(r => r.people > 0 && r.record === a.evidence && existsSync(join(ROOT, r.record)) && r.clients.some(c => c.agent === a.id && c.route === 'native'))
}
function checkAgents({ front, home, makers, agents }: Directory): void {
  const ids = agents.map(a => a.id), vendors = new Set(agents.map(a => a.vendor)), known = (words: string[], from: readonly string[]): boolean => words.every(w => from.includes(w))
  check(new Set(ids).size === ids.length, 'site/agents.json repeats an id')
  for (const id of [...front, ...home]) check(agents.some(a => a.id === id && listed(a)), `site/agents.json: ${id} is on the front page, but cannot be connected`)
  for (const name of Object.keys(makers)) check(vendors.has(name), `site/agents.json: nothing is made by ${name}`)
  for (const a of agents) {
    const where = `site/agents.json: ${a.id}`, text = typeof a.snippet === 'string' ? a.snippet : JSON.stringify(a.snippet ?? ''), then = Object.keys(a.then ?? {})
    check(GROUPS.includes(a.group) && [...LISTED, ...REFUSED].includes(a.state) && (!a.add || WAYS.includes(a.add)), `${where} has an unknown group, state or way to add it`)
    check(/^https:\/\/[^\s"<>]+$/.test(a.docs), `${where} must name its source`)
    check(a.state !== 'tested' || onRecord(a), `${where} is called tested, but no record of people under ${RUNS} says that it was connected this way (${a.evidence ?? 'none given'})`)
    check(known(then, THEN) && known(a.needs ?? [], NEEDS), `${where} has an unknown sign-in step or need`)
    check([a.snippet && text, a.older?.snippet, a.link].every(t => !t || /\{endpoint%?\}/.test(t)), `${where} has a snippet or link without {endpoint}`)
    check(typeof a.snippet !== 'string' || !/^\s*[{[]"/.test(a.snippet), `${where} has JSON written as text`)
    check(!a.link || a.link.startsWith(APPS[a.id] ?? 'https://'), `${where} has a link that is not a web address or the known form for this app`)
    check(known(a.notes ?? [], NOTES), `${where} has an unknown note`)
    check(typeof a.path !== 'object' || known(Object.keys(a.path), PLACES), `${where} is set up in an unknown place`)
    check(!a.serves || (a.state === 'bridge' && a.serves.replace(OWN_COMPUTER, '') === ''), `${where} may serve only the one address on the person's own computer`)
    check(listed(a) ? !a.why && !a.instead : WHY.includes(a.why ?? ''), `${where} does not say why it cannot be connected, or says so although it can`)
    check((a.instead ?? []).every(id => agents.some(b => b.id === id && listed(b))), `${where} names something instead that cannot be connected`)
    if (!listed(a)) { check(!a.usual, `${where} is among the usual ones, but cannot be connected`); continue }
    check(a.add && (a.snippet || a.add === 'settings') && (a.path || !['file', 'settings'].includes(a.add)), `${where} does not say how it is added`)
    check(then.length, `${where} does not say how to sign in`)
    check(a.state !== 'bridge' || startsHelper(a), `${where} must start the helper as ${HELPER} with its own name`)
  }
}

/** One path per string, so two languages can be compared: `text.how`, `assets.3.title`. */
const strings = (v: unknown, path = ''): [string, string][] => typeof v === 'string' ? [[path, v]]
  : Object.entries(v as object).flatMap(([k, x]) => strings(x, path ? `${path}.${k}` : k))
const placeholders = (s: string): string => (s.match(/\{\w+\}/g) ?? []).sort().join()
/** Second-language lines and marks that a language may leave out. */
const OPTIONAL = /^text\.(.*-en|headline-stop|legal-in)$/
/** What a visitor is told to press, to choose or to open on the pages of the service, as it is called there. A text says `“{press_join}”[ (its meaning)]`: what stands in square brackets is left out once that page speaks the reader's language. */
const NAMES: Record<string, [zh: string, en: string]> = {
  press_join: ['加入', 'Join'], press_allow: ['连接，并自动查找方法（推荐）', 'Connect with automatic lookup'], press_only: ['只连接，需要时我再让它找', 'Connect only, ask when needed'], press_another: ['换一个账号', 'Use another account'], press_new: ['创建新组织并固定使用它', 'Create a new organization and always use it'],
  page_connections: ['我的连接', 'My connections'], page_do: ['等你处理的事', 'Waiting for you'],
}
/** The texts that are nothing but the name of such a page. Until the page speaks the language they are ours to translate. */
const TITLES: Record<string, string> = { connections: 'page_connections', 'do-link': 'page_do' }
function withNames(locale: Locale): Locale {
  const tag = tagOf(locale.lang), file = `site/locales/${locale.lang}.json`, translated = tag !== 'en' && offered.has(tag), own = Object.fromEntries(Object.entries(TITLES).map(([key, name]) => [name, locale.text[key]!]))
  const named = (name: string): string => {
    const [zh, en] = NAMES[name]!, text = tag === 'zh' ? zh : translated ? lookup(en, tag) : own[name] ?? en.replace("'", '’')
    check(text, `apps/service/texts/${tag}.json has no "${en}"`)
    return text!
  }
  return { ...locale, text: Object.fromEntries(Object.entries(locale.text).map(([key, text]) => {
    const said = (TITLES[key] ? `{${TITLES[key]}}` : text).replace(/(\{\w+\}\s?[”“»’」])\[([^[\]]*)\]/g, (_, name: string, meaning: string) => name + (translated ? '' : meaning))
    check(!/[[\]]/.test(said), `${file}: text.${key} has a square bracket that does not follow the name of a button`)
    return [key, said.replace(/\{(\w+)\}/g, (as, name: string) => (Object.hasOwn(NAMES, name) ? named(name) : as))]
  })) }
}

function loadLocales(): Locale[] {
  const all = LANGUAGES.map(lang => ({ lang, locale: JSON.parse(read(`site/locales/${lang}.json`)) as Locale }))
  const original = new Map(strings(all[0]!.locale))
  for (const { lang, locale } of all) {
    const own = new Map(strings(locale)), file = `site/locales/${lang}.json`
    check(locale.lang === lang, `${file} says it is "${locale.lang}"`)
    for (const [path, text] of original) {
      check(own.has(path), `${file} lacks ${path}`)
      check(own.get(path) || OPTIONAL.test(path), `${file}: ${path} is empty`)
      check(placeholders(own.get(path)!) === placeholders(text), `${file}: ${path} must keep ${placeholders(text) || 'no placeholders'}`)
    }
    for (const path of own.keys()) check(original.has(path), `${file} has ${path}, which the original does not`)
  }
  return all.map(l => withNames(l.locale))
}

type Words = (key: string, name?: string) => string
function wordsOf(locale: Locale): Words {
  return (key, name = '') => {
    const text = locale.text[key]
    check(text !== undefined, `site/locales has no text "${key}"`)
    // Chinese sets product names apart with spaces.
    return text!.replace('{client}', () => (locale.lang.startsWith('zh') && !/^\p{Script=Han}/u.test(name) ? ` ${name} ` : name)).trim()
  }
}

const copyIcon = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true"><rect x="8" y="8" width="12" height="13" rx="2"/><path d="M4 16H3V3H15V4"/></svg>'
const tab = (id: string, first: boolean, inner: string): string =>
  `<button id="tab-${id}" type="button" role="tab" aria-controls="panel-${id}" aria-selected="${first}" tabindex="${first ? 0 : -1}">${inner}</button>`
const panel = (id: string, first: boolean, cls: string, inner: string, name = ''): string =>
  `<div id="panel-${id}" class="${cls}"${name && ` data-name="${esc(name)}"`} role="tabpanel" aria-labelledby="tab-${id}"${first ? '' : ' hidden'}>\n${inner}\n</div>`

/** What the search compares: no accents, width, case, spaces or marks. site/common.js does the same to what is typed. */
const plain = (text: string): string => text.normalize('NFKD').toLowerCase().replace(/[\p{M}\p{P}\p{S}\s]/gu, '')

/** JSON as people write it, with short lists on one line. */
const written = (s: Snippet, dense = false): string => typeof s === 'string' ? s : dense ? JSON.stringify(s) : JSON.stringify(s, null, 2).replace(/\[[^[\]{}]*\]/g, list => JSON.stringify(JSON.parse(list)).replaceAll('","', '", "'))
/** `{endpoint%}` is the address inside another address, `{register}` where a client registers itself, `{base64:…}` a piece that the maker wants encoded. */
const filled = (text: string, endpoint: string): string => text.replaceAll('{endpoint%}', () => encodeURIComponent(endpoint)).replaceAll('{endpoint}', () => endpoint).replaceAll('{register}', () => new URL('/oauth/register', endpoint).href)
  .replace(/\{base64:(.*)\}$/, (_, inner: string) => encodeURIComponent(Buffer.from(inner).toString('base64')))

/** Chinese and Japanese set no space between sentences or after a colon. */
const between = (lang: string): string => /^(zh|ja)/.test(lang) ? '' : ' '

/** A short Chinese title breaks after 的 or a comma and not inside a word, see .assetbody h3 in the styles. */
const whole = (lang: string, title: string): string => /^zh/.test(lang) ? esc(title).replace(/的(?=.)/g, '的<wbr>') : esc(title)

/** Words and short phrases that a browser would break, because the language sets no spaces, or sets them inside a word too. */
const UNBROKEN: Record<string, string[]> = {
  'zh-CN': ['来试，', '也好用。', '留给大家', '商品页的方法', '运输说明', '把这一点补上'], ja: ['方法', 'いくつか'], th: ['ความผิดพลาด', 'ทบทวน', 'แบบไหน', 'สั่งซื้อ', 'น้ำเสียง', 'ร่วมงาน'],
  ko: ['몇 시간', '몇 편', '한 달 뒤'], vi: ['sản phẩm', 'thế nào', 'giảm giá'], ur: ['پلیٹ فارمز', 'پلیٹ فارم', 'فی الحال'], fr: ['Avons-nous'],
}
const kept = (lang: string, html: string): string => UNBROKEN[lang] ? html.replace(new RegExp(UNBROKEN[lang].join('|'), 'g'), '<span class="keep">$&</span>') : html
/** The dot before the agent of a person in the story goes to the next line together with the agent. */
const person = (who: string): string => esc(who).replace(/· \S+$/, '<span class="keep">$&</span>')

/** The pieces that say how one agent is added. Makers' own menu names and paths stay in English and left to right. */
function steps(t: Words, lang: string, endpoint: string | null) {
  const e = (key: string): string => esc(t(key)), chinese = lang === LANGUAGES[0], gap = between(lang)
  // A Chinese product's own name and labels stand in brackets and help only those who read them.
  const own = (text: string): string => esc(chinese ? text : text.replace(/\s*\([^)]*\p{Script=Han}[^)]*\)/gu, ''))
  const path = (text: string): string => `<bdi class="path" lang="en">${own(text)}</bdi>`
  const how = (a: Agent): string => typeof a.path === 'object' ? Object.entries(a.path).map(([at, p]) => e(`at-${at}`).replace('{path}', () => path(p))).join('</p>\n<p>') : e(`agent-${a.add}`).replace('{path}', () => path(a.path as string ?? ''))
  /** Such a file or box may already hold other servers. */
  const keep = (a: Agent): string => a.add === 'file' || (a.add === 'settings' && typeof a.snippet === 'object') ? `<p>${e('agent-keep')}</p>` : ''
  const block = (id: string, text: string, label = '', cls = 'action'): string => endpoint === null ? ''
    : `${label && `<p class="for" lang="en">${esc(label)}</p>`}<code id="${id}" dir="ltr">${esc(filled(text, endpoint))}</code><button type="button" class="${cls} js" data-copy="${id}">${e(text === '{endpoint}' ? 'copy-address' : 'copy')}</button>`
  /** `spot` makes the ids unique when an agent is on the page twice. */
  const signs = (a: Agent, spot: string): string[] => endpoint === null ? [] : THEN.filter(k => a.then?.[k]).map((k, n) => {
    const what = a.then![k]!, id = `${spot}-${a.id}`
    return `<p>${e(`${n ? 'or' : 'then'}-${k}`)}${what === true ? '' : k === 'run' ? `${gap}<code class="line" id="${id}" dir="ltr">${esc(what)}</code> <button type="button" class="copy js" data-copy="${id}">${e('copy')}</button>` : `${gap}${path(what)}`}</p>`
  })
  /** With the helper a person signs in first, before the agent is touched. */
  const signIn = (a: Agent, spot: string): string[] => a.state === 'bridge' ? [] : signs(a, spot)
  const first = (a: Agent, spot: string): string => a.state !== 'bridge' ? '' : [`<p>${a.serves ? '1. ' : ''}${e('agent-bridge').replace('{node}', `<a href="${NODE}" rel="noopener noreferrer" target="_blank">Node.js 22</a>`)}</p>`, block(`${spot}-first-${a.id}`, firstCommand(a)), ...signs(a, `${spot}-run`), `<p>${[e('agent-bridge-done'), ...a.needs?.includes('computer') ? [] : [e('agent-bridge-server')]].join(gap)}</p>`].join('\n')
  const button = (a: Agent, cls = 'open action'): string => a.link && endpoint !== null ? `<a class="${cls}" href="${esc(filled(a.link, endpoint))}"${APPS[a.id] ? '' : ' rel="noopener noreferrer" target="_blank"'}>${e(APPS[a.id] ? 'agent-app' : 'agent-link')}</a>` : ''
  const link = (a: Agent): string => button(a) && `<p>${button(a)}</p>`
  /** Without the app such a link does nothing at all, and no page can see that. */
  const none = (a: Agent): string => APPS[a.id] && link(a) ? `<p>${e('agent-app-none')}</p>` : ''
  const add = (a: Agent, spot: string): string => {
    // Where one press does it, that is the only green button, and copying is the other way.
    const cls = a.link && endpoint !== null ? 'open' : 'action'
    const given = block(`${spot}-add-${a.id}`, written(a.snippet || '{endpoint}'), a.snippetFor, cls)
    return [first(a, spot), ...a.serves ? [`<p>2. ${e('agent-serves')}</p>`, given, `<p>3. ${how(a)}</p>`, block(`${spot}-serves-${a.id}`, a.serves)] : [`<p>${how(a)}</p>`, keep(a), given]].filter(Boolean).join('\n')
  }
  const older = (a: Agent, spot: string): string => a.older ? block(`${spot}-older-${a.id}`, a.older.snippet, a.older.for, 'open') : ''
  const needs = (a: Agent): string => a.needs || a.phone ? `<p class="needs">${[...(a.needs ?? []).map(n => `need-${n}`), ...(a.phone ? ['agent-phone'] : [])].map(k => `<span>${e(k)}</span>`).join('')}</p>` : ''
  const said = (lines: string[]): string => lines.map(s => `<p class="mind">${s}</p>`).join('')
  /** Who acts with this sign-in: a person must know it before connecting. */
  const mind = (a: Agent): string => said([...a.solo ? [e('agent-solo')] : [], ...a.alone ? [e('agent-alone').replace('{path}', () => path(a.alone!))] : [], ...a.each ? [e('agent-each').replace('{path}', () => path(a.each!))] : []])
  const notes = (a: Agent, some = (_: string): boolean => true): string => said((a.notes ?? []).filter(some).map(n => e(`note-${n}`).replace('{claude}', `<a href="/${folder(lang)}join/#way-claude" lang="en">Claude</a>`)))
  /** Where it cannot be added or used, for the first screen: somebody on a phone must know it before starting. */
  const limits = (a: Agent): string => { const said = [...(a.needs ?? []).filter(n => n === 'computer').map(n => `need-${n}`), ...(a.notes ?? []).filter(n => ['no-phone', 'no-web'].includes(n)).map(n => `note-${n}`)]; return said.length ? `<p class="needs">${said.map(k => `<span>${e(k)}</span>`).join('')}</p>` : '' }
  const docs = (a: Agent): string => `<p><a href="${esc(a.docs)}" rel="noopener noreferrer" target="_blank">${e('agent-docs')}</a></p>`
  const all = (a: Agent, spot: string): string => [
    link(a), none(a), a.link && endpoint !== null ? `<p>${e('agent-other')}</p>` : '', add(a, spot), older(a, spot), signIn(a, `${spot}-run`).join(''), mind(a), notes(a), needs(a), docs(a),
  ].filter(Boolean).join('\n')
  /** The join page: one way to add it and one to sign in. Whatever else there is waits below, for when nothing happens. */
  const one = (a: Agent, spot: string): { way: string; spare: string } => {
    const [first = '', ...others] = signIn(a, `${spot}-run`), quick = link(a), before = (n: string): boolean => ['no-phone', 'restart'].includes(n)
    return { way: [notes(a, n => n === 'cloud'), quick ? quick + none(a) : add(a, spot), first, mind(a), notes(a, before), needs(a)].filter(Boolean).join('\n'), spare: [quick && add(a, spot), older(a, spot), ...others, notes(a, n => n !== 'cloud' && !before(n)), docs(a)].filter(Boolean).join('\n') }
  }
  return { how, button, limits, notes, signIn, all, one, own }
}

/** The groups with their agents. The front page shows a few and leads to the page with all of them, from which site/common.js takes the rest for the search. */
function groups(d: Directory, t: Words, lang: string, endpoint: string | null, whole: boolean): string {
  const e = (key: string): string => esc(t(key)), { own, all } = steps(t, lang, endpoint)
  const found = (a: Agent): string => esc([...new Set([a.name, a.vendor, ...a.aliases ?? [], ...d.makers[a.vendor] ?? []].map(plain))].join('|'))
  const head = (a: Agent): string => `<b lang="en">${own(a.name)}</b><span class="mark"><span lang="en">${own(a.vendor)}</span>${listed(a) ? `<em>${e(`way-${wayIn(a)}`)}</em>` : ''}</span>`
  /** Where no product takes its place, the well-known ones for the same kind of use, or else those that anybody can use. What only runs models for others names its own way out. */
  const known = d.front.map(id => d.agents.find(b => b.id === id)!), usable = (a: Agent): string[] => a.why === 'engine' ? [] : a.instead ?? (known.some(b => b.group === a.group) ? known.filter(b => b.group === a.group) : known.filter(b => b.group !== 'coding')).map(b => b.id)
  /** Why not, and what works in its place. */
  const cannot = (a: Agent): string => [e('agent-cannot'), e(`cannot-${a.why}`), ...usable(a).length ? [e('cannot-instead').replace('{agents}', () => usable(a).map(id => `<a href="#agent-${id}" lang="en">${own(d.agents.find(b => b.id === id)!.name)}</a>`).join(' / '))] : []].join(between(lang))
  const item = (a: Agent): string => `<li id="agent-${a.id}" data-find="${found(a)}"><details name="agent"><summary>${head(a)}</summary><div>\n${all(a, 'dir')}</div></details></li>`
  const parts = GROUPS.map(g => {
    const of = d.agents.filter(a => a.group === g && listed(a)).sort((a, b) => Number(!!b.usual) - Number(!!a.usual)), shown = whole ? of : []
    return `<section class="group" id="${g}"${whole ? '' : ' hidden'}><h3>${e(`group-${g}`)}<span>${of.length}</span></h3><ul>\n${shown.map(item).join('\n')}\n</ul></section>`
  })
  if (!whole) parts.unshift(`<section class="group" id="few"><ul>\n${d.home.map(id => item(d.agents.find(a => a.id === id)!)).join('\n')}\n</ul></section>`)
  if (whole) parts.push(`<ul id="cannot" hidden>\n${d.agents.filter(a => !listed(a)).map(a => `<li id="agent-${a.id}" data-find="${found(a)}">${head(a)}<p>${cannot(a)}</p></li>`).join('\n')}\n</ul>`)
  return parts.join('\n')
}

type Site = { target: Target; endpoint: string | null; directory: Directory; locales: Locale[] }
/** The pages in every language: the front page, the whole directory, and what to do with an invitation. */
const PAGES = ['', 'agents/', 'join/']

function page(site: Site, locale: Locale, at: string): string {
  const { target, endpoint, directory, locales: all } = site, { assets, story } = locale, { lang } = locale
  const t = wordsOf(locale), e = (key: string, name?: string): string => esc(t(key, name)), preview = target === 'preview', chinese = lang === LANGUAGES[0]
  const show = steps(t, lang, endpoint), live = endpoint !== null && !preview, count = String(directory.agents.filter(listed).length), agents = directory.front.map(id => directory.agents.find(a => a.id === id)!)
  const away = (href: string, key: string): string => `<a href="${href}" rel="noopener noreferrer" target="_blank">${e(key)}</a>`
  /** A text that names the page where the person does what no agent may do, with the way there. */
  const onPage = (key: string): string => e(key).replace('{do}', () => away(service(lang, 'do'), 'do-link'))
  const dialog = (id: string, title: string, lines: string[]): string =>
    `<dialog id="${id}" aria-labelledby="${id}-title"><form method="dialog"><button aria-label="${e('close')}">×</button></form><h3 id="${id}-title">${title}</h3>${lines.map(l => (/^<(p|div|ul|ol|a class)\b/.test(l) ? l : `<p>${l}</p>`)).join('')}</dialog>`
  const legalIn = t('legal-in') && ` <small>${e('legal-in')}</small>`
  /** What happens after connecting, a first sentence to try, and what to do while the organization is still empty. */
  const afterwards = (spot: string): string[] => [
    e('after-page'),
    `<div class="try"><p>${e('after-try-lead')}</p><q id="${spot}">${e('after-try')}</q><button type="button" class="action js" data-copy="${spot}">${e('copy')}</button></div>`,
    e('after-keep'), e('after-prompts'), onPage('after-do'),
    ...['after-change', 'after-stop'].map(key => e(key).replace('{connections}', () => away(service(lang, 'connections'), 'connections'))),
  ]
  const front = [
    ...agents.map(a => ({ id: a.id, name: a.name.replace(/ CLI$/, ''), shell: a.add === 'command', text: written(a.snippet || '{endpoint}', true), link: show.button(a), help: show.all(a, 'help'),
      say: `${a.link ? '' : a.add === 'settings' ? `<p>${e('front-settings')}</p>` : a.add === 'file' ? `<p>${show.how(a)}</p>` : ''}${show.signIn(a, 'front-run')[0] ?? ''}${show.limits(a)}${show.notes(a, n => n === 'cloud')}` })),
    { id: 'other', name: t('other'), shell: false, text: '{endpoint}', link: '', help: `<p>${e('other-help')}</p>`, say: `<p><a href="/${folder(lang)}agents/">${e('agents-all')}</a></p>` },
  ]
  const FIRST = 'claude-code'                                // what computers start with; site/app.js starts phones with Claude
  const clientPanel = (c: (typeof front)[number]): string => {
    const id = `command-${c.id}`
    const words = e(preview ? 'copy-example' : c.shell ? 'copy-command' : c.text === '{endpoint}' ? 'copy-address' : 'copy')
    // Where one press opens the page with everything filled in, that is the main button, and copying the address is the other way.
    const body = live && c.link ? `${c.link}<code id="${id}" dir="auto">${esc(filled(c.text, endpoint!))}</code><button type="button" class="copy js" data-copy="${id}">${words}</button>`
      : endpoint !== null ? `<div class="typed" dir="ltr"><span class="symbol" aria-hidden="true">${c.shell ? '$' : '·'}</span><code id="${id}" dir="auto">${esc(filled(c.text, endpoint))}</code></div><button type="button" class="action js" data-copy="${id}">${copyIcon}<span>${words}</span></button>`
      : `<span class="state">${e('badge-closed')}</span><span>${e('closed-text', c.id === 'other' ? t('other-called') : c.name)}</span>`
    return panel(`client-${c.id}`, c.id === FIRST, 'client', `<div class="terminal${live && c.link ? ' linked' : ''}">${body}</div>
<div class="assist"><div>${live ? c.say : e(preview ? 'preview-notice' : 'closed-notice')}</div><button type="button" class="js" data-dialog="help-${c.id}">${e('how')}</button></div>`, c.name)
  }
  const home = `/${folder(lang)}`, link = (l: string): string => `${SITE}/${folder(l)}${at}`
  /** The join page asks one question and then shows only that agent's steps. Nothing is chosen for anybody, and without scripts all of them stand there. */
  const joining = (): string => {
    if (endpoint === null) return `<p>${e('closed-notice')}</p>`
    const ways = [...agents.map(a => ({ id: a.id, name: a.name.replace(/ CLI$/, ''), ...show.one(a, 'join') })), { id: 'other', name: t('join-other'), spare: `<p>${e('other-help')}</p>`,
      way: `<p>${e('join-other-more')}</p>\n<code id="join-add-other" dir="ltr">${esc(endpoint)}</code><button type="button" class="action js" data-copy="join-add-other">${e('copy-address')}</button>\n<p><a class="open" href="/${folder(lang)}agents/">${e('join-agents')}</a></p>` }]
    return `<div id="ways" class="js" role="group" aria-labelledby="which">${ways.map(w => `<button type="button" aria-expanded="false" aria-controls="way-${w.id}">${read(`site/icons/${w.id}.svg`).trim()}${esc(w.name)}</button>`).join('\n')}</div>
${ways.map(w => `<div id="way-${w.id}" class="way" hidden><h3>${esc(w.name)}</h3>\n${w.way}\n<details><summary>${e('join-if-not')}</summary><div>\n${w.spare}\n</div></details></div>`).join('\n')}`
  }
  const slots: Record<string, string> = {
    ...Object.fromEntries(Object.entries(locale.text).map(([k, text]) => [k, esc(text).replaceAll('\n', '<br>')])),
    // The four beliefs are one sentence. As headings of their own they need no mark at the end.
    ...Object.fromEntries([1, 2, 3, 4].map(i => [`idea-${i}`, esc(t(`idea-${i}`).replace(/[\p{P}\s]+$/u, ''))])),
    // On a phone the line would break inside this word.
    'idea-title': esc(t('idea-title')).replaceAll('\n', '<br>').replaceAll('自己的', '<span class="keep">自己的</span>'),
    lang, dir: RIGHT_TO_LEFT.includes(lang) ? 'rtl' : 'ltr', name: esc(locale.name), url: link(lang), 'og-locale': new Intl.Locale(lang).maximize().toString().replace(/^(\w+)-\w+-(\w+)$/, '$1_$2'),
    alternates: [...all.map(l => `<link rel="alternate" hreflang="${l.lang}" href="${link(l.lang)}">`), `<link rel="alternate" hreflang="x-default" href="${link('en')}">`].join('\n'),
    languages: all.map(l => `<li><a href="${choose(l.lang, at)}" lang="${l.lang}" hreflang="${l.lang}"${l === locale ? ' aria-current="page"' : ''}>${esc(l.name)}</a></li>`).join('\n'),
    start: choose(lang), directory: `${home}agents/`,
    // The two pages hold both languages, English first. Who reads neither is told so before opening them. site/legal.js leads back by the tag.
    legal: `#${tagOf(lang)}`, 'legal-in': legalIn,
    robots: preview ? '<meta name="robots" content="noindex">' : '',
    'agents-intro': e('agents-lead').replace('{count}', count), agents: groups(directory, t, lang, endpoint, at === 'agents/'),
    'client-tabs': front.map(c => tab(`client-${c.id}`, c.id === FIRST, read(`site/icons/${c.id}.svg`).trim() + esc(c.name))).join('\n'),
    'client-panels': front.map(clientPanel).join('\n'),
    'asset-tabs': assets.map((a, i) => tab(`asset-${i}`, !i, `<span>${kept(lang, esc(a.name))}</span>`)).join('\n'),
    'asset-panels': assets.map((a, i) => panel(`asset-${i}`, !i, 'assetbody', `<div class="kind">${kept(lang, esc(a.name))}</div><h3>${kept(lang, whole(lang, a.title))}</h3><p>${kept(lang, esc(a.body))}</p>`)).join('\n'),
    'story-tabs': story.map((s, i) => tab(`story-${i}`, !i, esc(s.name))).join('\n'),
    'story-panels': story.map((s, i) => panel(`story-${i}`, !i, 'step', `<div class="kind">${person(s.who)}</div><strong><q>${kept(lang, esc(s.quote))}</q></strong><p>${kept(lang, esc(s.body))}</p>`)).join('\n'),
    // On a phone it breaks after the comma and not inside a word.
    'hero-line': chinese ? e('hero-line').replace(/[^，]+，?/g, part => `<span>${part}</span>`) : e('hero-line'),
    'start-lead': kept(lang, e('start-lead')), 'start-3-more': onPage('start-3-more'), 'start-invited': `<a href="${choose(lang, 'join/')}">${e('start-invited')}</a>`,
    // What people ask before they connect anything, on the join page. Both must agree with site/privacy and site/terms.
    'before-connecting': `<p class="before"><span>${e('connect-private')}</span>${between(lang)}<span>${e('connect-free')}</span></p>\n`,
    // Until connections are open an invitation cannot be answered, so the page does not offer it.
    'invite-button': live || preview ? `<button id="invite" class="js" type="button" data-dialog="invite-dialog">${e('invite')}</button>\n` : '',
    'join-lost': onPage('join-lost'), 'invite-own': onPage('invite-own'), 'own-pages': `<div class="links">${away(service(lang, 'connections'), 'connections')}</div>`, 'join-ways': at === 'join/' ? joining() : '',
    dialogs: at === 'join/' ? '' : [
      ...at ? [] : front.map(c => dialog(`help-${c.id}`, e('how-title', c.id === 'other' ? t('other-called') : c.name), [...(live ? [] : [e(preview ? 'preview-intro' : 'closed-intro'), ...(preview ? [] : [e('help-later')])]), c.help, ...afterwards(`try-${c.id}`)])),
      dialog('after-dialog', e('after-title'), afterwards('try')),
      ...at || !(live || preview) ? [] : [dialog('invite-dialog', e('invite-title'), [`<ol>${[1, 2, 3].map(n => `<li><b>${e(`join-${n}`)}</b><br>${e(`join-${n}-more`)}</li>`).join('')}</ol>`, e('join-again'), `<a class="open" href="${choose(lang, 'join/')}">${e('invite-link')}</a>`, onPage('invite-own')])],
      dialog('privacy-dialog', e('privacy'), [`<ul>${[1, 2, 3, 4].map(n => `<li>${e(`privacy-${n}`)}</li>`).join('')}</ul>`, `<div class="links"><a href="/privacy/#${tagOf(lang)}">${e('policy')}</a>${legalIn}${away(service(lang, 'connections'), 'connections')}</div>`]),
    ].join('\n'),
  }
  const fill = (template: string): string => template.replace(/\{\{([\w-]+)\}\}\n?/g, (match, name: string) => {
    check(name in slots, `site uses an unknown slot ${name}`)
    return slots[name] ? slots[name] + (match.endsWith('\n') ? '\n' : '') : ''
  })
  if (!at) return fill(read('site/index.html'))
  slots['heading'] = e(at === 'join/' ? 'join-title' : 'agents-label')
  slots['about'] = at === 'join/' ? e('join-lead') : slots['agents-intro']!
  slots['content'] = fill(read(`site/${at.slice(0, -1)}.html`))
  return fill(read('site/page.html'))
}

/** Every page once; which languages a page has stands in the page. */
const sitemap = (): string => `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${[...LANGUAGES.flatMap(l => PAGES.map(at => `${folder(l)}${at}`)), 'privacy/', 'terms/'].map(path => `<url><loc>${SITE}/${path}</loc></url>`).join('\n')}\n</urlset>\n`

// Inputs to the page, not files a visitor needs.
const SOURCES = /^((index|page|agents|join)\.html|locales\/.*|agents\.json|icons\/.*|media\/[^/]+\.mjs)$/
function collect(dir: string, keep: (path: string) => boolean): [string, Buffer][] {
  const base = join(ROOT, dir)
  return readdirSync(base, { recursive: true, encoding: 'utf8' }).sort()
    .filter(path => lstatSync(join(base, path)).isFile() && keep(path.replaceAll(sep, '/')))
    .map(path => [path.replaceAll(sep, '/'), readFileSync(join(base, path))])
}

function build(target: Target): Map<string, Buffer> {
  const directory = JSON.parse(read('site/agents.json')) as Directory
  checkAgents(directory)
  let endpoint: string | null = EXAMPLE_ENDPOINT
  if (target === 'production') {
    const configured = process.env.A2A_PUBLIC_MCP_URL?.trim()
    endpoint = configured ? checkEndpoint(configured) : null
  }
  const files = new Map([...collect('site', path => !SOURCES.test(path)), ...collect('public', () => true)])
  check(files.get('sw.js')?.includes('registration.unregister'), 'public/sw.js must stay the cleanup worker of the retired game')
  check(!files.has('index.html'), 'public/index.html would replace the homepage')
  const locales = loadLocales()
  for (const l of locales) for (const at of PAGES) files.set(`${folder(l.lang)}${at}index.html`, Buffer.from(page({ target, endpoint, directory, locales }, l, at)))
  if (target === 'production') {
    files.set('sitemap.xml', Buffer.from(sitemap()))
    files.set('robots.txt', Buffer.from(`User-agent: *\nAllow: /\nSitemap: ${SITE}/sitemap.xml\n`))
    for (const [path, bytes] of files) {
      if (!/\.(html|css|js|json|svg|txt|xml)$/.test(path)) continue
      const found = bytes.toString().replaceAll(OWN_COMPUTER, '').match(PLACEHOLDER_TEXT)
      check(!found, `${path} contains placeholder text "${found?.[0]}"`)
    }
  }
  return files
}

function write(files: Map<string, Buffer>, out: string): void {
  if (existsSync(out)) {
    // Only ever delete an earlier build, never a directory passed by mistake.
    check(statSync(out).isDirectory() && (readdirSync(out).length === 0 || existsSync(join(out, '.site-build'))),
      `${out} is not empty and was not made by this script`)
    rmSync(out, { recursive: true })
  }
  for (const [path, bytes] of files) {
    mkdirSync(dirname(join(out, path)), { recursive: true })
    writeFileSync(join(out, path), bytes)
  }
  writeFileSync(join(out, '.site-build'), '')
}

const [target, directory] = process.argv.slice(2)
try {
  check((target === 'preview' || target === 'production') && directory, 'usage: node scripts/build-site.ts preview|production <output directory>')
  const files = build(target as Target), out = resolve(directory!)
  write(files, out)
  const size = [...files.values()].reduce((n, b) => n + b.length, 0)
  console.log(`${target} site: ${files.size} files, ${(size / 1e6).toFixed(1)} MB in ${relative(process.cwd(), out) || out}`)
} catch (error) {
  if (!(error instanceof BuildError)) throw error
  console.error(`Site build failed: ${error.message}`)
  process.exitCode = 1
}
