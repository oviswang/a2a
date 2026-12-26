/** The Companion speaks the person's language: as their browser asked for when they signed in, otherwise as their computer is set. Nothing but the words depends on it. */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { startStub, openSession, run, tempDir, contents, CLAUDE, CODEX, UNKNOWN } from '../../packages/companion-core/testing/kit.mjs'

const HAN = /\p{Script=Han}/u, EN = { LANG: 'en_US.UTF-8' }, ZH = { LANG: 'zh_CN.UTF-8' }
const SHARE = { title: 'Repeated reminders', payload: { purpose: 'Tell first whether the step is done and whether the person knows.' } }
const signedIn = async (t, client, o = {}, language) => { const service = o.service ?? await startStub(t), home = o.home ?? tempDir(t), project = tempDir(t), s = openSession(t, { home, project, service, client, env: EN, ...o }); await s.signIn((url) => service.consent(url, { language })); return { s, service, home, project } }

for (const [name, client] of [['Claude Code', CLAUDE], ['Codex', CODEX], ['a client nobody checked', UNKNOWN]]) test(`${name} on an English computer: whatever the person or the agent is told holds no Chinese`, async (t) => {
  const service = await startStub(t, client === UNKNOWN ? { fixedOrg: 'studio' } : {}), { s } = await signedIn(t, client, { service, answers: [true, true, false, true, false, true, true], ...(client === UNKNOWN ? { terminal: true } : {}) }), told = []
  const call = async (...a) => { const r = await s.call(...a); told.push([a[0], r]); return r }
  await call('companion_connect'); await call('search_assets', { query: 'x' }); await call('select_org', {}); await call('select_org', { org_id: 'studio' }); await call('companion_status')
  assert.ok((await call('suggest_assets', { task_kind: 'x', explicit: true })).items); assert.equal((await call('prepare_share', SHARE)).status, 'confirmation_required', JSON.stringify(told.at(-1)))
  assert.equal((await call('prepare_share', { ...SHARE, title: 'Another' })).status, 'kept_local'); assert.equal((await call('companion_enable', { tests: [{ ref: 'unit', command: 'npm test' }] })).status, 'enabled'); await call('companion_status')
  const p = await call('companion_preview', { arguments: SHARE }); await call('companion_keep_local', { preview_id: p.preview_id }); await call('companion_preview', { arguments: { title: 'x', payload: { purpose: 'see /home/lin/x' } } }); await call('companion_preview', { correction: { before: 'a', after: 'b' } })
  await call('prepare_share', { title: 'x', payload: { purpose: 'password = hunter2hunter2' } }); await call('get_version', { ref: 'a', intent_id: '?' }); await call('no_such_tool'); await call('suggest_assets', { task_kind: 'x' }); await call('select_org', { org_id: 'guild' })
  await call('companion_preview', { draft_id: 'none' }); await call('companion_preview', { skill_md: '# only text' }); await call('companion_enable', { tests: 'x' }); await call('companion_pause'); await call('search_assets', { query: 'x' }); await call('companion_status'); await call('companion_pause', { resume: true })
  service.down = true; await call('search_assets', { query: 'x' }); await call('commit_share', { intent_id: 'intent_1' }); await call('give_feedback', { use_id: 'use_1', note: 'It helped.' }); service.down = false
  await call('close_context'); await call('companion_forget', { what: 'permissions' }); await call('companion_forget', { what: 'x' }); await call('companion_forget', { what: 'everything' }); await call('companion_status')
  // What stands in two languages carries its English half for this person.
  for (const [op, r] of told) for (const line of JSON.stringify(r).split(/","|\\n/)) if (HAN.test(line)) assert.match(JSON.stringify(r), /\\n[^"]*[a-z]{4}|\/ To check it/, `${op}: ${line}`)
  assert.ok(s.asked.length >= 5); for (const text of s.asked) assert.doesNotMatch(text, HAN)
})
test('the words of a dialog fit it in English too, and Codex gets its two answers in the same language, no first', async (t) => {
  const service = await startStub(t); service.names.studio = 'Subtitle Studio'; const { s } = await signedIn(t, CODEX, { service, answers: [true] }); await s.call('select_org', { org_id: 'studio' }); await s.call('suggest_assets', { task_kind: 'x', explicit: true })
  assert.equal(s.asked.length, 1); assert.match(s.out, /"enum":\["No","Yes"\]/, 'asked in a dialog and not in the terminal'); assert.match(s.asked[0], /^Allow for "Subtitle Studio"/)
})
test('what the browser asked for at the sign-in counts more than how the computer is set, in later sessions as well, and survives a renewal', async (t) => {
  const { service, home, project } = await signedIn(t, CLAUDE, { env: EN }, 'zh-CN,zh;q=0.9,en;q=0.8'), file = path.join(home, 'tokens.json'), kept = () => JSON.parse(fs.readFileSync(file, 'utf8')).language
  assert.equal(kept(), 'zh'); const status = async (env = EN) => { const s = openSession(t, { home, project, service, env }), r = await s.call('companion_status'); await s.close(); return r.summary }
  assert.match(await status(), /个人空间/); fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), expires_at: 0 }))
  const s = openSession(t, { home, project, service, env: EN }); assert.ok((await s.call('list_orgs')).organizations); assert.equal(kept(), 'zh'); await s.close(); assert.match(await status(), /个人空间/)
  // A browser that says nothing leaves it to the computer, in Chinese or in English.
  for (const [env, says] of [[ZH, /个人空间/], [EN, /^Personal space/], [{ LC_ALL: 'zh_TW.UTF-8', LANG: 'en_US.UTF-8' }, /个人空间/], [{ LANG: 'C.UTF-8' }, /^Personal space/]]) { const other = await signedIn(t, CLAUDE, { env }); assert.equal(JSON.parse(fs.readFileSync(path.join(other.home, 'tokens.json'), 'utf8')).language, undefined); assert.match((await other.s.call('companion_status')).summary, says, JSON.stringify(env)) }
})
test('the page after signing in is in the language of the browser that shows it', async (t) => {
  for (const [language, says] of [['en-GB,en;q=0.9', /<html lang="en">.*You are signed in/s], ['zh-CN', /<html lang="zh-CN">.*授权已完成/s], ['fr-FR', /<html lang="en">/]]) {
    const service = await startStub(t), s = openSession(t, { home: tempDir(t), project: tempDir(t), service }), { login_url } = await s.call('companion_connect'), back = await service.consent(login_url, { open: false })
    assert.match(await (await fetch(back, { headers: { 'accept-language': language } })).text(), says, language)
  }
})
test('the command line and the notices follow it as well', async (t) => {
  const home = tempDir(t), cwd = tempDir(t)
  for (const args of [[], ['status'], ['pause'], ['resume'], ['check', 'x'], ['disable'], ['capabilities'], ['allow'], ['login'], ['uninstall']]) { const r = await run(args, { home, cwd, env: EN }); assert.ok(r.out + r.err, args.join(' ')); assert.doesNotMatch(r.out + r.err, HAN, args.join(' ')) }
  assert.match((await run([], { home, cwd })).err, /用法/); assert.doesNotMatch(contents(home), HAN)
})
test('tools and skills are named in both languages, and no skill asks for one language only', async (t) => {
  const s = openSession(t, { home: tempDir(t), project: tempDir(t) }); for (const x of await s.tools()) assert.match(x.annotations.title, /^[ -~]+ \/ .*\p{Script=Han}/u, x.name)
  for (const skill of ['find', 'share', 'space']) { const text = fs.readFileSync(new URL(`../../adapters/claude/skills/${skill}/SKILL.md`, import.meta.url), 'utf8'), head = /^description: (.*)$/m.exec(text)[1]; assert.match(head, HAN); assert.match(head, /[a-z]{4,} [a-z]{2,} /); assert.doesNotMatch(text, /plain Chinese/); assert.doesNotMatch(text.split('---')[2], HAN) }
  const plugin = JSON.parse(fs.readFileSync(new URL('../../adapters/claude/.claude-plugin/plugin.json', import.meta.url), 'utf8')); for (const text of [plugin.description, plugin.userConfig.service_url.title, plugin.userConfig.service_url.description]) { assert.match(text, HAN); assert.match(text, /[a-z]{4}/) }
})
