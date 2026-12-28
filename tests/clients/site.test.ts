import assert from 'node:assert/strict'
import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { LANGS, NO_BROWSER, OVERFLOW, ROOT, buildSite, loadPlaywright, serveSite, tempDir, visitor, type Override } from './site.kit.ts'

const options = { skip: NO_BROWSER, timeout: 90_000 }

const HEADLINE = '带上你的智能体来上班。', ENGLISH = 'Bring your AI agent to work.', PROMISE = '一个人进步，整个组织都有机会进步。', GIST = '把同事验证过的好方法留在组织里，大家的智能体都能用。'
const ENDPOINT = 'https://api.a2a.fun/mcp'
const WIDTHS = [320, 360, 390, 768, 1440]
let browser: any, preview: Awaited<ReturnType<typeof serveSite>>, production: typeof preview
const visit = visitor(() => browser)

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

test('[W01] homepage keeps its lines and the brand sentence opens the four-step example from the keyboard at every width', options, async () => {
  for (const width of WIDTHS) {
    const { page, close } = await visit(preview.url, { viewport: { width, height: 800 } })
    assert.equal(await page.locator('h1').textContent(), HEADLINE)
    assert.equal(await page.locator('.hero p[lang=en]').textContent(), ENGLISH)
    assert.equal(await page.locator('.promise').textContent(), PROMISE)
    assert.equal(await page.locator('.gist').textContent(), GIST)
    assert.equal(await page.locator('header .word').textContent(), 'A2A.FUN')
    for (const s of ['h1', '.hero p[lang=en]', '.gist', '.promise', 'header .word', '#film']) assert.ok(await page.locator(s).isVisible(), s)
    assert.deepEqual(await page.evaluate(OVERFLOW), [], `overflow at ${width}`)

    await tabTo(page, 'promise')
    assert.notEqual(await page.evaluate("getComputedStyle(document.activeElement).outlineStyle"), 'none')
    await page.keyboard.press('Enter')
    await until(page, "location.hash === '#story'")
    await until(page, "Math.abs(document.getElementById('story').getBoundingClientRect().top) < 2")
    assert.equal(await focused(page), 'story')

    const steps = page.locator('#stages [role=tab]')
    assert.equal(await steps.count(), 4)
    for (const [i, quote] of ['留给大家', '换了一款产品来试', '新品要上日本站', '带电池'].entries()) {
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
  for (const [words, id] of [['ＣＯＤＥＸ', 'codex-cli'], ['vscode', 'github-copilot-vscode'], ['Géminis', 'gemini-cli'], ['千问', 'qwenwork'], ['通义灵码', 'lingma'], ['腾讯', 'codebuddy'], ['豆包', 'doubao'], ['cascade', 'windsurf'], ['クロード', 'claude'], ['كلود', 'claude'],
    ['Клод', 'claude'], ['anthropic code', 'claude-code'], ['roo code', 'zoo-code'], ['cursor', 'cursor'], ['Bard', 'gemini-app'], ['grok bot', 'grok-bot']] as const) {
    assert.ok((await search(page, words)).includes(id), words)
  }
  // One name, two products: each stands under its own heading.
  assert.deepEqual(await search(page, 'muse'), ['meta-muse', 'muse'])
  assert.deepEqual(await page.locator('#agents .group:visible').evaluateAll((all: any[]) => all.map(g => [g.id, g.querySelector('li:not([hidden]) b').textContent])), [['personal', 'Muse'], ['coding', 'Muse Code']])
  // Agents that need a program of their own on the person's computer say so before it is run.
  await search(page, 'comate')
  await row(page, 'comate').locator('summary').click()
  assert.match(await row(page, 'comate').innerText(), /在你的电脑上运行一个小型开源程序[\s\S]*Node\.js/)
  await search(page, 'bard')
  await row(page, 'gemini-app').locator('summary').click()
  assert.match(await row(page, 'gemini-app').innerText(), /Next[\s\S]*仅限美国[\s\S]*仅限 18 岁及以上/)
  // Those that cannot be connected are found, and say so without a setup.
  for (const [words, id] of [['Siri', 'siri'], ['扣子', 'coze'], ['腾讯元宝', 'yuanbao']] as const) {
    assert.ok((await search(page, words)).includes(id), words)
    assert.match(await row(page, id).innerText(), /目前还不能连接 A2A\.FUN。/)
    assert.equal(await row(page, id).locator('code, button').count(), 0)
  }
  assert.deepEqual(await search(page, 'no such agent'), [])
  assert.ok(await page.locator('#none').isVisible())
  await page.locator('#find').fill('')
  assert.equal(await page.locator('#agents .group:visible').count(), 5)
  assert.equal(await page.locator('#agents li[data-find]:visible').count(), LISTED.filter(a => a.usual).length)
  assert.equal(await page.locator('#cannot').isVisible(), false)
  assert.equal(await page.locator('footer a[href="https://github.com/oviswang/a2a"]').count(), 1)
  await close()
})

test('agents that cannot be connected are shown only to whoever searches for one, with the reason and what to use instead, on both pages', options, async () => {
  const usual = LISTED.filter(a => a.usual).length
  for (const [width, path] of [[360, '/'], [1280, '/en/'], [360, '/ar/agents/'], [1280, '/agents/']] as const) {
    const { page, close } = await visit(production.url, { viewport: { width, height: 800 }, locale: /^\/(\w\w)\//.exec(path)?.[1] ?? 'zh-CN' }, path), whole = path.endsWith('agents/')
    assert.equal(await page.locator('#agents li:visible').count(), whole ? LISTED.length : usual); assert.equal(await page.locator('#cannot').isVisible(), false)
    assert.deepEqual(await search(page, 'codex'), ['codex-cli']); assert.equal(await page.locator('#cannot li:visible').count(), 0)
    assert.deepEqual(await search(page, 'siri'), ['siri']); assert.ok(await row(page, 'siri').locator('a').count() > 0); assert.match(await page.locator('#shown').textContent(), /1/)
    assert.deepEqual(await page.evaluate(OVERFLOW), [], path)
    await page.locator('#find').fill(''); assert.equal(await page.locator('#cannot').isVisible(), false); assert.equal(await page.locator('#shown').textContent(), '')
    assert.equal(await page.locator('#agents li:visible').count(), whole ? LISTED.length : usual)
    await close()
  }
  const { page, close } = await visit(production.url, { javaScriptEnabled: false }, '/agents/')
  assert.equal(await page.locator('#agents li:visible').count(), LISTED.length); assert.equal(await page.locator('#cannot').isVisible(), false)
  await close()
})

test('what works instead is a link: it ends the search and opens that agent, on both pages', options, async () => {
  for (const [path, words, from, to] of [['/', '元宝', 'yuanbao', 'workbuddy'], ['/', 't3 chat', 't3-chat', 't3-code'], ['/ar/agents/', 'tencent yuanqi', 'tencent-yuanqi', 'tencent-adp']] as const) {
    const { page, close } = await visit(production.url, { viewport: { width: 360, height: 800 }, locale: path === '/' ? 'zh-CN' : 'ar' }, path)
    assert.ok((await search(page, words)).includes(from)); const link = row(page, from).locator('a'); await link.focus(); await page.keyboard.press('Enter')
    assert.equal(await page.locator('#find').inputValue(), ''); assert.equal(await page.locator('#cannot').isVisible(), false)
    assert.equal(await row(page, to).locator('details').getAttribute('open'), ''); assert.equal(await page.evaluate("document.activeElement.closest('li').id"), `agent-${to}`)
    await until(page, `(y => y >= 0 && y < innerHeight / 4)(document.getElementById('agent-${to}').getBoundingClientRect().top)`); assert.deepEqual(await page.evaluate(OVERFLOW), [])
    await close()
  }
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

test('the privacy dialog makes four points and leads to the policy and to the person’s connections', options, async () => {
  for (const [path, policy] of [['/', '/privacy/#zh'], ['/en/', '/privacy/#en']] as const) {
    const { page, close } = await visit(production.url, { viewport: { width: 320, height: 800 }, locale: path === '/' ? 'zh-CN' : 'en' }, path)
    await page.locator('footer [data-dialog=privacy-dialog]').click()
    const dialog = page.locator('#privacy-dialog')
    assert.equal(await dialog.locator('li').count(), 4)
    assert.deepEqual(await dialog.locator('a').evaluateAll((all: any[]) => all.map(a => a.getAttribute('href'))), [policy, `https://api.a2a.fun/language/${path === '/' ? 'zh' : 'en'}?next=/connections`])
    assert.doesNotMatch(await dialog.innerText(), /示例|sample|example/)
    assert.deepEqual(await page.evaluate(OVERFLOW), [])
    await close()
  }
})

test('the dialog and the join page tell of an invitation alike: open the link, join, then pick the agent', options, async () => {
  const { page, close } = await visit(production.url, { viewport: { width: 390, height: 800 }, permissions: ['clipboard-read', 'clipboard-write'] }), steps = ['打开收到的链接', '加入组织', '选择你平时用的智能体']
  await page.locator('#invite').click()
  const dialog = page.locator('#invite-dialog')
  assert.equal(await dialog.locator('[data-copy], q').count(), 0)
  assert.deepEqual(await dialog.locator('ol b').allTextContents(), steps)
  assert.match(await dialog.innerText(), /点“加入”[\s\S]*点“连接，并自动查找方法（推荐）”[\s\S]*已经连接过 A2A\.FUN？不用再添加/)
  // One way on, and one for whoever wants to invite.
  assert.deepEqual(await dialog.locator('a').evaluateAll((all: any[]) => all.map(a => a.getAttribute('href'))), ['/join/?lang=zh-CN', 'https://api.a2a.fun/language/zh?next=/do'])
  await dialog.locator('a.open').click()
  await page.waitForURL('**/join/?lang=zh-CN')
  assert.deepEqual(await page.locator('#join ol > li > h2').allTextContents(), steps)
  assert.match(await page.locator('#join').innerText(), /已经连接过 A2A\.FUN？不用再添加[\s\S]*点“换一个账号”[\s\S]*链接找不到了？登录“等你处理的事”页面/)
  // The invitation has a link of its own, so this page no longer offers its address to pass on.
  assert.equal(await page.locator('#join [data-copy="self"]').count(), 0)
  await page.locator('#ways button', { hasText: '其他智能体' }).click()
  await page.locator('#join .way:visible [data-copy]').click()
  assert.equal(await page.evaluate('navigator.clipboard.readText()'), ENDPOINT)
  await close()
})

test('whoever comes from the page behind an invitation lands on the step that is left, with the steps of the agent they chose', options, async () => {
  for (const at of ['/join/', '/ar/join/']) {
    const { page, close } = await visit(production.url, { viewport: { width: 390, height: 800 } }, `${at}#way-codex-cli`)
    assert.deepEqual(await page.locator('#ways [aria-expanded=true]').allTextContents(), ['Codex'])
    const top = async (what: string) => (await page.locator(what).boundingBox()).y
    assert.ok(await top('#which') >= 0 && await top('#which') < 200, at); assert.ok(await top('#way-codex-cli') < 800, at)
    await close()
  }
})

test('the join page asks which agent somebody uses, and then shows only the one way for it', options, async () => {
  const { page, close } = await visit(production.url, { viewport: { width: 390, height: 800 } }, '/join/'), way = page.locator('#join .way:visible'), spare = way.locator('details')
  const buttons = page.locator('#ways button'), chosen = page.locator('#ways [aria-expanded=true]')
  assert.equal(await page.getByRole('group', { name: '选择你平时用的智能体' }).count(), 1)
  assert.deepEqual(await buttons.allTextContents(), ['Claude', 'Claude Code', 'Codex', 'ChatGPT', 'Muse Code', 'OpenCode', '其他智能体'])
  // Nothing is guessed: until the person answers there is a question and no steps for it.
  assert.deepEqual([await way.count(), await chosen.count(), await page.locator('#join ol code:visible').count()], [0, 0, 0])
  const expected = [
    [/^Claude\s+去添加 A2A\.FUN，地址已填好\s+然后登录，点击：\s*Connect\s+如果没有反应$/, /claude\.ai\/customize\/connectors[\s\S]*https:\/\/api\.a2a\.fun\/mcp/],
    [/^Claude Code\s+在手机或网页上用 Claude Code？请选 Claude，用连接器添加。\s+添加方法：在终端运行命令。\s+claude mcp add [\s\S]*然后登录，在终端运行：\s*claude mcp login a2a/, /也可以在它里面输入：\s*\/mcp/],
    [/^Codex\s[\s\S]*codex mcp add a2a --url [\s\S]*登录页面会自动打开。/, /也可以在终端运行：\s*codex mcp login a2a/], [/^ChatGPT\s+在电脑应用里：Settings > MCP servers[^\n]*Restart\s+在浏览器里[^\n]*Business、Enterprise 和 Edu[^\n]*Create as a plugin > Install\s[\s\S]*登录页面会自动打开。[\s\S]*手机应用里还不能用。[\s\S]*只能在电脑上添加/, /也可以点击：\s*Authenticate/],
    [/^Muse Code\s+添加方法：写入配置文件 ~\/\.config\/muse\/settings\.json[\s\S]*"schema_version": 1,[\s\S]*然后登录，在终端运行：\s*muse mcp login a2a[\s\S]*重新打开/, /官方资料/], [/^OpenCode\s[\s\S]*OpenCode 2\s+opencode mcp add a2a --global/, /OpenCode 1\s+opencode mcp add a2a --url/],
    [/^其他智能体\s+打开智能体的设置，找到“连接器”或“MCP”，添加这个地址：\s+https:\/\/api\.a2a\.fun\/mcp[\s\S]*查看其他智能体的添加方法/, /Streamable HTTP/],
  ] as const
  for (const [i, [shown, more]] of expected.entries()) {
    await buttons.nth(i).focus(); await page.keyboard.press('Enter')
    assert.deepEqual([await way.count(), await chosen.allTextContents()], [1, [await buttons.nth(i).textContent()]])
    const before = await way.innerText(); assert.match(before, shown); assert.doesNotMatch(before, /也可以|官方资料|示例|尚未/)
    // One thing to paste or open, and one way to sign in.
    assert.equal(await way.locator('code:not(.line):visible, a.open[target=_blank]:visible').count(), 1); assert.ok(await way.locator('code.line:visible').count() <= 1)
    await spare.locator('summary').click(); assert.match(await spare.innerText(), more); assert.deepEqual(await page.evaluate(OVERFLOW), [], String(i))
  }
  assert.equal(await way.locator('a.open').getAttribute('href'), '/agents/')
  await close()
})

test('without scripts the join page shows the steps of every agent under its name', options, async () => {
  for (const width of [320, 1440]) {
    const { page, close } = await visit(production.url, { javaScriptEnabled: false, viewport: { width, height: 800 } }, '/join/')
    assert.deepEqual(await page.locator('#join .way:visible h3').allTextContents(), ['Claude', 'Claude Code', 'Codex', 'ChatGPT', 'Muse Code', 'OpenCode', '其他智能体'])
    assert.equal(await page.locator('button:visible').count(), 0)
    assert.deepEqual(await page.evaluate(OVERFLOW), [])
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

test('from the privacy policy and the terms the mark leads back to the language somebody came in', options, async () => {
  for (const name of ['privacy', 'terms']) {
    for (const [from, back] of [['/ar/', '/ar/'], ['/en/join/', '/en/'], ['/?lang=zh-CN', '/?lang=zh-CN']] as const) {
      const { page, close } = await visit(production.url, { locale: 'th-TH' }, from)
      await page.locator(`footer a[href^="/${name}/"]`).click(); await page.waitForURL(`**/${name}/#*`)
      await page.locator('a.word').click(); await page.waitForURL(production.url + back)
      await close()
    }
    // Without a language, or with one that is none of ours, the browser decides as before.
    for (const hash of ['', '#xx', '#constructor']) { const { page, close } = await visit(production.url, { locale: 'th-TH' }, `/${name}/${hash}`); assert.equal(await page.locator('a.word').getAttribute('href'), '/'); await close() }
  }
  const known = /LANGUAGES = \[([^\]]+)\]/.exec(readFileSync(join(ROOT, 'site/legal.js'), 'utf8'))![1]!.match(/\w+/g)!; assert.deepEqual(known.sort(), [...LANGS].sort())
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
  // The join page without a language goes the same way, with the same exception. Links from Chinese pages carry it.
  for (const path of ['/join', '/join/']) for (const [language, place] of [['th-TH,th;q=0.9', '307 /th/join/'], ['sv-SE', '307 /en/join/'], ['zh-CN,zh;q=0.9', path], ['', path]] as const) assert.equal(await ask(language, path), place, `${path} ${language}`)
  assert.equal(await ask('en', '/join/?lang=zh-CN'), '/join/?lang=zh-CN'); assert.equal(await ask('en', '/th/join/'), '/th/join/')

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
  for (const path of ['site', 'public', 'scripts/build-site.ts', 'reports/real-runs', 'apps/service/texts', 'apps/service/texts.ts']) cpSync(join(ROOT, path), join(root, path), { recursive: true })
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

test('on a phone the first screen ends right below the steps, whichever agent is chosen', options, async () => {
  const { page, close } = await visit(production.url, { viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' })
  for (const tab of await page.locator('#choices [role=tab]').all()) {
    await tab.click()
    const gap = await page.evaluate("document.querySelector('#connect').getBoundingClientRect().bottom - document.querySelector('.client:not([hidden])').getBoundingClientRect().bottom")
    assert.ok(gap >= 0 && gap <= 2, `${await tab.textContent()}: ${gap}`)
  }
  await close()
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

test('on a phone the ten kinds of assets stand in two columns with whole names, and the story leaves no empty room', options, async () => {
  for (const path of ['/', '/en/']) for (const width of [360, 390]) {
    const { page, close } = await visit(production.url, { viewport: { width, height: 800 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce', locale: path === '/' ? 'zh-CN' : 'en' }, path)
    const kinds = page.locator('#list [role=tab]'), height = () => page.evaluate('document.documentElement.scrollHeight'), before = await height(), papers = new Set<string>()
    assert.equal(await kinds.count(), 10)
    assert.equal(new Set(await kinds.evaluateAll((all: any[]) => all.map(e => Math.round(e.getBoundingClientRect().left)))).size, 2, path)
    for (const kind of await kinds.all()) {
      assert.ok((await kind.boundingBox()).height >= 44); await kind.tap(); assert.equal(await height(), before); assert.deepEqual(await page.evaluate(OVERFLOW), [])
      assert.equal(await page.locator('.assetbody:not([hidden]) .kind').textContent(), await kind.textContent()); papers.add(await page.locator('#paper').innerHTML())
    }
    assert.equal(papers.size, 10, 'a figure of its own for each kind')
    // No Chinese title breaks inside a word: a second line begins after 的 or a comma.
    if (path === '/') assert.deepEqual(await page.locator('.assetbody h3').evaluateAll((all: any[]) => all.flatMap(h => {
      const range = h.ownerDocument.createRange(), said: { c: string; top: number }[] = []
      for (const n of h.childNodes) for (let i = 0; i < (n.data?.length ?? 0); i++) { range.setStart(n, i); range.setEnd(n, i + 1); said.push({ c: n.data[i], top: range.getBoundingClientRect().top }) }
      return said.some((x, i) => i && x.top > said[i - 1]!.top + 5 && !/[的，]/.test(said[i - 1]!.c)) ? [h.textContent] : []
    })), [])
    // The longest step ends right above the button; the others leave the room that keeps the page still.
    const rooms: number[] = []
    for (const step of await page.locator('#stages [role=tab]').all()) {
      await step.tap(); assert.equal(await height(), before)
      rooms.push(await page.evaluate("document.getElementById('next').getBoundingClientRect().top - document.querySelector('.step:not([hidden]) p').getBoundingClientRect().bottom"))
    }
    assert.ok(Math.min(...rooms) <= 20, `${path} ${width}: ${rooms}`)
    await close()
  }
})

test('beside the ten kinds nothing moves either: a long name takes as many lines before it is chosen as after', options, async () => {
  for (const path of ['/ru/', '/es/']) {
    const { page, close } = await visit(production.url, { viewport: { width: 820, height: 1180 }, reducedMotion: 'reduce', locale: path.slice(1, 3) }, path)
    const height = () => page.evaluate('document.documentElement.scrollHeight'), before = await height()
    for (const tab of await page.locator('#list [role=tab], #stages [role=tab]').all()) { await tab.click(); assert.equal(await height(), before, `${path} ${await tab.textContent()}`) }
    await close()
  }
})

test('copy buttons fill the clipboard, and a blocked clipboard leaves the text selected', options, async () => {
  const { page, close } = await visit(preview.url, { permissions: ['clipboard-read', 'clipboard-write'] })
  await page.locator('.client:not([hidden]) [data-copy]').press('Enter')
  await until(page, "document.getElementById('toast').textContent === '已复制到剪贴板'")
  assert.equal(await page.evaluate('navigator.clipboard.readText()'), 'claude mcp add --transport http a2a --scope user https://api.a2a.example/mcp')
  // The examples are made up: asked in somebody's own organization they would find nothing, so there is nothing to copy.
  assert.equal(await page.locator('#assets [data-copy], #assets q, #story [data-copy]').count(), 0)
  await page.locator('.client:not([hidden]) [data-dialog]').click()
  await page.locator('#help-claude-code .try [data-copy]').click()
  await until(page, "navigator.clipboard.readText().then(t => t === '看看我的组织有没有适合这项工作的方法。')")
  assert.equal(await page.locator('dialog[open]').count(), 0)

  await page.evaluate("navigator.clipboard.writeText = () => Promise.reject(new Error('blocked'))")
  await page.locator('.client:not([hidden]) [data-copy]').click()
  await page.waitForSelector('#copy-dialog[open]')
  assert.equal(await page.evaluate('getSelection().toString().trim()'), 'claude mcp add --transport http a2a --scope user https://api.a2a.example/mcp')
  await page.locator('#copy-dialog button').click()
  // Several lines stay several lines when they are copied by hand.
  await row(page, 'cursor').locator('summary').click()
  await row(page, 'cursor').locator('button').first().click()
  await page.waitForSelector('#copy-dialog[open]')
  const setup = await row(page, 'cursor').locator('code').first().textContent()
  assert.ok(setup.split('\n').length > 3); assert.equal(await page.evaluate('getSelection().toString()'), setup)
  await close()
})

test('dialogs and the small-screen menu open and close from the keyboard and return focus', options, async () => {
  const { page, close } = await visit(preview.url, { viewport: { width: 390, height: 800 } })
  for (const [opener, id, text] of [
    ['#invite', 'invite-dialog', /已经连接过 A2A\.FUN？不用再添加/], ['.client:not([hidden]) [data-dialog]', 'help-claude', /不会连接生产服务[\s\S]*第一次连接时，会打开一个页面，请你同意/],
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
