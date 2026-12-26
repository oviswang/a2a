/** Signing in, connecting, joining and confirming, read in languages that only a catalogue has: every word of ours comes from it, and what somebody wrote is set apart. */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { Browser, startTestService, type Page } from '#service/testing.ts'
import { catalogues, offered, type Entry, type Tag } from '#service/texts.ts'
import { control } from '../../scripts/service-control.ts'
import { texts } from '../../scripts/texts.ts'
import { world } from '../harness.ts'
import { share } from './assets-fixtures.ts'

const w = await world(), s = await startTestService(w); after(() => s.close())
await w.sql(`UPDATE orgs SET name=CASE id WHEN 'studio' THEN 'Demo studio' ELSE 'Demo guild' END`)
const { needs } = texts(), REDIRECT = 'http://127.0.0.1:33418/callback'
/** As if a language were finished, for as long as something runs. */
async function having<T>(tag: Tag, get: (key: string) => Entry | undefined, run: () => Promise<T>): Promise<T> {
  const before = catalogues.get(tag)!; catalogues.set(tag, { get }); offered.add(tag)
  try { return await run() } finally { catalogues.set(tag, before); offered.delete(tag) }
}
const reader = async (tag: Tag, user?: string) => { const b = new Browser(s.origin); await b.open(`/language/${tag}?next=/`); if (user) await b.signedIn(await b.open('/signed-in'), user); return b }
const authorize = async (name: string) => `/oauth/authorize?${new URLSearchParams({ client_id: await s.register(name, REDIRECT), redirect_uri: REDIRECT, response_type: 'code', scope: 'a2a', code_challenge: createHash('sha256').update('v'.repeat(43)).digest('base64url'), code_challenge_method: 'S256' })}`
const ticks = (p: Page) => [...p.text.matchAll(/name="yes" value="([^"]+)"/g)].map((m) => m[1]!)
const press = (b: Browser, p: Page, name: string, values: string[]) => b.open('/confirm', { method: 'POST', body: new URLSearchParams([['csrf', /name="csrf" value="([^"]+)"/.exec(p.text)![1]!], ...values.map((v): [string, string] => [name, v])]) })
const page = (p: Page) => /<main>([^]*)<\/main>/.exec(p.text)?.[1] ?? assert.fail(`${p.status} without a page`)

test('no page of these holds a word of ours that no catalogue was asked for, or a direction mark made visible', async () => {
  // Arabic, because a text that begins with a Latin name has to begin with a mark that nobody may see.
  // A time is put together as mere text, see `when` in html.ts, so its words do without.
  await having('ar', (key) => (key === '{1} (UTC+8, Singapore time)' ? `⟦${key}⟧` : `\u200f⟦${key}⟧`), async () => {
    const wrong: string[] = [], look = (p: Page, name: string): Page => {
      assert.match(p.text, /<html lang="ar" dir="rtl">/, name); if (/‹U\+/.test(p.text)) wrong.push(`${name}: a mark can be seen: ${/.{60}‹U\+.{60}/.exec(p.text)?.[0]}`)
      let depth = 0, out = ''
      for (const c of page(p).replace(/<(pre|code|bdi)\b[^>]*>[^]*?<\/\1>/g, '').replace(/<[^>]*>/g, '\n').replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))) if (c === '⟦') depth++; else if (c === '⟧') { depth--; out += '\n' } else if (!depth) out += c
      for (const line of out.split('\n').map((x) => x.replace(/^[\s·\u200f]+|[\s·]+$/g, ''))) if (/\p{Script=Han}|[、，。；：（）]/u.test(line) || needs.has(line) && /\p{L}{2}/u.test(line)) wrong.push(`${name}: ${line}`)
      return p
    }
    // Signing in, connecting, and a form that comes back.
    const stranger = await reader('ar'); look(await stranger.open('/'), 'start'); look(await stranger.open('/login/callback?code=x'), 'failed sign-in'); look(await stranger.open('/do/join/inv_x'), 'invited'); look(await stranger.open('/oauth/authorize?client_id=none'), 'authorization')
    const mei = await w.session('mei', 'codex', 'studio'); for (const u of ['pat', 'ana', 'kim', 'cid']) await w.person(u)
    const first = (await mei.confirmed('invite_member', { email: 'pat@demo.invalid', permissions: ['maintainer'] })).invitation_id as string, pat = await reader('ar', 'pat')
    const asked = look(await pat.open(await authorize('')), 'consent'); look(await pat.submit(asked, { decision: 'approve', choice: 'new' }), 'consent, no name'); look(await pat.submit(asked, { decision: 'approve' }), 'consent, no choice')
    look(await pat.open(await authorize('MCP CLI Client')), 'consent of a helper'); look(await pat.open(`${await authorize('MCP CLI Client')}&agent=codex-cli`), 'consent of a named helper')
    // Joining: open, joined, connected, over.
    const door = `/do/join/${first}`, open = look(await pat.open(door), 'join'); look(await pat.submit(open, { answer: 'join' }), 'joined'); look(await pat.open('/do/join/inv_none'), 'unknown invitation')
    await w.connect('pat', 'codex', { singleOrg: 'studio' }); look(await pat.open(door), 'connected'); await w.connect('pat', 'cursor'); await w.sql(`UPDATE connections SET revoked_at=now(), status='revoked' WHERE user_id='user_pat' AND bound_org IS NOT NULL`); look(await pat.open(door), 'joined with another agent')
    const no = (await mei.confirmed('invite_member', { email: 'kim@demo.invalid' })).invitation_id as string, kim = await reader('ar', 'kim'); look(await kim.submit(await kim.open(`/do/join/${no}`), { answer: 'join' }), 'joined without an agent')
    // One's connections, with each state that has words of its own.
    await w.connect('pat', 'claude_code', { singleOrg: 'studio', autoLookup: true }); await w.connect('pat', 'other', { singleOrg: 'studio', autoLookup: true }); look(await pat.open('/connections'), 'connections')
    await w.sql(`UPDATE orgs SET auto_suggest=false WHERE id='studio'`); look(await pat.open('/connections'), 'connections, not allowed'); await w.sql(`UPDATE orgs SET auto_suggest=true WHERE id='studio'`)
    const lin = await w.connect('lin', 'other', { autoLookup: true }), l = await reader('ar', 'lin'), bind = `/bind/${(await lin.call('select_org', { org_id: 'studio', challenge: 'A'.repeat(43) })).binding_id}`; look(await l.submit(look(await l.open(bind), 'binding'), { decision: 'approve' }), 'bound')
    // Confirming: a list, a press, one of them, what replaced another, what ended, and nothing left.
    await w.join('ana', 'studio'); const own = await w.connect('ana', 'other', { singleOrg: 'studio' }), a = await reader('ar', 'ana'), one = await own.call('prepare_share', share('knowledge', { title: 'ONE' }))
    const same = await w.session('ana', 'claude_code', 'studio'); await same.call('prepare_share', share('knowledge', { title: 'TWO', audience: 'restricted', reader_ids: ['user_zhou', 'user_lin'] })); await own.call('prepare_share', share('knowledge', { title: 'THREE' })); await own.call('leave_question', { text: 'How long should a caption stay?', task_kind: 'subtitle_check' }); await own.call('create_org', { name: 'Third Org' })
    look(await a.open('/do'), 'what waits'); const list = look(await a.open('/confirm'), 'list'); look(await press(a, list, 'yes', []), 'nothing ticked'); look(await a.open(`/confirm/${one.intent_id}`), 'one of them')
    look(await press(a, list, 'yes', [ticks(list)[0]!, 'none.x']), 'one done, one not'); look(await press(a, list, 'refuse', [ticks(list)[1]!]), 'one refused'); look(await a.submit(await a.open(`/confirm/${one.intent_id}`), {}).catch(() => a.open(`/confirm/${one.intent_id}`)), 'done already')
    const next = await own.call('prepare_share', share('knowledge', { title: 'FOUR' })); look(await a.submit(await a.open(`/confirm/${next.intent_id}`), { decision: 'approve' }), 'done here')
    const kept = await same.call('prepare_share', share('knowledge', { title: 'FIVE' })); look(await a.submit(await a.open(`/confirm/${kept.intent_id}`), { decision: 'approve' }), 'agreed'); look(await a.open('/confirm'), 'list with one agreed to'); look(await a.open(`/confirm/${kept.intent_id}`), 'take it back')
    const newer = await same.call('prepare_share', share('knowledge', { title: 'FIVE', payload: { ...share('knowledge').payload } , applicability: { task_kinds: ['subtitle_check'], languages: ['en'], markets: ['demo'] } })); look(await a.open(`/confirm/${newer.intent_id}`), 'one beside it'); look(await a.open('/do'), 'what waits and what is kept')
    await control(w.url, 'stop-writes'); try { look(await a.open('/confirm'), 'list while all is stopped'); look(await a.open(`/confirm/${newer.intent_id}`), 'one while all is stopped') } finally { await control(w.url, 'resume-writes') }
    w.advance(25 * 60); look(await a.open('/confirm'), 'list of what ended').status; look(await a.open(`/confirm/${newer.intent_id}`), 'too late'); look(await a.open('/do'), 'nothing waits')
    assert.deepEqual([...new Set(wrong)], [])
  })
})

test('a language orders a sentence and counts in its own way', async () => {
  const forms: Record<string, Entry> = { '{1} wait for your yes': { one: 'ONE:{1}', few: 'FEW:{1}', many: 'MANY:{1}', other: 'OTHER:{1}' }, '{1} done': { one: 'готово {1}', few: 'сделано {1}', many: 'сделано {1}', other: 'сделано {1}' }, 'Join "{1}"?': 'Вступить в «{1}»?', 'Goes to: {1}': '→ {1}', 'You have joined "{1}".': 'Вы вступили в «{1}».' }
  await having('ru', (key) => forms[key], async () => {
    await w.person('ira'); const id = (await (await w.session('mei', 'codex', 'studio')).confirmed('invite_member', { email: 'ira@demo.invalid' })).invitation_id, b = await reader('ru', 'ira'), door = await b.open(`/do/join/${id}`)
    assert.match(door.text, /<title>Вступить в «Demo studio»\? · A2A\.FUN<\/title>/); assert.match(door.text, /<h1>Вступить в «<bdi>Demo studio<\/bdi>»\?<\/h1>/); assert.match((await b.submit(door, { answer: 'join' })).text, /Вы вступили в «<bdi>Demo studio<\/bdi>»\. /)
    const own = await w.connect('ira', 'other', { singleOrg: 'studio' }); for (const [n, form] of [[1, 'ONE'], [2, 'FEW'], [5, 'MANY']] as const) {
      while (((await b.open('/confirm')).text.match(/name="yes"/g)?.length ?? 0) < n) await own.call('prepare_share', share('knowledge', { title: `Piece ${Math.random()}` }))
      assert.match((await b.open('/do')).text, new RegExp(`<strong>${form}:${n}</strong>`))
    }
    const list = await b.open('/confirm'); assert.match(list.text, /→ <strong>Demo studio<\/strong>/); assert.match((await press(b, list, 'yes', ticks(list).slice(0, 1))).text, /<strong>готово 1\.<\/strong>/)
  })
})
