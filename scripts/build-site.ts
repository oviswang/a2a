/* Builds the public site from site/ and public/ with plain Node, no packages.
 *
 *   node scripts/build-site.ts preview|production <output directory>
 *
 * preview     shows example commands on a reserved address, labelled as examples.
 * production  reads A2A_PUBLIC_MCP_URL and refuses to build if anything in it is a placeholder, or if
 *             site/clients.json calls a client available without an evidence file under reports/.
 */
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'

const ROOT = resolve(import.meta.dirname, '..')
const EXAMPLE_ENDPOINT = 'https://api.a2a.example/mcp'
const STATUSES = ['available', 'pending', 'blocked']

type Client = {
  id: string; name: string; status: string; evidence: string | null
  command: string | null; shell?: boolean
}
type Asset = { name: string; label: string; title: string; body: string; ask: string }
type Step = { name: string; label: string; who: string; quote: string; body: string }
/** One line of the directory: what the maker's documentation says, and whether we have connected it ourselves. */
type Agent = { id: string; name: string; vendor: string; group: string; state: string; add: string | null; path: string; snippet: string; docs: string; evidence?: string }
type Said = { name?: string; called?: string; help: string; question?: string }
/** Everything a visitor reads, in one language. site/locales/zh-CN.json is the original; the others have the same shape. */
type Locale = { lang: string; name: string; text: Record<string, string>; clients: Record<string, Said>; assets: Asset[]; story: Step[] }
type Target = 'preview' | 'production'

