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
  command: string | null; question?: string; shell?: boolean; help: string
}
type Asset = { name: string; label: string; title: string; body: string; ask: string }
type Step = { name: string; label: string; who: string; quote: string; body: string }
type Target = 'preview' | 'production'

class BuildError extends Error {}
const check = (ok: unknown, message: string): void => { if (!ok) throw new BuildError(message) }
const esc = (s: string): string => s.replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`)
const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8')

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

function checkClients(clients: Client[]): void {
  check(clients.length > 0 && new Set(clients.map(c => c.id)).size === clients.length, 'site/clients.json has no clients or repeats an id')
  for (const c of clients) {
    check(STATUSES.includes(c.status), `site/clients.json: ${c.id} has status "${c.status}", expected ${STATUSES.join(', ')}`)
    if (c.status !== 'available') continue
    check(c.command, `site/clients.json: ${c.id} is available but has no command`)
    const file = resolve(ROOT, c.evidence ?? '')
    const found = c.evidence && existsSync(file) && realpathSync(file).startsWith(realpathSync(ROOT) + sep + 'reports' + sep)
      && statSync(file).isFile() && statSync(file).size > 0
    check(found, `site/clients.json: ${c.id} is marked available, but its evidence file under reports/ is missing or empty (${c.evidence ?? 'none given'})`)
  }
}

/* What one client's panel may honestly say. `text` with a button is the only thing a visitor can copy. */
type View = { text: string; copy?: string; badge?: string; notice: string; intro: string; open: boolean }
function view(c: Client, target: Target, endpoint: string | null): View {
  const command = c.command?.replace('{endpoint}', () => endpoint ?? '') ?? ''
  if (target === 'preview') return {
    text: c.question ?? command, copy: c.question ? '复制提问' : '复制示例', open: false,
    notice: c.question ? `${c.name} 接入待验证，仅提供能力检查提示词。` : '设计预览 · 示例地址未开通，请勿执行。',
    intro: '当前为设计预览，不会连接生产服务。',
  }
  if (c.status === 'available' && endpoint) return {
    text: command, copy: '复制命令', open: true,
    notice: '复制后在你自己的环境添加，再由本人完成授权。',
    intro: '本页只提供接入方式，不会替你连接。',
  }
  const waiting = c.status !== 'blocked' && !endpoint
  return {
    text: waiting ? `开放后，可在这里复制${called(c)}的接入方式。` : `尚未确认${called(c)}能否安全接入。`,
    badge: waiting ? '尚未开放' : '待验证', open: false,
    notice: waiting ? '目前没有可用的服务地址，请勿使用他人提供的地址。' : '验证通过后才会开放接入。',
    intro: waiting ? '接入尚未开放，本页没有可执行的命令。' : '接入待验证，目前不提供接入方式。',
  }
}

const copyIcon = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true"><rect x="8" y="8" width="12" height="13" rx="2"/><path d="M4 16H3V3H15V4"/></svg>'
const tab = (id: string, first: boolean, inner: string): string =>
  `<button id="tab-${id}" type="button" role="tab" aria-controls="panel-${id}" aria-selected="${first}" tabindex="${first ? 0 : -1}">${inner}</button>`
/** The last option is not a product name, so it needs a noun when it stands in a sentence. */
function called(c: Client): string { return c.id === 'other' ? '其他智能体' : ` ${c.name} ` }
const panel = (id: string, first: boolean, cls: string, inner: string, name = ''): string =>
  `<div id="panel-${id}" class="${cls}"${name && ` data-name="${esc(name)}"`} role="tabpanel" aria-labelledby="tab-${id}"${first ? '' : ' hidden'}>\n${inner}\n</div>`
const dialog = (id: string, title: string, lines: string[], extra = ''): string =>
  `<dialog id="${id}" aria-labelledby="${id}-title"><form method="dialog"><button aria-label="关闭">×</button></form><h3 id="${id}-title">${esc(title)}</h3>${lines.map(l => `<p>${l}</p>`).join('')}${extra}</dialog>`

function clientPanel(c: Client, v: View, first: boolean): string {
  const id = `command-${c.id}`
  const lead = v.badge ? `<span class="state">${v.badge}</span>` : `<span class="symbol" aria-hidden="true">${c.shell ? '$' : '·'}</span>`
  const body = v.copy
    ? `<code id="${id}">${esc(v.text)}</code><button type="button" class="action js" data-copy="${id}">${copyIcon}<span>${v.copy}</span></button>`
    : `<span>${esc(v.text)}</span>`
  return panel(`client-${c.id}`, first, 'client', `<div class="terminal">${lead}${body}</div>
