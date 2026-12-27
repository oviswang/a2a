/* Builds the site and serves it the way Vercel does: same headers, same redirects, no extra files. */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { extname, join, resolve } from 'node:path'

export const ROOT = resolve(import.meta.dirname, '../..')
type Redirect = { source: string; destination: string; permanent: boolean; has?: { type: 'header'; key: string; value: string }[]; missing?: { type: 'query'; key: string }[] }
type Rule = { source: string; headers: { key: string; value: string }[] }
export const vercel = JSON.parse(readFileSync(join(ROOT, 'vercel.json'), 'utf8')) as {
  installCommand: string; buildCommand: string; outputDirectory: string; headers: Rule[]
  redirects: Redirect[]
}

/* Playwright is provided by the machine, not by package.json. It has no types here, hence `any`.
   A missing one is a failure: a run that checked no page must not look green. */
export const NO_BROWSER = process.env['SKIP_BROWSER'] === '1' && 'SKIP_BROWSER=1: no page was checked'
export function loadPlaywright(load: () => any = () => createRequire(import.meta.url)('playwright')): any {
  try { return load() } catch { throw new Error('Playwright is not installed, so no page can be checked. Install it as CONTRIBUTING.md says, or set SKIP_BROWSER=1 to skip these tests') }
}

/** All translations; Chinese is the original. */
export const LANGS = readdirSync(join(ROOT, 'site/locales')).map(f => f.replace('.json', '')).filter(l => l !== 'zh-CN')

/* Whole sites are built here, so a process takes its own folders away when it ends, whatever the outcome. */
const made: string[] = []
process.once('exit', () => { for (const dir of made) rmSync(dir, { recursive: true, force: true }) })
export const tempDir = (): string => { const dir = mkdtempSync(join(tmpdir(), 'site-')); made.push(dir); return dir }

export function buildSite(target: string, out: string, env: Record<string, string> = {}, root = ROOT) {
  const { A2A_PUBLIC_MCP_URL: _, ...clean } = process.env
  const run = spawnSync(process.execPath, [join(root, 'scripts/build-site.ts'), target, out], { env: { ...clean, ...env }, encoding: 'utf8' })
  return { code: run.status, stdout: run.stdout, stderr: run.stderr }
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.mp4': 'video/mp4',
}

export type Override = { type: string; body: string }
/* `overrides` answers a path before the site does, to stand in for what used to be deployed. */
export async function serveSite(dir: string, overrides = new Map<string, Override>()) {
  const server = createServer((req, res) => {
    const url = new URL(req.url!, 'http://x'), path = url.pathname
    const old = overrides.get(path)
    if (old) return void res.writeHead(200, { 'content-type': old.type }).end(old.body)
    const redirect = vercel.redirects.find(r => new RegExp(`^${r.source}$`).test(path) && !r.missing?.some(m => url.searchParams.has(m.key))
      && (r.has ?? []).every(h => new RegExp(`^${h.value}$`).test(String(req.headers[h.key] ?? ''))))
    if (redirect) return void res.writeHead(redirect.permanent ? 308 : 307, { location: redirect.destination + url.search }).end()
    for (const rule of vercel.headers) {
      if (new RegExp(`^${rule.source}$`).test(path)) for (const h of rule.headers) res.setHeader(h.key, h.value)
    }
    let file = join(dir, decodeURIComponent(path))
    if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html')
    if (!existsSync(file)) return void res.writeHead(404, { 'content-type': 'text/plain' }).end('not found')
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file))
  })
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  return {
    url: `http://localhost:${(server.address() as AddressInfo).port}`,
    close: () => { server.closeAllConnections(); server.close() },
  }
}

/* Opens a page that fails the test on any console error, CSP violation, failed request or third-party call. */
export const visitor = (browser: () => any) => async (url: string, context: Record<string, unknown> = {}, path = '/') => {
  const ctx = await browser().newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN', ...context })
  const page = await ctx.newPage(), problems: string[] = []
  page.on('console', (m: any) => { if (['error', 'warning'].includes(m.type())) problems.push(m.text()) })
  page.on('pageerror', (e: Error) => problems.push(e.message))
  page.on('request', (r: any) => { if (!r.url().startsWith(url) && !r.url().startsWith('blob:')) problems.push(`external ${r.url()}`) })
  page.on('response', (r: any) => { if (r.status() >= 400) problems.push(`${r.status()} ${r.url()}`) })
  await page.goto(url + path)
  return { page, close: async () => { await ctx.close(); assert.deepEqual(problems, []) } }
}

/* Nothing may stick out sideways, including what an overflow:hidden ancestor would silently cut off. */
export const OVERFLOW = `(() => {
  const wide = document.documentElement.clientWidth, out = []
  if (document.documentElement.scrollWidth > wide) out.push('page')
  for (const e of document.querySelectorAll('h1,h2,h3,p,a,button,code,q,span,.terminal,.pair')) {
    const box = e.getBoundingClientRect()
    if (box.width && getComputedStyle(e).visibility === 'visible' && e.checkVisibility() && (box.left < -.5 || box.right > wide + .5)) out.push(e.outerHTML.slice(0, 80))
    if (e.matches('button,code,h1') && e.scrollWidth > e.clientWidth + 1 && e.clientWidth) out.push('clipped ' + e.outerHTML.slice(0, 80))
  }
  return out })()`