class BuildError extends Error {}
const check = (ok: unknown, message: string): void => { if (!ok) throw new BuildError(message) }
const esc = (s: string): string => s.replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`)
const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8')

const SITE = 'https://a2a.fun'
/** Chinese is served at /, the others each in a folder of their own. The order is that of the menu. */
const LANGUAGES = ['zh-CN', 'en', 'es', 'fr', 'pt', 'de', 'it', 'pl', 'tr', 'ru', 'ar', 'ur', 'hi', 'bn', 'ja', 'ko', 'id', 'ms', 'vi', 'th']
const RIGHT_TO_LEFT = ['ar', 'ur']
const folder = (lang: string): string => (lang === LANGUAGES[0] ? '' : `${lang}/`)
/** The choice in the menu wins over the browser's language, which vercel.json reads only when the address has no `lang`. */
const choose = (lang: string): string => (folder(lang) ? `/${folder(lang)}` : `/?lang=${lang}`)

const PLACEHOLDER_HOST = /(^|\.)(example|invalid|test|localhost|local|internal|example\.(com|net|org))$/i
const PLACEHOLDER_TEXT = /[\w-]\.(example|invalid)(?![\w-])|\bexample\.(com|net|org)\b|\blocalhost\b|\b127\.0\.0\.1\b|\b0\.0\.0\.0\b|\[::1?\]|\{\{|\{(endpoint|when)\}/i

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

const GROUPS = ['coding', 'personal', 'platform'], STATES = ['tested', 'documented', 'partial', 'bridge', 'none'], WAYS = ['command', 'file', 'settings', null]
/** Whether `path` is a non-empty file under reports/: what we call tested or available must be on record. */
function onRecord(path: string | null | undefined): boolean {
  const file = resolve(ROOT, path ?? '')
  return !!path && existsSync(file) && realpathSync(file).startsWith(realpathSync(ROOT) + sep + 'reports' + sep) && statSync(file).isFile() && statSync(file).size > 0
}
function checkAgents(agents: Agent[]): void {
  check(new Set(agents.map(a => a.id)).size === agents.length, 'site/agents.json repeats an id')
  for (const a of agents) {
    const where = `site/agents.json: ${a.id}`
    check(GROUPS.includes(a.group) && STATES.includes(a.state) && WAYS.includes(a.add), `${where} has an unknown group, state or way to add it`)
    check(/^https:\/\/[^\s"<>]+$/.test(a.docs), `${where} must name its source`)
    check(a.state === 'none' || a.add, `${where} does not say how it is added`)
    check(a.state !== 'tested' || onRecord(a.evidence), `${where} is called tested, but its evidence file under reports/ is missing or empty (${a.evidence ?? 'none given'})`)
  }
}

function checkClients(clients: Client[]): void {
  check(clients.length > 0 && new Set(clients.map(c => c.id)).size === clients.length, 'site/clients.json has no clients or repeats an id')
  for (const c of clients) {
    check(STATUSES.includes(c.status), `site/clients.json: ${c.id} has status "${c.status}", expected ${STATUSES.join(', ')}`)
    if (c.status !== 'available') continue
    check(c.command, `site/clients.json: ${c.id} is available but has no command`)
    check(onRecord(c.evidence), `site/clients.json: ${c.id} is marked available, but its evidence file under reports/ is missing or empty (${c.evidence ?? 'none given'})`)
  }
}

/** One path per string, so two languages can be compared: `clients.muse.question`, `assets.3.title`. */
const strings = (v: unknown, path = ''): [string, string][] => typeof v === 'string' ? [[path, v]]
  : Object.entries(v as object).flatMap(([k, x]) => strings(x, path ? `${path}.${k}` : k))
const placeholders = (s: string): string => (s.match(/\{\w+\}/g) ?? []).sort().join()
/** Second-language lines and marks that a language may leave out. */
const OPTIONAL = /^text\.(.*-en|headline-stop)$|\.label$/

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
  return all.map(l => l.locale)
}

/* What one client's panel may honestly say. `text` with a button is the only thing a visitor can copy. */
type View = { text: string; copy?: string; badge?: string; notice: string; intro: string; open: boolean }
type Words = (key: string, client?: Client) => string
function wordsOf(locale: Locale): Words {
  return (key, client) => {
    const text = locale.text[key]
    check(text !== undefined, `site/locales has no text "${key}"`)
    if (!client) return text!
    // The last option is not a product name, so it needs a noun when it stands in a sentence.
    const noun = locale.clients[client.id]?.called, name = noun ?? client.name
    // Chinese sets product names apart with spaces.
    return text!.replace('{client}', () => (noun || !locale.lang.startsWith('zh') ? name : ` ${name} `)).trim()
  }
}
function view(c: Client, said: Said, t: Words, target: Target, endpoint: string | null): View {
  const command = c.command?.replace('{endpoint}', () => endpoint ?? '') ?? ''
  if (target === 'preview') return {
    text: said.question ?? command, copy: t(said.question ? 'copy-ask' : 'copy-example'), open: false,
    notice: said.question ? t('preview-question', c) : t('preview-notice'), intro: t('preview-intro'),
  }
  if (c.status === 'available' && endpoint) return { text: command, copy: t('copy-command'), open: true, notice: t('open-notice'), intro: t('open-intro') }
  const why = c.status !== 'blocked' && !endpoint ? 'closed' : 'unverified'
  return { text: t(`${why}-text`, c), badge: t(`badge-${why}`), open: false, notice: t(`${why}-notice`), intro: t(`${why}-intro`) }
}

const copyIcon = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true"><rect x="8" y="8" width="12" height="13" rx="2"/><path d="M4 16H3V3H15V4"/></svg>'
const tab = (id: string, first: boolean, inner: string): string =>
  `<button id="tab-${id}" type="button" role="tab" aria-controls="panel-${id}" aria-selected="${first}" tabindex="${first ? 0 : -1}">${inner}</button>`
const panel = (id: string, first: boolean, cls: string, inner: string, name = ''): string =>
  `<div id="panel-${id}" class="${cls}"${name && ` data-name="${esc(name)}"`} role="tabpanel" aria-labelledby="tab-${id}"${first ? '' : ' hidden'}>\n${inner}\n</div>`
const named = (a: { name: string; label: string }): string => esc(a.name) + (a.label && `<span lang="en">${esc(a.label)}</span>`)

/** Makers' own menu names and paths stay in English and left to right. */
function agentList(agents: Agent[], t: Words, chinese: boolean, target: Target, endpoint: string | null, live: boolean): string {
  const e = (key: string): string => esc(t(key))
  // A Chinese product's own name and labels stand in brackets and help only those who read them.
  const own = (text: string): string => esc(chinese ? text : text.replace(/\s*\([^)]*\p{Script=Han}[^)]*\)/gu, ''))
  const item = (a: Agent): string => {
    const open = a.snippet && endpoint && (target === 'preview' || (live && a.state === 'tested')), id = `config-${a.id}`
    const [before, after] = a.add ? e(`agent-${a.add}`).split('{path}') : ['', '']
    return `<li><details name="agent"><summary><b lang="en">${own(a.name)}</b><span class="mark ${a.state}">${e(`state-${a.state}`)}</span></summary><div>
