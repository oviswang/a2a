/** What the website and the pages of the service share: the language somebody chose, and the names of the buttons. And what the website tells search engines. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { safeNext } from '#service/login.ts'
import { inSource, isTag, lookup, offered, type Tag } from '#service/texts.ts'
import { texts } from '../../scripts/texts.ts'
import { LANGS, ROOT, buildSite, tempDir } from '../clients/site.kit.ts'

const env = { A2A_PUBLIC_MCP_URL: 'https://api.a2a.fun/mcp' }, PAGES = ['', 'agents/', 'join/'], ALL = ['zh-CN', ...LANGS]
const at = (lang: string): string => (lang === 'zh-CN' ? '' : `${lang}/`), tagOf = (lang: string): Tag => (lang === 'zh-CN' ? 'zh' : lang) as Tag
const shown = (s: string): string => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)
const locale = (lang: string, root = ROOT) => JSON.parse(readFileSync(join(root, `site/locales/${lang}.json`), 'utf8')) as { text: Record<string, string> }
const out = join(tempDir(), 'out'), built = buildSite('production', out, env)
const page = (lang: string, name: string, dir = out): string => readFileSync(join(dir, at(lang), name, 'index.html'), 'utf8')

test('every link to a page of the service carries the language of the page it stands on, by an address that the service knows', () => {
  assert.equal(built.code, 0, built.stderr)
  for (const lang of ALL) {
    const seen = new Set<string>()
    for (const name of PAGES) for (const [, href] of page(lang, name).matchAll(/ href="(https:\/\/api\.a2a\.fun[^"]*)"/g)) {
      const url = new URL(href!), [, tag] = /^\/language\/([\w-]+)$/.exec(url.pathname) ?? []
      assert.equal(tag, tagOf(lang), `${lang}: ${href}`); assert.ok(isTag(tag)); assert.deepEqual([...url.searchParams.keys()], ['next'])
      const next = url.searchParams.get('next')!; assert.equal(safeNext(next), next); seen.add(next)
    }
    assert.deepEqual([...seen].sort(), ['/connections', '/do'], lang)
  }
})

/** Where a visitor is told what to press, as it is called in the source of the service. */
const SAID = [['join/', '加入', 'Join'], ['join/', '同意连接', 'Allow connection'], ['join/', '换一个账号', 'Use another account'], ['join/', '工作时自动查找这个组织的方法', "Look up this organization's methods automatically while working"], ['', '工作时自动查找这个组织的方法', "Look up this organization's methods automatically while working"],
  ['', '创建新组织并固定使用它', 'Create a new organization and always use it'], ['', '同意连接', 'Allow connection'], ['', '邀请成员、调整权限', 'Invite and set permissions'], ['', '维护人', 'Maintainer']] as const
const curly = (s: string): string => s.replace("'", '’')

test('buttons are quoted by the names they have on the pages of the service, in the language that these are shown in', () => {
  const { needs } = texts()
  for (const [name, zh, en] of SAID) {
    assert.equal(needs.get(en)?.zh, zh, en)
    for (const lang of ALL) { const tag = tagOf(lang), own = tag === 'zh' ? zh : tag !== 'en' && offered.has(tag) ? lookup(en, tag)! : curly(en); assert.match(page(lang, name).replace(/[\u00a0\u202f]/g, ' '), new RegExp(`[“„«‘「] ?${own} ?[”“»’」]`), `${lang} ${name}`) }
  }
  for (const [zh, en] of [['我的连接', 'My connections'], ['等你处理的事', 'Waiting for you']] as const) { assert.equal(needs.get(en)?.zh, zh, en); assert.ok(page('zh-CN', '').includes(`>${zh}</a>`)); assert.ok(page('en', '').includes(`>${en}</a>`)) }
  // The names stand in one place, so that nobody has to change them in 20 files.
  for (const lang of ALL) for (const [key, text] of Object.entries(locale(lang).text)) if (!['connections', 'do-link'].includes(key)) for (const [, zh, en] of SAID) assert.ok(!text.includes(`“${zh}”`) && !text.includes(curly(en === 'Join' ? '“Join”' : en)), `${lang} ${key}`)
  for (const lang of ALL) for (const name of PAGES) assert.doesNotMatch(page(lang, name), /\{(press|tick|page)_|\)\]|）\]|\[[(（]/, lang)
})

