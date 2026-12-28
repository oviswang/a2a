/** No page is the end of the road: not an address that leads nowhere, and not a form that came back with a message. */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { CSS } from '#service/html.ts'
import { Browser, startTestService, type Page } from '#service/testing.ts'
import { world } from '../harness.ts'

const w = await world(), s = await startTestService(w)
after(() => s.close())
const main = (p: Page): string => /<main>([^]*)<\/main>/.exec(p.text)?.[1] ?? assert.fail(`${p.status} without a page`)
const reader = async (lang: 'zh' | 'en', user?: string) => { const b = new Browser(s.origin); await b.open(`/language/${lang}?next=/`); if (user) await b.signedIn(await b.open('/signed-in'), user); return b }
const HTML = { headers: { accept: 'text/html' } }
const foot = (p: Page): string => /<footer>([^]*)<\/footer>/.exec(p.text)?.[1] ?? assert.fail(`${p.status} without a footer`)
/** The first two stand at the end of every page of somebody who is signed in, and of every page that says what went wrong. The third is for whoever needs it. */
const LINKS = { zh: ['<a href="/do">等你处理的事</a>', '<a href="/connections">我的连接</a>', '<a href="https://a2a.fun/join?lang=zh-CN">怎么加入和连接</a>'], en: ['<a href="/do">Waiting for you</a>', '<a href="/connections">My connections</a>', '<a href="https://a2a.fun/en/join">How to join and connect</a>'] }

test('every page that says what went wrong has the usual links, and what it says stays', async () => {
  for (const lang of ['zh', 'en'] as const) {
    const stranger = await reader(lang), lin = await reader(lang, 'lin')
    for (const p of [await stranger.open('/nothing', HTML), await stranger.open('/login/callback?code=x&state=y'), await lin.open('/confirm/none'), await lin.open('/bind/none'), await lin.open('/exports/none'), await lin.open('/consent/none'), await stranger.open('/logout', { method: 'POST', body: new URLSearchParams() })]) {
      assert.ok(p.status >= 400); for (const link of LINKS[lang].slice(0, 2)) assert.ok(foot(p).includes(link), `${p.url}: ${link}\n${foot(p)}`); assert.ok(main(p).includes(LINKS[lang][2]!), 'none of them has an agent that works'); assert.match(main(p), lang === 'zh' ? /请求编号：<code>req_/ : /Request ID: <code>req_/)
    }
    // The one page of the authorization itself: starting again is up to the agent, and this is where it says how.
    assert.ok(main(await stranger.open('/oauth/authorize?client_id=none')).includes(LINKS[lang][2]!))
  }
})

test('the start page tells whoever is not signed in how to connect', async () => {
  for (const lang of ['zh', 'en'] as const) {
    const out = main(await (await reader(lang)).open('/')); assert.ok(out.includes(LINKS[lang][2]!)); assert.match(out, /href="\/login"/); assert.match(out, /a2a\.fun\/privacy\//)
    const known = await (await reader(lang, 'lin')).open('/'); for (const link of LINKS[lang].slice(0, 2)) assert.ok(foot(known).includes(link)); assert.ok(main(known).includes(LINKS[lang][2]!), 'no agent of theirs is connected yet')
  }
})

test('where else to go, the account and the language stand at the end of a page and nowhere else, and only whoever has no working agent reads how to connect', async () => {
  const at = await startTestService(w), b = at.browser('zhou'); try {
    await b.signedIn(await b.open('/signed-in'), 'zhou'); for (const path of ['/', '/signed-in', '/connections']) assert.ok(main(await b.open(path)).includes(LINKS.zh[2]!.slice(3)), path); assert.match(main(await b.open('/connections')), /<p><a class="button" href="https:\/\/a2a\.fun\/join/, 'nothing else can be done there')
    await at.authorize({ user: 'zhou', clientName: 'Some Agent', singleOrg: 'studio' })
    for (const path of ['/', '/signed-in', '/connections', '/do', '/do/platform', '/do/leave/studio']) {
      const p = await b.open(path), [body, end] = [main(p), foot(p)]; assert.equal(p.status, 200, path); assert.ok(!p.text.replace(/<details><summary>再连接一个智能体…<\/summary>[^]*?<\/details>/, '').includes(LINKS.zh[2]!.slice(3)), path)
      assert.doesNotMatch(body, /action="\/logout"|当前账号|class="lang/, path); assert.doesNotMatch(/<header>([^]*?)<\/header>/.exec(p.text)![1]!, /<a|<details/)
      assert.equal([...end.matchAll(/<nav class="links" aria-label="A2A\.FUN">/g)].length, 1); assert.match(end, /当前账号：zhou/); assert.match(end, /action="\/logout"/); assert.match(end, /class="lang/)
      assert.deepEqual([...end.matchAll(/href="([^"]+)" aria-current="page"/g)].map((m) => m[1]), ['/connections', '/do'].filter((x) => x === path))
    }
    const { text } = await b.open('/do'), csrf = /name="csrf" value="([^"]+)"/.exec(text)![1]!, left = await b.open('/logout', { method: 'POST', body: new URLSearchParams({ csrf }) }); assert.equal(left.status, 200); assert.doesNotMatch(left.text, /当前账号|<nav|zhou/, 'nobody is signed in any more')
    assert.match(foot(await b.open('/nothing', HTML)), /<nav/); assert.doesNotMatch(foot(await b.open('/')), /<nav/)
  } finally { await at.close() }
})

test('green is for what to do now, for the name and for the mark of what is chosen', () => {
  const green = [...CSS.replace(/\/\*[^]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*var\(--lime\)[^{}]*)\}/g)].map((m) => m[1]!.trim())
  assert.deepEqual(green, ['.brand', 'form:has([name=choice][value=none]:checked) button.only', 'input:is([type=radio],[type=checkbox])', 'label.option:has(input:checked)', 'button,a.button', 'form.both:has([name=verdict]:not([value=pass]):checked) .alone', ':focus-visible', 'details.text:has(input[name=yes]:checked)'])
  assert.match(CSS, /\na\{color:inherit\}/); assert.doesNotMatch(CSS, /(?:^|[\n}])(?:footer|\.links|\.quiet)[^{}]* a\{[^}]*text-decoration:none/)
})