<p>${e(`state-${a.state}-note`)}</p>${a.add ? `<p>${before}${after === undefined ? '' : `<bdi class="path" lang="en">${own(a.path)}</bdi>${after}`}</p>` : ''}
${open ? `<code id="${id}" dir="ltr">${esc(a.snippet.replaceAll('{endpoint}', () => endpoint!))}</code><button type="button" class="action js" data-copy="${id}">${e(target === 'preview' ? 'copy-example' : 'copy-command')}</button>` : a.snippet ? `<p>${e('agent-later')}</p>` : ''}
<a href="${esc(a.docs)}" rel="noopener noreferrer" target="_blank">${e('agent-docs')} · <span lang="en">${esc(a.vendor)}</span></a></div></details></li>`
  }
  return GROUPS.map((g, i) => {
    const own = agents.filter(a => a.group === g).sort((a, b) => STATES.indexOf(a.state) - STATES.indexOf(b.state))
    return `<details class="group"${i ? '' : ' open'}><summary><h3>${e(`group-${g}`)}</h3><span>${own.length}</span></summary><ul>\n${own.map(item).join('\n')}\n</ul></details>`
  }).join('\n')
}

function page(target: Target, endpoint: string | null, clients: Client[], agents: Agent[], locale: Locale, all: Locale[]): string {
  const t = wordsOf(locale), e = (key: string, c?: Client): string => esc(t(key, c))
  const { assets, story } = locale, preview = target === 'preview'
  const saidOf = (c: Client): Said => locale.clients[c.id] ?? check(false, `site/locales/${locale.lang}.json says nothing about ${c.id}`) as never
  const views = clients.map(c => view(c, saidOf(c), t, target, endpoint)), nameOf = (c: Client): string => saidOf(c).name ?? c.name
  const live = views.some(v => v.open)
  // Sentences follow each other without a space in Chinese and Japanese.
  const gap = /^(zh|ja)/.test(locale.lang) ? '' : ' '
  const dialog = (id: string, title: string, lines: string[], extra = ''): string =>
    `<dialog id="${id}" aria-labelledby="${id}-title"><form method="dialog"><button aria-label="${e('close')}">×</button></form><h3 id="${id}-title">${title}</h3>${lines.map(l => `<p>${l}</p>`).join('')}${extra}</dialog>`
  const clientPanel = (c: Client, v: View, first: boolean): string => {
    const id = `command-${c.id}`
    const lead = v.badge ? `<span class="state">${esc(v.badge)}</span>` : `<span class="symbol" aria-hidden="true">${c.shell ? '$' : '·'}</span>`
    const body = v.copy
      ? `<code id="${id}" dir="auto">${esc(v.text)}</code><button type="button" class="action js" data-copy="${id}">${copyIcon}<span>${esc(v.copy)}</span></button>`
      : `<span>${esc(v.text)}</span>`
    return panel(`client-${c.id}`, first, 'client', `<div class="terminal">${lead}${body}</div>
<div class="assist"><span>${esc(v.notice)}</span><button type="button" class="js" data-dialog="help-${c.id}">${e('how')}</button></div>${c.id === 'other' ? `<a class="all" href="#agents">${e('agents-all')}</a>` : ''}`, nameOf(c))
  }
  const link = (lang: string): string => `${SITE}/${folder(lang)}`
  const slots: Record<string, string> = {
    ...Object.fromEntries(Object.entries(locale.text).map(([k, text]) => [k, esc(text).replaceAll('\n', '<br>')])),
    // The four beliefs are one sentence. As headings of their own they need no mark at the end.
    ...Object.fromEntries([1, 2, 3, 4].map(i => [`idea-${i}`, esc(t(`idea-${i}`).replace(/[\p{P}\s]+$/u, ''))])),
    lang: locale.lang, dir: RIGHT_TO_LEFT.includes(locale.lang) ? 'rtl' : 'ltr', name: esc(locale.name), url: link(locale.lang), 'og-locale': new Intl.Locale(locale.lang).maximize().toString().replace(/^(\w+)-\w+-(\w+)$/, '$1_$2'),
    alternates: [...all.map(l => `<link rel="alternate" hreflang="${l.lang}" href="${link(l.lang)}">`), `<link rel="alternate" hreflang="x-default" href="${link('en')}">`].join('\n'),
    languages: all.map(l => `<li><a href="${choose(l.lang)}" lang="${l.lang}" hreflang="${l.lang}"${l === locale ? ' aria-current="page"' : ''}>${esc(l.name)}</a></li>`).join('\n'),
    robots: preview ? '<meta name="robots" content="noindex">' : '',
    'agents-intro': e('agents-lead').replace('{count}', String(agents.length)), agents: agentList(agents, t, locale.lang === 'zh-CN', target, endpoint, live),
    'client-tabs': clients.map((c, i) => tab(`client-${c.id}`, !i, read(`site/icons/${c.id}.svg`).trim() + esc(nameOf(c)))).join('\n'),
    'client-panels': clients.map((c, i) => clientPanel(c, views[i]!, !i)).join('\n'),
    'asset-tabs': assets.map((a, i) => tab(`asset-${i}`, !i, named(a))).join('\n'),
    'asset-panels': assets.map((a, i) => panel(`asset-${i}`, !i, 'assetbody', `<div class="kind">${esc(a.name)}</div><h3>${esc(a.title)}</h3><p>${esc(a.body)}</p>