/** The site as it is while the pages of the service are offered in German with these names, or not in German. */
function german(names?: Record<string, string>): string {
  const root = tempDir()
  for (const path of ['site', 'public', 'scripts/build-site.ts', 'package.json', 'reports/real-runs', 'apps/service/texts', 'apps/service/texts.ts']) cpSync(join(ROOT, path), join(root, path), { recursive: true })
  if (names) { writeFileSync(join(root, 'apps/service/texts/de.json'), JSON.stringify(names)); return root }
  const file = join(root, 'apps/service/texts.ts'), source = readFileSync(file, 'utf8'), less = source.replace(/(export const offered = new Set<Tag>\(\[[^\]]*)'de', /, '$1')
  assert.notEqual(less, source); writeFileSync(file, less); return root
}
const GERMAN = { 'Join': 'Mitmachen', 'Allow connection': 'Verbinden erlauben', 'Use another account': 'Mit anderem Konto', "Look up this organization's methods automatically while working": 'Beim Arbeiten nachsehen', 'Create a new organization and always use it': 'Neu anlegen', 'Invite and set permissions': 'Leute einladen', 'Maintainer': 'Betreuung', 'My connections': 'Verbundene Agenten', 'Waiting for you': 'Zu erledigen' }

test('once a language is offered on the pages of the service, the site takes the names from its catalogue, without the English and what explained it', () => {
  const root = german(GERMAN), dir = join(root, 'out'), run = buildSite('production', dir, env, root); assert.equal(run.code, 0, run.stderr)
  const joining = page('de', 'join/', dir), front = page('de', '', dir), all = page('de', 'agents/', dir)
  for (const name of ['Mitmachen', 'Verbinden erlauben', 'Mit anderem Konto', 'Beim Arbeiten nachsehen']) assert.ok(joining.includes(`„${name}“`), name)
  assert.ok(joining.includes('Klicke dann auf „Mitmachen“.')); assert.ok(front.includes('„Beim Arbeiten nachsehen“')); assert.ok(all.includes('unter „Verbundene Agenten“ erscheint er als Codex'))
  for (const [html, name] of [[front, 'Verbundene Agenten'], [front, 'Zu erledigen'], [joining, 'Zu erledigen']] as const) assert.ok(html.includes(`target="_blank">${name}</a>`), name)
  assert.doesNotMatch(joining + front + all, /„(Join|Allow connection|Use another account|Look up this)|\(Beitreten\)|Meine Verbindungen|Wartet auf dich/)
  // Nothing changes for the others.
  for (const lang of ALL) if (lang !== 'de') for (const name of PAGES) assert.equal(page(lang, name, dir), page(lang, name), `${lang} ${name}`)
})

test('while a language is not offered on the pages of the service, the site quotes the English names and says what they mean', () => {
  const root = german(), dir = join(root, 'out'), run = buildSite('production', dir, env, root); assert.equal(run.code, 0, run.stderr)
  const joining = page('de', 'join/', dir); assert.ok(joining.includes('„Join“ (Beitreten)')); assert.ok(joining.includes('„Allow connection“ (Verbindung erlauben)')); assert.ok(page('de', '', dir).includes('target="_blank">Meine Verbindungen</a>'))
  for (const lang of ALL) if (lang !== 'de') for (const name of PAGES) assert.equal(page(lang, name, dir), page(lang, name), `${lang} ${name}`)
})

test('a language that is offered without the name of a button stops the build', () => {
  for (const name of Object.keys(GERMAN)) {
    const { [name as 'Join']: _, ...rest } = GERMAN, root = german(rest), run = buildSite('production', join(root, 'out'), env, root)
    assert.equal(run.code, 1, name); assert.ok(run.stderr.includes(`apps/service/texts/de.json has no "${name}"`), run.stderr); assert.ok(!existsSync(join(root, 'out')))
  }
})

test('the build refuses a name nobody knows, and square brackets that do not explain a name', () => {
  for (const [key, change, message] of [['join-2-more', (s: string) => s.replace('{press_join}', '{press_jion}'), /must keep/], ['join-2-more', (s: string) => s.replace('[ (unirse)]', '[ (unirse)'), /square bracket/], ['privacy-1', (s: string) => `${s} [x]`, /square bracket/]] as const) {
    const root = german(GERMAN), file = join(root, 'site/locales/es.json'), data = locale('es', root), before = data.text[key]!
    data.text[key] = change(before); assert.notEqual(data.text[key], before); writeFileSync(file, JSON.stringify(data))
    const run = buildSite('production', join(root, 'out'), env, root); assert.equal(run.code, 1); assert.match(run.stderr, message)
  }
})

test('whoever reads neither English nor Chinese is told in which languages the policy and the terms are, before opening them', () => {
  for (const lang of ALL) {
    const note = locale(lang).text['legal-in']!; assert.equal(note === '', inSource(tagOf(lang)), lang)
    for (const name of PAGES) { const footer = page(lang, name).split('<footer>')[1]!.split('</footer>')[0]!; assert.equal(footer.includes('<small>'), note !== '', lang); if (note) assert.ok(footer.endsWith(`</a> <small>${shown(note)}</small></div>`), `${lang} ${name}`) }
    if (note) assert.ok(page(lang, '').split('id="privacy-dialog"')[1]!.split('</dialog>')[0]!.includes(` <small>${shown(note)}</small>`), lang)
  }
})

test('the join page says in every language what to do when sign-in is refused, and the privacy dialog names the texts that have no page', () => {
  for (const lang of ALL) { const { text } = locale(lang); assert.ok(page(lang, 'join/').includes(`<li>${shown(text['join-refused']!)}</li>`), lang) }
  assert.match(locale('en').text['privacy-2']!, /shows you the exact words in the chat and sends them after your yes\.$/); assert.match(locale('zh-CN').text['privacy-2']!, /智能体在对话里给你看原文，你同意后才发出。$/)
})

/** In the words that a visitor meets on both sides, one word stands for one decision. */
test('no language of the site uses one word for two decisions', () => {
  const all = (lang: string): string => JSON.stringify(JSON.parse(readFileSync(join(ROOT, `site/locales/${lang}.json`), 'utf8')))
  for (const [lang, key, never] of [['tr', 'after-do', /onay/i], ['ja', 'after-do', /確認/], ['ms', 'idea-why', /sahkan/], ['ms', 'idea-3-more', /sahkan/], ['pt', 'invite-3', /entrou/], ['ms', 'privacy-2', /kebenaran/], ['bn', 'privacy-2', /অনুমতি/], ['hi', 'privacy-2', /अनुमति/], ['ur', 'privacy-2', /اجازت/]] as const) assert.doesNotMatch(locale(lang).text[key]!, never, `${lang} ${key}`)
  for (const [lang, never] of [['zh-CN', /配音授权|授权证明/], ['ja', /管理担当者|許諾/], ['ko', /관리 담당자/], ['th', /ผู้ดูแล(?!ระบบ)|หลักฐานการอนุญาต/], ['vi', /mới đề xuất/], ['it', /proporla/]] as const) assert.doesNotMatch(all(lang), never, lang)
})

test('search engines are told of every page once, and of nothing else', () => {
  assert.equal(readFileSync(join(out, 'robots.txt'), 'utf8'), 'User-agent: *\nAllow: /\nSitemap: https://a2a.fun/sitemap.xml\n')
  const map = readFileSync(join(out, 'sitemap.xml'), 'utf8'), urls = [...map.matchAll(/<url><loc>([^<]+)<\/loc><\/url>/g)].map((m) => m[1]!)
  assert.match(map, /^<\?xml version="1\.0" encoding="UTF-8"\?>\n<urlset xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9">\n/)
  assert.deepEqual(urls.sort(), [...ALL.flatMap((lang) => PAGES.map((name) => `https://a2a.fun/${at(lang)}${name}`)), 'https://a2a.fun/privacy/', 'https://a2a.fun/terms/'].sort())
  for (const url of urls) { const html = readFileSync(join(out, url.replace('https://a2a.fun/', ''), 'index.html'), 'utf8'); assert.doesNotMatch(html, /noindex/); const own = /<link rel="canonical" href="([^"]+)"/.exec(html)?.[1]; assert.ok(!own || own === url, url) }
  // A preview shows made-up addresses and is not to be found.
  const dir = join(tempDir(), 'preview'); assert.equal(buildSite('preview', dir).code, 0); assert.ok(!existsSync(join(dir, 'sitemap.xml')) && !existsSync(join(dir, 'robots.txt')))
})