// ── A form that came back ───────────────────────────────────────────────────────────────────

test('what is wrong with the name stands at the name, and what is wrong with the choice at the choices', async () => {
  const begin = async (lang: 'zh' | 'en') => { const b = await reader(lang, 'mei'), id = await s.register('Some Agent'); return { b, page: await b.open(`/oauth/authorize?${new URLSearchParams({ client_id: id, redirect_uri: 'http://127.0.0.1:33418/callback', response_type: 'code', scope: 'a2a', code_challenge: 'a'.repeat(43), code_challenge_method: 'S256' })}`) } }
  for (const [lang, label, reason] of [['zh', '新组织的名称', /名称/], ['en', 'Name of the new organization', /name/i]] as const) {
    const { b, page } = await begin(lang), input = (p: Page) => /<label class="field">([^<]*)(<input type="text" name="org_name"[^>]*>)(?:<small id="name-problem">([^]*?)<\/small>)?<\/label>/.exec(p.text) ?? assert.fail(p.text)
    // The label can be seen, not only heard.
    assert.equal(input(page)[1], label); assert.doesNotMatch(page.text, /aria-invalid|autofocus|id="problem"|describedby/)
    const named = await b.submit(page, { decision: 'approve', choice: 'new', org_name: '  ' }), field = input(named); assert.ok(named.status >= 400)
    assert.match(field[2]!, /aria-invalid="true" aria-describedby="name-problem" autofocus>$/); assert.match(field[3]!, reason); assert.match(named.text, /<p class="warn" role="alert" id="problem">/)
    assert.equal([...named.text.matchAll(/autofocus/g)].length, 1)
    for (const fields of [{}, { choice: 'invite:missing' }, { choice: 'none', org_name: 'Two answers' }] as Record<string, string>[]) {
      const chosen = await b.submit(page, { decision: 'approve', ...fields }); assert.ok(chosen.status >= 400)
      assert.match(chosen.text, /<p class="warn" role="alert" id="problem" tabindex="-1" autofocus>/); assert.match(chosen.text, /<fieldset aria-describedby="problem">/); assert.doesNotMatch(chosen.text, /aria-invalid/); assert.equal([...chosen.text.matchAll(/autofocus/g)].length, 1)
    }
  }
})

test('behind an invitation somebody who is not signed in reads what to do if the sign-in is refused, without the name of an app', async () => {
  for (const [lang, says] of [['zh', '如果登录被拒绝，请用手机的浏览器打开这个链接。'], ['en', 'If sign-in is refused, open this link in your phone&#39;s browser.']] as const) {
    const text = main(await (await reader(lang)).open('/do/join/inv_none')); assert.ok(text.includes(says), text); assert.ok(text.indexOf(says) > text.indexOf('/login?next='))
    assert.doesNotMatch(main(await (await reader(lang, 'lin')).open('/do/join/inv_none')), /被拒绝|is refused/)
  }
})