<div class="ask"><q id="ask-${i}">${esc(a.ask)}</q><button type="button" class="action js" data-copy="ask-${i}">${e('copy-ask')}</button></div>`)).join('\n'),
    'story-tabs': story.map((s, i) => tab(`story-${i}`, !i, named(s))).join('\n'),
    'story-panels': story.map((s, i) => panel(`story-${i}`, !i, 'step', `<div class="kind">${esc(s.who)}</div><strong><q>${esc(s.quote)}</q></strong><p>${esc(s.body)}</p>`)).join('\n'),
    // Until connections are open an invitation cannot be answered from here, so the page does not offer it.
    'invite-button': live || preview ? `<button id="invite" class="js" type="button" data-dialog="invite-dialog">${e('invite')}</button>\n` : '',
    dialogs: [
      ...clients.map((c, i) => dialog(`help-${c.id}`, e('how-title', c), [
        esc(views[i]!.intro), `${views[i]!.open ? '' : e('help-later') + gap}${esc(saidOf(c).help)}`, e('help-after'),
      ])),
      ...live || preview ? [dialog('invite-dialog', e('invite-title'), [
        e(live ? 'invite-open' : 'invite-closed'), `<q id="invite-ask">${e('invite-ask')}</q>`,
        `${e('invite-secrets')}${gap}${e(preview ? 'invite-page-preview' : 'invite-page')}`,
      ], `<button type="button" class="plain" data-copy="invite-ask">${e('invite-copy')}</button>`)] : [],
      dialog('privacy-dialog', e('privacy'), [e('privacy-page'), `${e(live ? 'privacy-open' : 'privacy-closed')}${gap}${e('privacy-leave')}`]),
    ].join('\n'),
  }
  return read('site/index.html').replace(/\{\{([\w-]+)\}\}\n?/g, (match, name: string) => {
    check(name in slots, `site/index.html uses an unknown slot ${name}`)
    return slots[name] ? slots[name] + (match.endsWith('\n') ? '\n' : '') : ''
  })
}

// Inputs to the page, not files a visitor needs.
const SOURCES = /^(index\.html|locales\/.*|clients\.json|agents\.json|icons\/.*|media\/[^/]+\.mjs)$/
function collect(dir: string, keep: (path: string) => boolean): [string, Buffer][] {
  const base = join(ROOT, dir)
  return readdirSync(base, { recursive: true, encoding: 'utf8' }).sort()
    .filter(path => lstatSync(join(base, path)).isFile() && keep(path.replaceAll(sep, '/')))
    .map(path => [path.replaceAll(sep, '/'), readFileSync(join(base, path))])
}

function build(target: Target): Map<string, Buffer> {
  const { clients } = JSON.parse(read('site/clients.json')) as { clients: Client[] }, { agents } = JSON.parse(read('site/agents.json')) as { agents: Agent[] }
  checkAgents(agents)
  let endpoint: string | null = EXAMPLE_ENDPOINT
  if (target === 'production') {
    const configured = process.env.A2A_PUBLIC_MCP_URL?.trim()
    endpoint = configured ? checkEndpoint(configured) : null
    checkClients(clients)
  }
  const files = new Map([...collect('site', path => !SOURCES.test(path)), ...collect('public', () => true)])
  check(files.get('sw.js')?.includes('registration.unregister'), 'public/sw.js must stay the cleanup worker of the retired game')
  check(!files.has('index.html'), 'public/index.html would replace the homepage')
  const locales = loadLocales()
  for (const l of locales) files.set(`${folder(l.lang)}index.html`, Buffer.from(page(target, endpoint, clients, agents, l, locales)))
  if (target === 'production') for (const [path, bytes] of files) {
    if (!/\.(html|css|js|json|svg|txt|xml)$/.test(path)) continue
    const found = bytes.toString().match(PLACEHOLDER_TEXT)
    check(!found, `${path} contains placeholder text "${found?.[0]}"`)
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