<div class="assist"><span>${esc(v.notice)}</span><button type="button" class="js" data-dialog="help-${c.id}">接入说明</button></div>`, c.name)
}

function page(target: Target, endpoint: string | null, clients: Client[]): string {
  const { assets, story } = JSON.parse(read('site/content.json')) as { assets: Asset[]; story: Step[] }
  const views = clients.map(c => view(c, target, endpoint))
  const live = views.some(v => v.open)
  const preview = target === 'preview'
  const slots: Record<string, string> = {
    robots: preview ? '<meta name="robots" content="noindex">' : '',
    'client-tabs': clients.map((c, i) => tab(`client-${c.id}`, !i, read(`site/icons/${c.id}.svg`).trim() + esc(c.name))).join('\n'),
    'client-panels': clients.map((c, i) => clientPanel(c, views[i]!, !i)).join('\n'),
    'asset-tabs': assets.map((a, i) => tab(`asset-${i}`, !i, `${esc(a.name)}<span lang="en">${esc(a.label)}</span>`)).join('\n'),
    'asset-panels': assets.map((a, i) => panel(`asset-${i}`, !i, 'assetbody', `<div class="kind">${esc(a.name)}</div><h3>${esc(a.title)}</h3><p>${esc(a.body)}</p>
<div class="ask"><q id="ask-${i}">${esc(a.ask)}</q><button type="button" class="action js" data-copy="ask-${i}">复制提问</button></div>`)).join('\n'),
    'story-tabs': story.map((s, i) => tab(`story-${i}`, !i, `${esc(s.name)}<span lang="en">${esc(s.label)}</span>`)).join('\n'),
    'story-panels': story.map((s, i) => panel(`story-${i}`, !i, 'step', `<div class="kind">${esc(s.who)}</div><strong>“${esc(s.quote)}”</strong><p>${esc(s.body)}</p>`)).join('\n'),
    footer: preview ? '设计预览 · 本页不上传聊天或文件' : '本页不上传聊天或文件',
    dialogs: [
      ...clients.map((c, i) => dialog(`help-${c.id}`, `${called(c).trim()} 接入说明`, [
        views[i]!.intro, esc(c.help.replace('{when}', views[i]!.open ? '' : '正式开放后，')),
        '接通后请核对本人身份，选择一个组织。要切换组织，请新开隔离会话。',
      ])),
      dialog('invite-dialog', '收到组织邀请？', [
        `${live ? '接入后' : '正式接入后'}，在自己的智能体中输入下面这句话。`,
        '“<span id="invite-ask">查看我的组织邀请，只显示邀请人、组织名称和授权范围。由我确认后再加入。</span>”',
        `不要在对话里粘贴邀请令牌、密码或密钥。${preview ? '当前页面仅演示操作方式。' : '本页不会替你接受邀请。'}`,
      ], '<button type="button" class="plain" data-copy="invite-ask">复制邀请查询语句</button>'),
      dialog('privacy-dialog', '组织与隐私', [
        '本页只在浏览器里展示样例，不会发起登录、接受邀请或读取你的文件。',
        `${live ? '每次会话只访问一个组织。' : '正式服务的设计要求每次会话只访问一个组织。'}发布前由你核对内容和范围。退出只撤销该组织后续访问，已下载的副本无法保证收回。`,
      ]),
    ].join('\n'),
  }
  return read('site/index.html').replace(/\{\{([\w-]+)\}\}\n?/g, (match, name: string) => {
    check(name in slots, `site/index.html uses an unknown slot ${name}`)
    return slots[name] ? slots[name] + (match.endsWith('\n') ? '\n' : '') : ''
  })
}

// Inputs to the page, not files a visitor needs.
const SOURCES = /^(index\.html|content\.json|clients\.json|icons\/.*|media\/[^/]+\.mjs)$/
function collect(dir: string, keep: (path: string) => boolean): [string, Buffer][] {
  const base = join(ROOT, dir)
  return readdirSync(base, { recursive: true, encoding: 'utf8' }).sort()
    .filter(path => lstatSync(join(base, path)).isFile() && keep(path.replaceAll(sep, '/')))
    .map(path => [path.replaceAll(sep, '/'), readFileSync(join(base, path))])
}

function build(target: Target): Map<string, Buffer> {
  const { clients } = JSON.parse(read('site/clients.json')) as { clients: Client[] }
  let endpoint: string | null = EXAMPLE_ENDPOINT
  if (target === 'production') {
    const configured = process.env.A2A_PUBLIC_MCP_URL?.trim()
    endpoint = configured ? checkEndpoint(configured) : null
    checkClients(clients)
  }
  const files = new Map([...collect('site', path => !SOURCES.test(path)), ...collect('public', () => true)])
  check(files.get('sw.js')?.includes('registration.unregister'), 'public/sw.js must stay the cleanup worker of the retired game')
  check(!files.has('index.html'), 'public/index.html would replace the homepage')
  files.set('index.html', Buffer.from(page(target, endpoint, clients)))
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
