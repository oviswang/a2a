import assert from 'node:assert/strict'
import { cpSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { NO_BROWSER, ROOT, buildSite, loadPlaywright, serveSite, tempDir, type Override } from './site.kit.ts'

const options = { skip: NO_BROWSER, timeout: 90_000 }

const HEADLINE = '带上你的智能体来上班。', ENGLISH = 'Bring your AI agent to work.', PROMISE = '一个人进步，整个组织都有机会进步。'
const LANGS = readdirSync(join(ROOT, 'site/locales')).map(f => f.replace('.json', '')).filter(l => l !== 'zh-CN')
const ENDPOINT = 'https://api.a2a.fun/mcp'
const WIDTHS = [320, 360, 390, 768, 1440]
let browser: any, preview: Awaited<ReturnType<typeof serveSite>>, production: typeof preview

before(async () => {
  if (NO_BROWSER) return
  const playwright = loadPlaywright()
  const [a, b] = [join(tempDir(), 'out'), join(tempDir(), 'out')]
  assert.equal(buildSite('preview', a).code, 0)
  assert.equal(buildSite('production', b, { A2A_PUBLIC_MCP_URL: ENDPOINT }).code, 0)
  preview = await serveSite(a); production = await serveSite(b)
  browser = await playwright.chromium.launch()
})
after(async () => { await browser?.close(); preview?.close(); production?.close() })

/* Opens a page that fails the test on any console error, CSP violation, failed request or third-party call. */
async function visit(url: string, context: Record<string, unknown> = {}, path = '/') {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN', ...context })
  const page = await ctx.newPage(), problems: string[] = []
  page.on('console', (m: any) => { if (['error', 'warning'].includes(m.type())) problems.push(m.text()) })
  page.on('pageerror', (e: Error) => problems.push(e.message))
  page.on('request', (r: any) => { if (!r.url().startsWith(url) && !r.url().startsWith('blob:')) problems.push(`external ${r.url()}`) })
  page.on('response', (r: any) => { if (r.status() >= 400) problems.push(`${r.status()} ${r.url()}`) })
  await page.goto(url + path)
  return { page, close: async () => { await ctx.close(); assert.deepEqual(problems, []) } }
}
const state = (page: any, value: string, timeout = 5000) => page.waitForSelector(`#piece[data-state="${value}"]`, { timeout })
const pixels = (page: any): Promise<string> => page.evaluate("document.getElementById('film').toDataURL()")
/* page.waitForFunction needs unsafe-eval, which the site's policy rightly refuses. */
async function until(page: any, expression: string) {
  for (let i = 0; i < 100; i++) { if (await page.evaluate(expression)) return; await page.waitForTimeout(50) }
  assert.fail(`never became true: ${expression}`)
}
const focused = (page: any): Promise<string> => page.evaluate('document.activeElement.id || document.activeElement.className')
async function tabTo(page: any, name: string) {
  for (let i = 0; i < 30; i++) { if (await focused(page) === name) return; await page.keyboard.press('Tab') }
  assert.fail(`${name} is not reachable with Tab`)
}

/* Nothing may stick out sideways, including what an overflow:hidden ancestor would silently cut off. */
const OVERFLOW = `(() => {
  const wide = document.documentElement.clientWidth, out = []
  if (document.documentElement.scrollWidth > wide) out.push('page')
  for (const e of document.querySelectorAll('h1,h2,h3,p,a,button,code,q,span,.terminal,.pair')) {
    const box = e.getBoundingClientRect()
    if (box.width && getComputedStyle(e).visibility === 'visible' && e.checkVisibility() && (box.left < -.5 || box.right > wide + .5)) out.push(e.outerHTML.slice(0, 80))
    if (e.matches('button,code,h1') && e.scrollWidth > e.clientWidth + 1 && e.clientWidth) out.push('clipped ' + e.outerHTML.slice(0, 80))
  }
  return out })()`
const HEADER = `(() => {
  const all = [...document.querySelectorAll('header > *')].map(e => [e.id || e.className, e.getBoundingClientRect()]).filter(([, b]) => b.width).sort((a, b) => a[1].left - b[1].left)
  return all.slice(1).filter(([, b], i) => b.left < all[i][1].right).map(([name]) => name).join() })()`

test('[W01] homepage keeps its lines and the brand sentence opens the four-step example from the keyboard at every width', options, async () => {
  for (const width of WIDTHS) {
    const { page, close } = await visit(preview.url, { viewport: { width, height: 800 } })
    assert.equal(await page.locator('h1').textContent(), HEADLINE)
    assert.equal(await page.locator('.hero p[lang=en]').textContent(), ENGLISH)
    assert.equal(await page.locator('.promise').textContent(), PROMISE)
    assert.equal(await page.locator('header .word').textContent(), 'A2A.FUN')
    for (const s of ['h1', '.hero p', '.promise', 'header .word', '#film']) assert.ok(await page.locator(s).isVisible(), s)
    assert.deepEqual(await page.evaluate(OVERFLOW), [], `overflow at ${width}`)

    await tabTo(page, 'promise')
    assert.notEqual(await page.evaluate("getComputedStyle(document.activeElement).outlineStyle"), 'none')
    await page.keyboard.press('Enter')
    await until(page, "location.hash === '#story'")
    await until(page, "Math.abs(document.getElementById('story').getBoundingClientRect().top) < 2")
    assert.equal(await focused(page), 'story')

    const steps = page.locator('#stages [role=tab]')
    assert.equal(await steps.count(), 4)
    for (const [i, quote] of ['留给工作室', '核对新片', '提前一毫秒', '原作者已经离开'].entries()) {
      if (i) await page.locator('#next').press('Enter')
      assert.equal(await steps.nth(i).getAttribute('aria-selected'), 'true')
      assert.match(await page.locator('.step:not([hidden]) strong').textContent(), new RegExp(quote))
      assert.deepEqual(await page.evaluate(OVERFLOW), [], `overflow at ${width}, step ${i + 1}`)
    }
    await close()
  }
})

test('the brand lines appear word for word', options, async () => {
  const { page, close } = await visit(production.url)
  const text = (await page.locator('body').innerText()).replace(/\s+/g, '')
  for (const line of ['组织智能基础设施', 'Organizational Intelligence Infrastructure', HEADLINE, ENGLISH, PROMISE, 'When one person learns, the whole organization can grow.',
    '面向通用智能体的组织学习与集体智慧基础设施。', '每个人都拥有自己的智能体。每个组织都应该拥有自己的集体智慧。',
    '人机协作是起点', '资产沉淀是积累', '组织自我进化是持续增长的机制', '真实业务结果是检验标准', '模型可以替换，Skill 可以淘汰，但组织的智慧必须持续积累。']) assert.ok(text.includes(line.replace(/\s+/g, '')), line)
  await close()
})

type Agent = { id: string; name: string; group: string; usual?: true; state: string }
const AGENTS = (JSON.parse(readFileSync(join(ROOT, 'site/agents.json'), 'utf8')) as { agents: Agent[] }).agents, LISTED = AGENTS.filter(a => ['tested', 'documented', 'bridge'].includes(a.state))
const row = (page: any, id: string) => page.locator(`#agent-${id}`)
/** Types into the search and gives the ids of what is shown. */
async function search(page: any, words: string): Promise<string[]> {
  await page.locator('#find').fill(words)
  await until(page, "!!document.getElementById('cannot')")
  return page.locator('#agents li[data-find]:visible').evaluateAll((all: any[]) => all.map(e => e.id.replace('agent-', '')))
}

test('the directory finds an agent by any of its names and hands over what to paste', options, async () => {
  const { page, close } = await visit(production.url, { viewport: { width: 390, height: 800 }, permissions: ['clipboard-read', 'clipboard-write'] })
  assert.equal(await page.locator('#agents li[data-find]').count(), LISTED.filter(a => a.usual).length)
  assert.deepEqual(await search(page, 'open claw'), ['openclaw'])
  await row(page, 'openclaw').locator('summary').click()
  await row(page, 'openclaw').locator('button').first().click()
  assert.equal(await page.evaluate('navigator.clipboard.readText()'), await row(page, 'openclaw').locator('code').first().textContent())
  assert.ok((await row(page, 'openclaw').locator('code').first().textContent()).includes(ENDPOINT))
  assert.deepEqual(await page.evaluate(OVERFLOW), [])
  // Case, width, accents, spaces, other scripts and other names make no difference.
  for (const [words, id] of [['ＣＯＤＥＸ', 'codex-cli'], ['vscode', 'github-copilot-vscode'], ['Géminis', 'gemini-cli'], ['千问', 'qwenwork'], ['通义灵码', 'lingma'], ['腾讯', 'codebuddy'], ['クロード', 'claude'], ['كلود', 'claude'],
    ['Клод', 'claude'], ['anthropic code', 'claude-code'], ['roo code', 'zoo-code']] as const) {
    assert.ok((await search(page, words)).includes(id), words)
  }
  // Agents that need a program of their own on the person's computer say so before it is run.
  await search(page, 'comate')
  await row(page, 'comate').locator('summary').click()
  assert.match(await row(page, 'comate').innerText(), /在你的电脑上运行一个小型开源程序[\s\S]*Node\.js/)
  // Those that cannot be connected are found, and say so without a setup.
  for (const [words, id] of [['Siri', 'siri'], ['扣子', 'coze'], ['豆包', 'doubao'], ['cursor', 'cursor'], ['腾讯元宝', 'yuanbao']] as const) {
    assert.ok((await search(page, words)).includes(id), words)
    assert.match(await row(page, id).innerText(), /目前还不能连接 A2A\.FUN。/)
    assert.equal(await row(page, id).locator('code, button').count(), 0)
  }
  assert.deepEqual(await search(page, 'no such agent'), [])
  assert.ok(await page.locator('#none').isVisible())
  await page.locator('#find').fill('')
  assert.equal(await page.locator('#agents .group:visible').count(), 3)
  assert.equal(await page.locator('#agents li[data-find]:visible').count(), LISTED.filter(a => a.usual).length)
  assert.equal(await page.locator('#cannot').isVisible(), false)
  assert.equal(await page.locator('footer a[href="https://github.com/oviswang/a2a"]').count(), 1)
  await close()
})

test('one button unfolds the rest of a group, and leads to the page of all agents when the list cannot be loaded', options, async () => {
  const group = LISTED.filter(a => a.group === 'coding')
  for (const lang of ['', 'ar/']) {
    const { page, close } = await visit(production.url, { viewport: { width: 320, height: 800 }, locale: lang ? 'ar' : 'zh-CN' }, `/${lang}`)
    const shown = page.locator('#coding li:visible'), more = page.locator('#coding .more')
    assert.match(await more.textContent(), new RegExp(String(group.length - group.filter(a => a.usual).length)))
    await more.click()
    await until(page, `document.querySelectorAll('#coding li:not([hidden])').length === ${group.length}`)
    assert.equal(await shown.count(), group.length); assert.equal(await more.isVisible(), false)
    assert.equal(await page.locator('#personal li:visible').count(), LISTED.filter(a => a.group === 'personal' && a.usual).length)
    assert.equal(await page.evaluate("document.activeElement.closest('li')?.dataset.rest"), '')
    assert.deepEqual(await page.evaluate(OVERFLOW), [])
    await close()
  }
  const ctx = await browser.newContext({ locale: 'zh-CN' }), page = await ctx.newPage()
  await page.route('**/agents/', (route: any) => (route.request().resourceType() === 'fetch' ? route.abort() : route.continue()))
  await page.goto(production.url)
  await page.locator('#personal .more').click()
  await page.waitForURL('**/agents/#personal')
  assert.equal(await page.locator('#agents li:visible').count(), LISTED.length)
  await ctx.close()
})

test('the page of all agents fits every setup on a phone, in both writing directions, and searches without loading more', options, async () => {
  for (const [width, lang] of [[320, ''], [390, 'en/'], [320, 'ur/'], [390, 'ar/']] as const) {
    const { page, close } = await visit(production.url, { viewport: { width, height: 800 }, locale: lang.slice(0, -1) || 'zh-CN' }, `/${lang}agents/`)
    await page.evaluate("for (const d of document.querySelectorAll('#agents details')) { d.name = ''; d.open = true }")
    assert.deepEqual(await page.evaluate(OVERFLOW), [], `${lang} at ${width}`)
    // Commands and menu names keep their own direction.
    assert.equal(await page.evaluate("[...document.querySelectorAll('#agents code')].every(c => getComputedStyle(c).direction === 'ltr')"), true)
    assert.deepEqual(await search(page, '智谱 zcode'), ['zcode'])
    await close()
  }
})

test('phones start with the agent that needs no command, computers with Claude Code', options, async () => {
  for (const [context, name] of [[{ viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true }, 'Claude'], [{ viewport: { width: 1024, height: 1366 }, isMobile: true, hasTouch: true }, 'Claude'], [{}, 'Claude Code']] as const) {
    const { page, close } = await visit(production.url, context)
    assert.equal(await page.locator('#choices [aria-selected=true]').textContent(), name)
    const panel = page.locator('.client:not([hidden])')
    if (name === 'Claude') assert.equal(new URL(await panel.locator('a.open').getAttribute('href')).searchParams.get('connectorUrl'), ENDPOINT)
    else assert.match(await panel.innerText(), /然后登录，在终端运行：\s*claude mcp login a2a/)
    await close()
  }
})

test('the privacy dialog makes four points in every language and leads to the policy and to the person’s connections', options, async () => {
  for (const lang of ['zh-CN', ...LANGS]) {
    const [path, policy] = lang === 'zh-CN' ? ['/', '/privacy/#zh'] : [`/${lang}/`, '/privacy/'], { page, close } = await visit(production.url, { viewport: { width: 320, height: 800 }, locale: lang }, path)
    await page.locator('footer [data-dialog=privacy-dialog]').click()
    const dialog = page.locator('#privacy-dialog')
    assert.equal(await dialog.locator('li').count(), 4)
    assert.deepEqual(await dialog.locator('a').evaluateAll((all: any[]) => all.map(a => a.getAttribute('href'))), [policy, 'https://api.a2a.fun/connections'])
    assert.doesNotMatch(await dialog.innerText(), /示例|sample|example/)
    assert.deepEqual(await page.evaluate(OVERFLOW), [])
    await close()
  }
})

test('an invitation needs no sentence to type, and its page can be passed on', options, async () => {
  const { page, close } = await visit(production.url, { viewport: { width: 390, height: 800 }, permissions: ['clipboard-read', 'clipboard-write'] })
  await page.locator('#invite').click()
  const dialog = page.locator('#invite-dialog')
  assert.equal(await dialog.locator('[data-copy], q').count(), 0)
  assert.match(await dialog.innerText(), /收到邀请的那个 Google 账号[\s\S]*接受邀请[\s\S]*没有看到邀请/)
  await dialog.locator('a').click()
  await page.waitForURL('**/join/')
  assert.equal(await page.locator('#join ol > li').count(), 3)
  await page.locator('.forward [data-copy]').click()
  assert.equal(await page.evaluate('navigator.clipboard.readText()'), 'https://a2a.fun/join/')
  await page.locator('#join ol [data-copy]').click()
  assert.equal(await page.evaluate('navigator.clipboard.readText()'), ENDPOINT)
  await close()
})

test('the join page fits a phone in every language, keeps to it, and asks for nothing', options, async () => {
  for (const lang of ['zh-CN', ...LANGS]) for (const width of [320, 390]) {
    const at = lang === 'zh-CN' ? '/join/' : `/${lang}/join/`, { page, close } = await visit(production.url, { viewport: { width, height: 800 }, locale: lang }, at)
    assert.deepEqual(await page.evaluate(OVERFLOW), [], `${lang} at ${width}`)
    assert.equal(await page.locator('html').getAttribute('dir'), ['ar', 'ur'].includes(lang) ? 'rtl' : 'ltr')
    assert.equal(await page.locator('link[rel=canonical]').getAttribute('href'), `https://a2a.fun${at}`)
    assert.equal(await page.locator('input, textarea, form:not([method=dialog])').count(), 0)
    assert.doesNotMatch(await page.locator('body').innerText(), /[\w.]+@[\w.]+\.\w+/)
    if (width === 390 && lang === 'ar') {
      await page.locator('#lang summary').click()
      await page.locator('#lang a[lang=en]').click()
      await page.waitForURL('**/en/join/')
    }
    await close()
  }
})

test('the privacy policy and the terms open from the footer, fit a phone, and ask nobody for personal details in public', options, async () => {
  for (const name of ['privacy', 'terms']) {
    const { page, close } = await visit(production.url, { viewport: { width: 320, height: 800 } })
    await page.locator(`footer a[href="/${name}/#zh"]`).click()
    await page.waitForLoadState()
    assert.equal(new URL(page.url()).pathname, `/${name}/`)
    assert.deepEqual(await page.evaluate(OVERFLOW), [])
    const text = await page.locator('body').innerText()
    assert.match(text, /GitHub/); assert.doesNotMatch(text, /[\w.]+@[\w.]+\.\w+/)
    await close()
  }
})

/** Runs the same check for all translations, six at a time. */
async function everyLanguage(check: (lang: string, said: any) => Promise<void>) {
  const queue = LANGS.slice()
  await Promise.all(Array.from({ length: 6 }, async () => { for (let lang; (lang = queue.shift());) await check(lang, JSON.parse(readFileSync(join(ROOT, `site/locales/${lang}.json`), 'utf8'))) }))
}

test('every language fits at every width', { ...options, timeout: 240_000 }, async () => {
  await everyLanguage(async (lang, said) => {
    for (const width of [...WIDTHS, 1024, 1280, 1340]) {
      const { page, close } = await visit(production.url, { viewport: { width, height: 800 }, locale: lang }, `/${lang}/`)
      assert.equal(await page.locator('h1').textContent(), said.text.headline + said.text['headline-stop'])
      assert.deepEqual(await page.evaluate(OVERFLOW), [], `${lang} at ${width}`)
      assert.equal(await page.evaluate(HEADER), '', `${lang} header at ${width}`)
      if (width <= 390 || width === 1280) {
        await page.locator('#lang summary').click()
        assert.deepEqual(await page.evaluate(OVERFLOW), [], `${lang} menu at ${width}`)
        await page.keyboard.press('Escape')
      }
      await close()
    }
  })
})

test('on a phone every language keeps its tabs, directory and dialogs on the screen, and its controls speak it', { ...options, timeout: 240_000 }, async () => {
  await everyLanguage(async (lang, said) => {
    const { page, close } = await visit(production.url, { viewport: { width: 390, height: 800 }, locale: lang }, `/${lang}/`)
    assert.equal(await page.locator('#replay').getAttribute('aria-label'), said.text['film-pause'])
    await page.emulateMedia({ reducedMotion: 'reduce' })                       // the film is not what is looked at here
    for (const tab of await page.locator('#list [role=tab], #stages [role=tab], #choices [role=tab]').all()) { await tab.click(); assert.deepEqual(await page.evaluate(OVERFLOW), [], `${lang} ${await tab.textContent()}`) }
    assert.equal(await page.locator('#next').textContent(), said.text.again)
    for (const group of await page.locator('#agents .group').all()) {
      await group.locator('li summary').first().click()
      assert.deepEqual(await page.evaluate(OVERFLOW), [], `${lang} directory`)
    }
    for (const id of ['help-codex-cli', 'help-claude', 'after-dialog', 'invite-dialog', 'privacy-dialog']) {
      await page.evaluate(`document.getElementById('${id}').showModal()`)
      assert.deepEqual(await page.evaluate(OVERFLOW), [], `${lang} ${id}`)
      await page.keyboard.press('Escape')
    }
    await close()
  })
})

test('the first visit follows the browser language and the menu overrules it', options, async () => {
  const ask = async (language: string | null, path = '/') => {
    const r = await fetch(production.url + path, { redirect: 'manual', headers: language === null ? { 'accept-language': '' } : { 'accept-language': language } })
    return r.status === 200 ? path : `${r.status} ${r.headers.get('location')}`
  }
  for (const [language, place] of [['zh-CN,zh;q=0.9,en;q=0.8', '/'], ['zh', '/'], ['ZH-TW', '/'], ['en-SG,en;q=0.9', '307 /en/'], ['id-ID,id;q=0.9', '307 /id/'], ['in', '307 /id/'], ['ms', '307 /ms/'],
    ['vi-VN', '307 /vi/'], ['th-TH,th;q=0.9', '307 /th/'], ['pt-BR,pt;q=0.9', '307 /pt/'], ['ar', '307 /ar/'], ['JA', '307 /ja/'], ['ko-KR', '307 /ko/'], ['fil-PH', '307 /en/'], ['itx', '307 /en/'], ['nl', '307 /en/'], ['*', '307 /en/'], ['', '/']] as const) assert.equal(await ask(language), place, language)
  assert.equal(await ask('en', '/?lang=zh-CN'), '/?lang=zh-CN')
  assert.equal(await ask('zh-CN', '/th/'), '/th/')

  const { page, close } = await visit(production.url, { locale: 'th-TH', viewport: { width: 390, height: 800 } })
  assert.equal(new URL(page.url()).pathname, '/th/')
  const menu = page.locator('#lang')
  await menu.locator('summary').press('Enter')
  assert.deepEqual(await menu.locator('a').allTextContents(), ['简体中文', 'English', 'Español', 'Français', 'Português', 'Deutsch', 'Italiano', 'Polski', 'Türkçe', 'Русский', 'العربية', 'اردو', 'हिन्दी', 'বাংলা', '日本語', '한국어', 'Bahasa Indonesia', 'Bahasa Melayu', 'Tiếng Việt', 'ไทย'])
  assert.deepEqual(await page.evaluate(OVERFLOW), [])
  await page.keyboard.press('Escape')
  assert.equal(await menu.locator('a').first().isVisible(), false)
  await menu.locator('summary').click()
  await menu.locator('a').first().click()
  await page.waitForLoadState()
  assert.equal(await page.locator('h1').textContent(), HEADLINE)
  await close()
})

test('[W02] preview labels all seven options as examples, and production refuses placeholders and undocumented claims', options, async () => {
  const { page, close } = await visit(preview.url)
  const tabs = page.locator('#choices [role=tab]'), panel = page.locator('.client:not([hidden])')
  assert.deepEqual(await tabs.allTextContents(), ['Claude', 'Claude Code', 'Codex', 'ChatGPT', 'Muse Code', 'OpenCode', '其他'])
  const commands = [
    'https://api.a2a.example/mcp', 'claude mcp add --transport http a2a --scope user https://api.a2a.example/mcp', 'codex mcp add a2a --url https://api.a2a.example/mcp', 'https://api.a2a.example/mcp',
    '{"schema_version":1,"mcpServers":{"a2a":{"type":"streamable-http","url":"https://api.a2a.example/mcp"}}}', 'opencode mcp add a2a --global --url https://api.a2a.example/mcp', 'https://api.a2a.example/mcp',
  ]
  for (const [i, expected] of commands.entries()) {
    await tabs.nth(i).click()
    assert.equal(await panel.count(), 1)
    assert.equal(await tabs.nth(i).getAttribute('aria-selected'), 'true')
    assert.equal(await panel.locator('code').textContent(), expected)
    assert.match(await panel.innerText(), /复制示例[\s\S]*示例地址未开通/)
    assert.doesNotMatch(await panel.innerText(), /已连接|已支持|已验证/)
  }
  await close()

  const out = join(tempDir(), 'out'), root = tempDir()
  const placeholder = buildSite('production', out, { A2A_PUBLIC_MCP_URL: 'https://api.a2a.example/mcp' })
  assert.notEqual(placeholder.code, 0)
  assert.match(placeholder.stderr, /placeholder/)
  assert.equal(existsSync(out), false, 'nothing is left that could be published')
  for (const path of ['site', 'public', 'scripts/build-site.ts', 'reports/real-runs']) cpSync(join(ROOT, path), join(root, path), { recursive: true })
  const file = join(root, 'site/agents.json'), original = readFileSync(file, 'utf8')
  for (const id of JSON.parse(original).front) {
    const data = JSON.parse(original)
    delete data.agents.find((a: any) => a.id === id).docs
    writeFileSync(file, JSON.stringify(data))
    const run = buildSite('production', out, { A2A_PUBLIC_MCP_URL: ENDPOINT }, root)
    assert.notEqual(run.code, 0)
    assert.match(run.stderr, new RegExp(`${id} must name its source`))
    assert.equal(existsSync(out), false)
  }
})

test('production offers every client its setup, never claims a connection, and fits at every width', options, async () => {
  for (const width of WIDTHS) {
    const { page, close } = await visit(production.url, { viewport: { width, height: 800 } })
    for (let i = 0; i < 7; i++) {
      await page.locator('#choices [role=tab]').nth(i).click()
      const panel = page.locator('.client:not([hidden])')
      assert.ok((await panel.locator('.terminal code').textContent()).includes(ENDPOINT))
      assert.equal(await panel.locator('.terminal [data-copy]').count(), 1)
      assert.doesNotMatch(await panel.innerText(), /已连接|尚未|未实测|待验证|示例/)
      assert.deepEqual(await page.evaluate(OVERFLOW), [])
    }
    await close()
  }
})

test('the paper film plays once, rests on the still mark, and never moves the layout', options, async () => {
  const { page, close } = await visit(preview.url)
  await state(page, 'playing')
  const start = Date.now()
  await page.waitForTimeout(2500)
  const flying = await pixels(page)
  await state(page, 'rest', 20_000)
  assert.ok(Date.now() - start > 7000, 'the whole film ran')
  const rest = await pixels(page)
  assert.notEqual(flying, rest)
  await page.waitForTimeout(500)
  assert.equal(await pixels(page), rest, 'it does not loop')
  // The poster and the canvas at rest must be the same picture.
  const difference = await page.evaluate(`(async () => {
    const film = document.getElementById('film'), still = document.getElementById('still')
    const read = source => { const c = document.createElement('canvas'); c.width = 400; c.height = 225; const x = c.getContext('2d'); x.fillStyle = '#1a1c19'; x.fillRect(0, 0, 400, 225); x.drawImage(source, 0, 0, 400, 225); return x.getImageData(0, 0, 400, 225).data }
    const a = read(film), b = read(still)
    return a.reduce((n, v, i) => n + Math.abs(v - b[i]), 0) / a.length })()`)
  assert.ok(difference < 2, `mean difference ${difference}`)
  const shift = await page.evaluate(`new Promise(done => { let n = 0
    new PerformanceObserver(l => { for (const e of l.getEntries()) n += e.value }).observe({ type: 'layout-shift', buffered: true })
    setTimeout(() => done(n), 200) })`)
  assert.equal(shift, 0)
  await close()
})

test('the film pauses, resumes and replays by mouse and keyboard, and stops while off screen or hidden', options, async () => {
  const { page, close } = await visit(preview.url)
  const moves = async () => { const a = await pixels(page); await page.waitForTimeout(400); return a !== await pixels(page) }
  await state(page, 'playing')
  await page.waitForTimeout(1800)
  assert.ok(await moves())
  const button = page.locator('#replay')
  assert.equal(await button.getAttribute('aria-label'), '暂停折纸动画')
  await button.click()
  await state(page, 'paused')
  assert.ok(!await moves())
  await button.press('Enter')
  await state(page, 'playing')
  assert.ok(await moves())

  await page.evaluate("document.getElementById('story').scrollIntoView({ behavior: 'instant' })")
  await page.waitForTimeout(300)
  assert.ok(!await moves(), 'off screen')
  await page.evaluate("scrollTo({ top: 0, behavior: 'instant' })")
  await page.waitForTimeout(300)
  assert.ok(await moves(), 'back on screen')
  await page.evaluate("Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange'))")
  await page.waitForTimeout(100)
  assert.ok(!await moves(), 'hidden tab')
  await page.evaluate("delete document.hidden; document.dispatchEvent(new Event('visibilitychange'))")
  await page.waitForTimeout(100)
  assert.ok(await moves(), 'visible tab')

  await state(page, 'rest', 20_000)
  await button.press('Space')
  await state(page, 'playing')
  await page.waitForTimeout(1500)
  assert.ok(await moves(), 'replay')
  await close()
})

test('reduced motion shows the still mark and nothing plays', options, async () => {
  const { page, close } = await visit(preview.url, { reducedMotion: 'reduce' })
  await state(page, 'rest')
  const before = await pixels(page)
  await page.waitForTimeout(1500)
  assert.equal(await pixels(page), before)
  assert.equal(await page.locator('#replay').isVisible(), false)
  // Turning the setting on in the middle of the film also stops it.
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.reload()
  await state(page, 'playing')
  await page.waitForTimeout(1500)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await state(page, 'rest')
  assert.equal(await pixels(page), before)
  await close()
})

test('without scripts the poster and all content are readable', options, async () => {
  for (const width of [320, 1440]) {
    const { page, close } = await visit(preview.url, { javaScriptEnabled: false, viewport: { width, height: 800 } })
    assert.ok(await page.locator('#still').isVisible())
    assert.equal(await page.locator('[role=tabpanel]:visible').count(), 7 + 10 + 4)
    assert.equal(await page.locator('button:visible').count(), 0)
    assert.ok(await page.locator('nav a').first().isVisible())
    assert.ok(await page.locator('html').evaluate((e: any) => e.scrollWidth <= e.clientWidth))
    await close()
  }
})

test('selectors work as tabs from the keyboard', options, async () => {
  const { page, close } = await visit(preview.url)
  for (const [list, count] of [['choices', 7], ['list', 10], ['stages', 4]] as const) {
    const tabs = page.locator(`#${list} [role=tab]`)
    assert.equal(await tabs.count(), count)
    const check = async (at: number) => {
      const seen = await tabs.evaluateAll((all: any[]) => all.map(t => [t.getAttribute('aria-selected'), t.tabIndex, (globalThis as any).document.getElementById(t.getAttribute('aria-controls')).hidden]))
      assert.deepEqual(seen, seen.map((_: unknown, i: number) => [String(i === at), i === at ? 0 : -1, i !== at]))
      assert.ok(await tabs.nth(at).evaluate((t: any) => t.matches(':focus-visible') && (globalThis as any).getComputedStyle(t).outlineStyle === 'solid'))
    }
    await tabs.first().focus()
    await page.keyboard.press('ArrowRight'); await check(1)
    await page.keyboard.press('End'); await check(count - 1)
    await page.keyboard.press('ArrowDown'); await check(0)
    await page.keyboard.press('ArrowUp'); await check(count - 1)
    await page.keyboard.press('Home'); await check(0)
  }
  // Switching never changes the height of the page.
  const height = () => page.evaluate('document.documentElement.scrollHeight'), before = await height()
  for (const list of ['choices', 'list', 'stages']) for (const tab of await page.locator(`#${list} [role=tab]`).all()) { await tab.click(); assert.equal(await height(), before) }
  await close()
})

test('copy buttons fill the clipboard, and a blocked clipboard leaves the text selected', options, async () => {
  const { page, close } = await visit(preview.url, { permissions: ['clipboard-read', 'clipboard-write'] })
  await page.locator('.client:not([hidden]) [data-copy]').press('Enter')
  await until(page, "document.getElementById('toast').textContent === '已复制到剪贴板'")
  assert.equal(await page.evaluate('navigator.clipboard.readText()'), 'claude mcp add --transport http a2a --scope user https://api.a2a.example/mcp')
  await page.locator('#list [role=tab]').nth(5).click()
  await page.locator('.assetbody:not([hidden]) [data-copy]').click()
  assert.equal(await page.evaluate('navigator.clipboard.readText()'), '之前哪些误报导致了返工？给我一个可以复现的样例。')
  await page.locator('.client:not([hidden]) [data-dialog]').click()
  await page.locator('#help-claude-code .try [data-copy]').click()
  await until(page, "navigator.clipboard.readText().then(t => t === '看看我的组织有没有适合这项工作的方法。')")
  assert.equal(await page.locator('dialog[open]').count(), 0)

  await page.evaluate("navigator.clipboard.writeText = () => Promise.reject(new Error('blocked'))")
  await page.locator('.client:not([hidden]) [data-copy]').click()
  await page.waitForSelector('#copy-dialog[open]')
  assert.equal(await page.evaluate('getSelection().toString().trim()'), 'claude mcp add --transport http a2a --scope user https://api.a2a.example/mcp')
  await close()
})

test('dialogs and the small-screen menu open and close from the keyboard and return focus', options, async () => {
  const { page, close } = await visit(preview.url, { viewport: { width: 390, height: 800 } })
  for (const [opener, id, text] of [
    ['#invite', 'invite-dialog', /不要在对话里粘贴邀请令牌/], ['.client:not([hidden]) [data-dialog]', 'help-claude', /不会连接生产服务[\s\S]*第一次连接会打开授权页面/],
    ['footer [data-dialog]', 'privacy-dialog', /不会自动发给 A2A\.FUN[\s\S]*确认后才会交给你选的组织[\s\S]*自动查找默认关闭[\s\S]*离开组织后/],
  ] as const) {
    await page.locator(opener).focus()
    await page.keyboard.press('Enter')
    const dialog = page.getByRole('dialog', { name: /./ })
    assert.equal(await dialog.getAttribute('id'), id)
    assert.match(await dialog.innerText(), text)
    assert.equal(await page.evaluate("document.activeElement.getAttribute('aria-label')"), '关闭')
    assert.deepEqual(await page.evaluate(OVERFLOW), [])
    await page.keyboard.press(id === 'invite-dialog' ? 'Enter' : 'Escape')
    assert.equal(await page.locator('dialog[open]').count(), 0)
    assert.ok(await page.locator(opener).evaluate((e: any) => e === (globalThis as any).document.activeElement))
  }
  const menu = page.locator('#menu')
  assert.equal(await page.locator('nav').isVisible(), false)
  await menu.press('Enter')
  assert.equal(await menu.getAttribute('aria-expanded'), 'true')
  assert.deepEqual(await page.evaluate(OVERFLOW), [])
  await page.keyboard.press('Escape')
  assert.equal(await menu.getAttribute('aria-expanded'), 'false')
  assert.equal(await focused(page), 'menu')
  await menu.press('Enter')
  await page.locator('nav a').nth(2).press('Enter')
  assert.equal(new URL(page.url()).hash, '#agents')
  assert.equal(await page.locator('nav').isVisible(), false)
  await close()
})

test('a browser that still has the retired game is cleaned up on its next visit', options, async () => {
  // The caching behaviour of the worker the game shipped, and a page that registers it.
  const oldWorker = `const C = 'a2a-static-a2a-v2'
    self.addEventListener('install', () => self.skipWaiting())
    self.addEventListener('activate', e => e.waitUntil(self.clients.claim()))
    self.addEventListener('fetch', e => {
      const url = new URL(e.request.url)
      if (e.request.mode === 'navigate') return e.respondWith(fetch(e.request, { cache: 'no-store' }).catch(() => caches.match('/')))
      if (/\\.(?:js|css|webp|svg)$/.test(url.pathname)) e.respondWith(caches.open(C).then(async c => { const hit = await c.match(e.request); if (hit) return hit; const r = await fetch(e.request); if (r.status === 200) c.put(e.request, r.clone()); return r }))
    })`
  const game = new Map<string, Override>([
    ['/', { type: 'text/html', body: '<!doctype html><title>game</title><script src="/app.js"></script>' }],
    ['/app.js', { type: 'text/javascript', body: 'window.oldGame = true' }],
    ['/sw.js', { type: 'text/javascript', body: oldWorker }],
  ])
  const out = join(tempDir(), 'out')
  assert.equal(buildSite('production', out).code, 0)
  const site = await serveSite(out, game)
  const ctx = await browser.newContext({ locale: 'zh-CN' }), page = await ctx.newPage()
  try {
    await page.goto(site.url)
    await page.evaluate(`(async () => {
      localStorage.setItem('globefly_save', '1'); localStorage.setItem('a2a_token', '1'); localStorage.setItem('other', '1'); sessionStorage.setItem('a2a_room', '1')
      await navigator.serviceWorker.register('/sw.js'); await navigator.serviceWorker.ready
      if (!navigator.serviceWorker.controller) await new Promise(r => navigator.serviceWorker.addEventListener('controllerchange', r, { once: true })) })()`)
    await page.reload()
    assert.equal(await page.evaluate("caches.match('/app.js').then(Boolean)"), true)

    game.clear() // The new site is deployed.
    await page.goto(site.url)
    const clean = "(async () => !(await navigator.serviceWorker.getRegistrations()).length && !(await caches.keys()).length && !navigator.serviceWorker.controller && !window.oldGame && !!document.querySelector('#piece[data-state]'))()"
    let done = false
    for (let i = 0; i < 60 && !done; i++) {
      done = await page.evaluate(clean).catch(() => false) // the worker reloads the tab once
      if (!done) await page.waitForTimeout(250)
    }
    const left = done ? '' : JSON.stringify(await page.evaluate("(async () => ({ registrations: (await navigator.serviceWorker.getRegistrations()).length, caches: await caches.keys(), controlled: !!navigator.serviceWorker.controller, oldGame: !!window.oldGame, piece: !!document.querySelector('#piece[data-state]') }))()"))
    assert.ok(done, `worker, caches and stale script are gone and the new page runs ${left}`)
    assert.equal(await page.locator('h1').textContent(), HEADLINE)
    assert.deepEqual(await page.evaluate('[Object.keys(localStorage), Object.keys(sessionStorage)]'), [['other'], []])
  } finally { await ctx.close(); site.close() }
})

test('the old guide address redirects and unknown paths are not answered with the homepage', options, async () => {
  const guide = await fetch(production.url + '/guide.html', { redirect: 'manual' })
  assert.deepEqual([guide.status, guide.headers.get('location')], [307, '/'])
  const worker = await fetch(production.url + '/sw.js')
  assert.equal(worker.headers.get('cache-control'), 'no-cache')
  assert.match(worker.headers.get('content-type')!, /javascript/)
  assert.equal((await fetch(production.url + '/nothing')).status, 404)
})

test('the standalone player keeps its controls, embed switches and same-origin interface', options, async () => {
  const full = await visit(production.url, {}, '/unfold/?paused=1')
  assert.ok(await full.page.locator('footer').isVisible())
  await full.page.keyboard.press('ArrowRight')
  assert.equal(await full.page.evaluate('unfoldPlayer.time'), .1)
  await full.page.keyboard.press('KeyR')
  await until(full.page, 'unfoldPlayer.time > .3')
  assert.equal(await full.page.locator('#save').getAttribute('href'), '/unfold/A2A.FUN_Unfold.mp4')
  await full.close()

  const { page, close } = await visit(production.url)
  await page.evaluate("const f = document.createElement('iframe'); f.id = 'embed'; f.src = '/unfold/?embed=1&alpha=1&once=1&t=5'; document.body.append(f)")
  await until(page, "document.getElementById('embed').contentWindow.unfoldPlayer?.time === 5")
  const inside = page.frameLocator('#embed')
  assert.equal(await inside.locator('body').getAttribute('class'), 'embed alpha')
  assert.equal(await inside.locator('footer').isVisible(), false)
  await page.evaluate("document.getElementById('embed').contentWindow.unfoldPlayer.seek(9.8, true)")
  await until(page, "document.getElementById('embed').contentWindow.unfoldPlayer.time === 10")
  await close()
})
