/** The pages under /do as a person uses them: with a thumb, on a phone of 360 and of 390 px, in both languages, without scripts. */
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { startTestService } from '#service/testing.ts'
import { TEAM } from '#service/pages/team-words.ts'
import { world, type World } from '../harness.ts'
import { loadPlaywright, NO_BROWSER } from './site.kit.ts'
import { drainOutbox } from '#domain/worker.ts'
import { accept, approve, submit } from '../integration/assets-fixtures.ts'
import { byColleague } from '../integration/second-author.ts'

let browser: any
before(async () => { if (!NO_BROWSER) browser = await loadPlaywright().chromium.launch() })
after(async () => { await browser?.close() })

/* What does not fit, and what is too small for a thumb. Links inside a sentence are left out, as everywhere. */
const PROBLEMS = `(() => { const wide = document.documentElement.clientWidth, out = document.documentElement.scrollWidth > wide ? ['page'] : []
  for (const e of document.querySelectorAll('h1,h2,h3,p,a,button,label,input,select,textarea,summary,dt,dd,small,strong,li,legend')) { const b = e.getBoundingClientRect(); if (!b.width) continue
    if (b.left < -.5 || b.right > wide + .5) out.push('outside ' + e.outerHTML.slice(0, 90)); if (e.matches('button,.button') && e.scrollWidth > e.clientWidth + 1) out.push('cut off ' + e.outerHTML.slice(0, 90))
    if (e.matches('button,a.button,a.go,.links a,.lang,summary,select,textarea,label.option,input:not([type=radio],[type=checkbox],[type=hidden])') && b.height < 43.5) out.push(b.height + ' high: ' + e.outerHTML.slice(0, 90)) }
  // Every line beside a tick starts where the first one does.
  for (const l of document.querySelectorAll('label.option')) { const left = [...l.childNodes].filter((n) => n.nodeType === 3 && n.data.trim() || n.nodeName === 'SMALL').flatMap((n) => { const r = document.createRange(); r.selectNodeContents(n); return [...r.getClientRects()].filter((x) => x.width > 3).map((x) => x.left) })
    if (Math.max(...left) - Math.min(...left) > .6) out.push('out of line by ' + (Math.max(...left) - Math.min(...left)).toFixed(1) + ': ' + l.outerHTML.slice(0, 90)) }
  return out })()`

const TALK = {
  zh: { locale: 'zh-CN', org: '小满影视工作室', guild: '城市短片协会', scope: { task_kinds: ['字幕检查'], languages: ['zh'], markets: ['中国大陆'] }, people: { mei: '陈美', ana: '安娜', lin: '林晓', zhou: '周航' }, title: '字幕上线前的五步检查',
    payload: { inputs: '最终视频和中文字幕文件', steps: '一、从头到尾看一遍，确认字幕和人声对得上。\n二、检查有没有两条字幕同时出现。\n三、核对人名、地名和数字。\n四、确认每条字幕至少停留一秒。\n五、在手机上再看一遍，确认没有被画面遮住。', outputs: '一份写明通过或需要修改的检查记录' },
    standard: { rubric: '观众只看一遍就能读懂，字幕不提前说出剧情', pass_example: '人物开口时，字幕才出现', fail_example: '还没转场，下一幕的人名已经出现' }, rule: '字幕好坏的判断标准',
    accept: '接受', why: '步骤清楚，可以开始检查', only: '只登记我的检查', both: '登记我的检查并批准', bothDone: '已登记检查并批准', sample: '春节短片第 3 版', saw: '按五步做了一遍，找出两处重叠，人名都对。', pass: '通过', submit: '确认提交', approve: '批准', approveWhy: '我自己试过，好用', done: '已批准',
    invite: '下一步：核对', yes: '确认邀请', text: /陈美 邀请你加入/, confirm: '确认执行',
    md: '---\nname: 字幕上线前的五步检查\ndescription: 让观众在手机上也能看清每一条字幕\nallowed-tools: Bash(ffmpeg:*)\n---\n一、从头到尾看一遍，确认字幕和人声对得上。\n二、检查有没有两条字幕同时出现。\n三、核对人名、地名和数字。\n四、在手机上再看一遍。\n\n不适用于直播字幕。\n```bash\nffmpeg -i a.mp4\n```\n', objection: '第三步漏了一处错别字。' },
  en: { locale: 'en-SG', org: 'Small Hours Studio', guild: 'City Short Film Guild', scope: { task_kinds: ['subtitle check'], languages: ['en'], markets: ['Singapore'] }, people: { mei: 'May Chen', ana: 'Anna Reyes', lin: 'Lin Tan', zhou: 'Joe Hart' }, title: 'Five checks before subtitles go out',
    payload: { inputs: 'The final video and its subtitle file', steps: '1. Watch it once from start to end. Subtitles must match the voices.\n2. Look for two subtitles on screen at the same time.\n3. Check names, places and numbers.\n4. Every subtitle stays for at least one second.\n5. Watch it again on a phone. Nothing may be covered.', outputs: 'A short record that says it passes or what to change' },
    standard: { rubric: 'A viewer understands it in one go, and no subtitle gives the story away', pass_example: 'The subtitle appears when the person speaks', fail_example: 'A name from the next scene shows before the cut' }, rule: 'What good subtitles look like',
    accept: 'Accept', why: 'Clear steps, ready to be checked', only: 'Only record my check', both: 'Record my check and approve', bothDone: 'Checked and approved', sample: 'New Year short, version 3', saw: 'I followed all five steps. They found two overlaps, and every name was right.', pass: 'It passes', submit: 'Yes, submit', approve: 'Approve', approveWhy: 'I tried it myself and it works', done: 'Approved',
    invite: 'Next: look it over', yes: 'Yes, invite', text: /May Chen invited you to join/, confirm: 'Confirm and run',
    md: '---\nname: Five checks before subtitles go out\ndescription: Every subtitle can be read on a phone\nallowed-tools: Bash(ffmpeg:*)\n---\n1. Watch it once from start to end. Subtitles must match the voices.\n2. Look for two subtitles on screen at the same time.\n3. Check names, places and numbers.\n4. Watch it again on a phone.\n\nNot for live subtitles.\n```bash\nffmpeg -i a.mp4\n```\n', objection: 'Step three missed a wrong name.' },
} as const
type Talk = (typeof TALK)[keyof typeof TALK]

/** An organization as people would have it: one owner, one maintainer, one colleague who shares a method. */
async function studio(t: Talk) {
  const w: World = await world(); await w.join('ana', 'studio', ['member', 'maintainer'])
  await w.sql(`DELETE FROM grants WHERE org_id='studio'`)
  await w.sql(`DO $$ BEGIN SET LOCAL session_replication_role=replica; UPDATE asset_versions SET status='suspended' WHERE org_id='studio' AND status='candidate'; END $$`)
  await w.sql(`UPDATE orgs SET name=CASE id WHEN 'studio' THEN $1 ELSE $2 END`, [t.org, t.guild])
  for (const [u, name] of Object.entries(t.people)) { await w.sql(`UPDATE users SET alias=$2 WHERE id=$1`, [`user_${u}`, name]); await w.sql(`UPDATE memberships SET alias=$2 WHERE user_id=$1 AND org_id='studio'`, [`user_${u}`, name]) }
  const quoted = (x: string) => `'${x.replaceAll("'", "''")}'`
  await w.sql(`DO $$ BEGIN SET LOCAL session_replication_role=replica; UPDATE asset_versions SET applicability='{}', title=${quoted(t.rule)}, payload=${quoted(JSON.stringify(t.standard))}::jsonb WHERE org_id='studio' AND asset_id='judgment'; END $$`)
  const lin = await w.session('lin', 'claude_code', 'studio')
  const sent = await submit(lin, { kind: 'skill', title: t.title, payload: t.payload, details: { template_rev: '1', input_schema: { type: 'object' }, output_schema: { type: 'object' } }, applicability: t.scope, audience: 'org', license_id: 'studio-internal-demo', export_allowed: false, origin: { org_id: 'studio' } })
  return { w, sent: sent.submission_id as string }
}

/** Signs people in on a phone, looks at pages in both widths, and collects what a browser complains about. */
function phone(s: { origin: string }, t: Talk, lang: string, first = 0) {
  const problems: string[] = []
  const as = async (user: string, width: number) => {
    const ctx = await browser.newContext({ viewport: { width, height: 780 }, deviceScaleFactor: 2, locale: t.locale, isMobile: true, hasTouch: true }), page = await ctx.newPage()
    page.on('console', (m: any) => { if (['error', 'warning'].includes(m.type())) problems.push(m.text()) }); page.on('pageerror', (e: Error) => problems.push(e.message))
    await page.goto(`${s.origin}/login`); await page.locator('button[name=person]').first().evaluate((b: any, u: string) => { b.value = u }, user); await page.locator('button[name=person]').first().click()
    return page
  }
  let n = first
  /** Looks at the page in both widths, with everything folded open as well. */
  const look = async (page: any, name: string, open = false) => {
    n++
    for (const width of [390, 360]) {
      await page.setViewportSize({ width, height: 780 }); assert.deepEqual(await page.evaluate(PROBLEMS), [], `${name} at ${width}`)
      if (process.env['SHOTS']) await page.screenshot({ path: `${process.env['SHOTS']}/${String(n).padStart(2, '0')}-${name}-${lang}-${width}.png`, fullPage: true })
    }
    await page.evaluate(`document.querySelectorAll('details').forEach((d) => { d.dataset.was = d.open; d.open = true })`); assert.deepEqual(await page.evaluate(PROBLEMS), [], `${name}, unfolded`)
    if (open && process.env['SHOTS']) await page.screenshot({ path: `${process.env['SHOTS']}/${String(n).padStart(2, '0')}-${name}-open-${lang}-360.png`, fullPage: true })
    await page.evaluate(`document.querySelectorAll('details').forEach((d) => { d.open = d.dataset.was === 'true' })`)
  }
  return { as, look, problems }
}

for (const [lang, t] of Object.entries(TALK)) test(`with one thumb, ${lang}: accept, check, approve and invite`, { skip: NO_BROWSER }, async () => {
  const { w, sent } = await studio(t), s = await startTestService(w), { as, look, problems } = phone(s, t, lang)
  try {
    const lin = await as('lin', 390); await lin.goto(`${s.origin}/do`); await look(lin, 'mine'); await lin.goto(`${s.origin}/do/proposal/${sent}`); await look(lin, 'own'); assert.equal(await lin.locator('main textarea').count(), 0)
    const ana = await as('ana', 390)
    await ana.goto(`${s.origin}/do`); await look(ana, 'waiting'); assert.equal(await ana.locator('main a.button:visible, main button:not(.plain):visible').count(), 1); await ana.locator('main a.button').first().click(); assert.match(ana.url(), new RegExp(`/do/proposal/${sent}$`)); await look(ana, 'proposal', true)
    assert.equal(await ana.locator('main button:not(.plain):visible').count(), 0, 'nothing is chosen for them'); await ana.locator('input[name=way][value=accept]').check(); await ana.locator('.way-accept textarea[name=reason]').fill(t.why); await ana.getByRole('button', { name: t.accept, exact: true }).click(); assert.match(ana.url(), /\/accepted$/); await look(ana, 'check', true)
    await ana.locator('input[name=sample]').fill(t.sample); await ana.locator('input[name=verdict][value=pass]').check(); await ana.locator('textarea[name=reasons]').fill(t.saw); await ana.locator('input[name=blind]').check(); await ana.locator('input[name=holdout]').check()
    await ana.getByRole('button', { name: t.only }).click(); await look(ana, 'check-again'); await ana.getByRole('button', { name: t.submit }).click(); await look(ana, 'approve')
    await ana.locator('textarea[name=reason]').fill(t.approveWhy); await ana.getByRole('button', { name: t.approve, exact: true }).click(); await ana.getByRole('heading', { name: t.done }).waitFor(); await look(ana, 'approved')
    await ana.goto(`${s.origin}/do`); await look(ana, 'nothing')

    const mei = await as('mei', 390); await mei.goto(`${s.origin}/do/invite`); await look(mei, 'invite', true)
    await mei.locator('textarea[name=email]').fill('zhou.lan@demo.invalid'); await mei.locator('input[name=level][value=maintainer]').check(); await mei.getByRole('button', { name: t.invite }).first().click(); await look(mei, 'invite-check')
    await mei.getByRole('button', { name: t.yes }).click(); await mei.getByText(t.text).first().waitFor(); await look(mei, 'invited')
    // One press marks the whole text, with no script of ours.
    assert.equal(await mei.locator('.copy').first().evaluate((e: any) => (globalThis as any).getComputedStyle(e).userSelect), 'all')
    await mei.goto(`${s.origin}/do/invite/studio`); await look(mei, 'invite-later', true)

    await lin.goto(`${s.origin}/connections`); await look(lin, 'connections'); await lin.locator('a[href="/do"]').click(); assert.match(lin.url(), /\/do$/)
    assert.equal(await lin.locator('main a[href^="https://a2a.fun/"]').count(), 0, 'they know how to connect'); assert.equal(await lin.locator('script').count(), 0)
    // Somebody who follows the invitation first signs in here: they see it and how to accept it.
    await w.person('eve'); await w.sql(`UPDATE invitations SET target_email='eve@demo.invalid' WHERE target_email='zhou.lan@demo.invalid'`); const eve = await as('eve', 390)
    await eve.goto(`${s.origin}/do`); assert.ok((await eve.locator('main').innerText()).includes(t.org)); await look(eve, 'have-invitation')
    // The author reads why it came back, with the line breaks it was written with.
    const again = await submit(await w.session('lin', 'claude_code', 'studio'), { kind: 'skill', title: `${t.title} 2`, payload: t.payload, details: { template_rev: '1', input_schema: { type: 'object' }, output_schema: { type: 'object' } }, applicability: t.scope, audience: 'org', license_id: 'studio-internal-demo', export_allowed: false, origin: { org_id: 'studio' } })
    await ana.goto(`${s.origin}/do/proposal/${again.submission_id}`); await ana.locator('input[name=way][value=return]').check(); await ana.locator('.way-return textarea').fill(`${t.why}\n${t.saw}`); await ana.locator('button[value=return]').click()
    await lin.goto(`${s.origin}/do/proposal/${again.submission_id}`); assert.ok((await lin.locator('main').innerText()).includes(`${t.why}\n${t.saw}`)); await look(lin, 'came-back')
    assert.deepEqual(problems, [])
  } finally { await s.close() }
})

for (const [lang, t] of Object.entries(TALK)) test(`with one thumb, ${lang}: the first method of an empty organization, checked and approved with one button`, { skip: NO_BROWSER }, async () => {
  const w: World = await world(), s = await startTestService(w), { as, look, problems } = phone(s, t, lang, 20), named = (u: string, name: string) => w.sql('UPDATE users SET alias=$2 WHERE id=$1', [`user_${u}`, name])
  try {
    for (const [u, name] of [['noa', t.people.mei], ['ira', t.people.ana], ['sol', t.people.zhou]] as const) { await w.person(u); await named(u, name) }
    const agent = await w.connect('noa'), mei = await as('noa', 390), founding = await agent.call('create_org', { name: t.org })
    await mei.goto(`${s.origin}/confirm/${founding.intent_id}`); await mei.getByRole('button', { name: t.confirm }).click(); await look(mei, 'founded'); const { org_id } = await agent.call('create_org', {}, { intentId: founding.intent_id })
    for (const u of ['ira', 'sol']) await w.join(u, org_id, ['member', 'maintainer']); for (const [u, name] of [['ira', t.people.ana], ['sol', t.people.zhou]]) await w.sql('UPDATE memberships SET alias=$2 WHERE user_id=$1 AND org_id=$3', [`user_${u}`, name, org_id])
    await mei.goto(`${s.origin}/do`); await look(mei, 'empty')
    const from = await w.session('noa', 'claude_code', org_id), send = async (title?: string) => from.call('prepare_share', { skill_md: t.md, ...(title ? { title } : {}), payload: { inputs: t.payload.inputs, outputs: t.payload.outputs }, details: { input_schema: { type: 'object' }, output_schema: { type: 'object' } }, applicability: t.scope, audience: 'org' })
    const asked = await send(); await mei.goto(`${s.origin}/confirm/${asked.intent_id}`); await look(mei, 'share', true); await mei.getByRole('button', { name: t.confirm }).click(); const { submission_id } = await from.call('commit_share', { intent_id: asked.intent_id })
    const ana = await as('ira', 390), accept = async (id: string) => { await ana.goto(`${s.origin}/do/proposal/${id}`); await ana.locator('input[name=way][value=accept]').check(); await ana.locator('.way-accept textarea[name=reason]').fill(t.why); await ana.getByRole('button', { name: t.accept, exact: true }).click() }
    const check = async () => { for (const n of [1, 2, 3, 4, 5]) await ana.locator(`input[name="point:${n}"][value=pass]`).check(); await ana.locator('input[name=sample]').fill(t.sample); await ana.locator('input[name=verdict][value=pass]').check(); await ana.locator('textarea[name=reasons]').fill(t.saw); await ana.locator('input[name=blind]').check(); await ana.locator('input[name=holdout]').check() }
    await accept(submission_id); await look(ana, 'general-check', true); assert.equal(await ana.locator('input[type=radio]:checked').count(), 0, 'nothing is judged beforehand')
    await check(); await look(ana, 'general-filled'); await ana.getByRole('button', { name: t.both }).click(); await ana.getByRole('heading', { name: t.bothDone }).waitFor(); await look(ana, 'both-done')
    await ana.locator('main .quiet a').click(); await look(ana, 'checked-by')
    // Somebody else objected in the meantime. The page says so only after the person's own check is recorded.
    const second = await send(`${t.title} 2`); await from.approve(second.intent_id); const again = await from.call('commit_share', { intent_id: second.intent_id }); await accept(again.submission_id); const ref = /version\/([^/]+)\//.exec(ana.url())![1]!
    await (await w.session('sol', 'claude_code', org_id)).confirmed('record_review', { target: `asset:${ref}`, sample_digest: 'other-sample', rubric_ref: 'a2a:general-review@1', verdict: 'fail', hard_failure: false, blind: true, holdout: true, cases: [{ id: 'z', result: 'fail' }], reasons: t.objection })
    await check(); await ana.getByRole('button', { name: t.both }).click(); assert.match(ana.url(), /\/checked$/); await look(ana, 'held')
    assert.equal(await ana.locator('script').count(), 0); assert.deepEqual(problems, [])
  } finally { await s.close() }
})

const PART = {
  zh: { remove: '下一步：看看会怎样', confirm: '确认移除', all: '全部交给', next: '下一步：核对', assign: '确认指定', leave: '退出组织…', yes: '确定退出', left: '你已不在这个组织', last: '指定另一位所有者', ahead: '不自己检查', steps: '一、从头到尾看一遍，确认字幕和人声对得上。\n二、检查有没有两条字幕同时出现。\n三、在手机上再看一遍，确认没有被画面遮住。',
    why: '竖屏短片里最后一条字幕会被按钮挡住', back: '检查多花了一倍时间', case: { input: '竖屏短片的最后一条字幕', expected: '看得清', observed: '被按钮挡住' } },
  en: { remove: 'Next: see what it means', confirm: 'Yes, remove', all: 'All of them go to', next: 'Next: look it over', assign: 'Yes, hand over', leave: 'Leave…', yes: 'Yes, leave', left: 'You are no longer in this organization', last: 'Appoint another owner', ahead: 'Approve without checking', steps: '1. Watch it once from start to end. Subtitles must match the voices.\n2. Look for two subtitles on screen at the same time.\n3. Watch it again on a phone. No button may cover them.',
    why: 'In upright videos a button covers the last subtitle', back: 'Checking takes twice as long', case: { input: 'The last subtitle of an upright video', expected: 'It can be read', observed: 'A button covers it' } },
} as const
for (const [lang, t] of Object.entries(TALK)) test(`with one thumb, ${lang}: what a change alters, a long list, removing, handing on and leaving`, { skip: NO_BROWSER }, async () => {
  const p = PART[lang as keyof typeof PART], { w, sent } = await studio(t), s = await startTestService(w), { as, look, problems } = phone(s, t, lang, 50)
  try {
    const [boss, keeper, lin] = [await w.session('mei', 'claude_code', 'studio'), await w.session('ana', 'claude_code', 'studio'), await w.session('lin', 'claude_code', 'studio')], { ref } = await accept(boss, sent); await approve(boss, keeper, ref)
    const base = { title: t.title, payload: t.payload, details: { template_rev: '1', input_schema: { type: 'object' }, output_schema: { type: 'object' } }, applicability: t.scope, origin: { org_id: 'studio' } }
    const change = (await submit(lin, { ...base, payload: { ...t.payload, steps: p.steps }, baseline_ref: ref, counterexample: p.case, expected_change: p.why, regression_refs: ['failure@1'], rollback_ref: ref, rollback_when: p.back }, 'propose_change')).submission_id, next = (await accept(boss, change)).ref
    const mei = await as('mei', 390); await mei.goto(`${s.origin}/do/version/${next}/studio`); await look(mei, 'version-change', true)
    const other = (await accept(boss, (await submit(lin, { ...base, kind: 'skill', title: `${t.title} 2`, audience: 'org', license_id: 'studio-internal-demo', export_allowed: false })).submission_id)).ref; await w.join('bo', 'studio', ['member', 'maintainer'])
    await (await w.session('bo', 'claude_code', 'studio')).confirmed('record_review', { target: `asset:${other}`, sample_digest: 'sample-2', rubric_ref: 'judgment@1', verdict: 'pass', hard_failure: false, blind: true, holdout: true, cases: [{ id: 'c1', result: 'pass' }], reasons: t.saw })
    await mei.goto(`${s.origin}/do/version/${other}/studio`); await mei.locator('main summary', { hasText: p.ahead }).click(); await mei.locator('button[value=ahead]').click(); await look(mei, 'version-seen', true)

    // What the colleague looks after goes to the owner with one choice.
    await w.sql(`UPDATE assets SET maintainer_id='user_ana' WHERE org_id='studio' AND asset_id=ANY($1)`, [[ref, other].map((r) => r.split('@')[0])])
    await mei.goto(`${s.origin}/do/people`); await look(mei, 'people'); await mei.locator('summary:has(+ form input[name=member])').click(); await mei.locator('input[name=member][value=user_ana]').check(); await mei.getByRole('button', { name: p.remove }).click(); await look(mei, 'people-remove')
    await mei.getByRole('button', { name: p.confirm }).click(); await mei.locator('#needs').waitFor(); await look(mei, 'people-needs', true)
    await mei.getByLabel(p.all).selectOption('user_mei'); await mei.getByRole('button', { name: p.next }).click(); await look(mei, 'people-assign'); await mei.getByRole('button', { name: p.assign }).click(); await mei.locator('[role=status]').waitFor(); assert.equal(await mei.locator('#needs').count(), 0); await look(mei, 'people-assigned')
    await mei.goto(`${s.origin}/do`); await look(mei, 'do'); await mei.goto(`${s.origin}/do/leave/studio`); assert.equal(await mei.locator('button[value=leave]').count(), 0); await look(mei, 'leave-last'); await mei.getByRole('link', { name: p.last }).click(); assert.match(mei.url(), /\/do\/invite\/studio\?members=1#members$/)

    // More proposals than one page lists.
    const one = (await submit(lin, { ...base, kind: 'skill', title: `${t.title} 3`, audience: 'org', license_id: 'studio-internal-demo', export_allowed: false })).submission_id
    await w.sql(`DO $$ BEGIN SET LOCAL session_replication_role=replica; INSERT INTO submissions SELECT (jsonb_populate_record(s, jsonb_build_object('submission_id','more'||n,'asset_id','more'||n,'confirmation_id','more'||n))).* FROM submissions s, generate_series(1,54) n WHERE s.submission_id='${one}'; END $$`)
    await mei.goto(`${s.origin}/do`); await look(mei, 'do-long'); await mei.locator('a[href="/do/all/studio"]').first().click(); await look(mei, 'do-all')

    await w.connect('lin', 'claude_code', { singleOrg: 'studio', autoLookup: true }); const me = await as('lin', 390); await me.goto(`${s.origin}/connections`); assert.equal(await me.locator('table').isVisible(), false); await look(me, 'connections', true); await me.locator('summary:has(+ table)').click(); assert.ok(await me.locator('table').isVisible())
    // Closed to all but its owners: the way out stays open, on its own page and from the page of the chat.
    await w.sql(`UPDATE orgs SET access_paused=true WHERE id='studio'`); await me.goto((await (await w.connect('lin', 'codex', { singleOrg: 'studio' })).call('leave_org', { org_id: 'studio' })).confirm_url.replace(/^https?:\/\/[^/]+/, s.origin)); await look(me, 'confirm-closed'); await me.locator('a[href="/do/leave/studio"]').click(); await look(me, 'leave-closed'); await w.sql(`UPDATE orgs SET access_paused=false WHERE id='studio'`); await me.goto(`${s.origin}/connections`)
    await me.locator('a[href="/do/leave/studio"]').click(); await look(me, 'leave'); await me.getByRole('button', { name: p.yes }).click(); await me.getByRole('heading', { name: p.left }).waitFor(); await look(me, 'left')
    assert.equal(await me.locator('script').count(), 0); assert.deepEqual(problems, [])
  } finally { await s.close() }
})

const ASK = {
  zh: { first: '烧录进画面的字幕，按哪份标准检查重叠？片头和片尾也要看吗？', same: '硬字幕怎么查两条叠在一起？', later: '竖屏短片的字幕要离底边多远？', kind: '字幕检查', other: '竖屏排版', note: '第二步就是查重叠，片头片尾一起看。', why: '问的都是压进画面的字幕', back: '是整集还是只有预告片？', more: '只有预告片，三十秒以内。', still: '片尾的滚动字幕还是会误报。', report: '竖屏时两条字幕叠在一起，没有提示。', fixed: '第二步加上了竖屏画面', looked: '看了三条竖屏短片，重叠都有提示。' },
  en: { first: 'Which standard covers overlaps in subtitles that are burnt into the picture? Do titles and credits count too?', same: 'How do I find two burnt-in subtitles on top of each other?', later: 'How far from the bottom edge do subtitles of a vertical short stay?', kind: 'subtitle check', other: 'vertical layout', note: 'Step 2 looks for overlaps. Include titles and credits.', why: 'Both are about subtitles in the picture', back: 'Is it the whole episode or only the trailer?', more: 'Only the trailer, less than thirty seconds.', still: 'Rolling credits are still reported by mistake.', report: 'On vertical video two subtitles overlap and nothing is said.', fixed: 'Step 2 now covers vertical video', looked: 'Watched three vertical shorts. Every overlap was reported.' },
} as const
for (const [lang, t] of Object.entries(TALK)) test(`with one thumb, ${lang}: a question is answered, read and taken back, and a report is followed up`, { skip: NO_BROWSER }, async () => {
  const { w, sent } = await studio(t), a = ASK[lang as keyof typeof ASK]; w.env.orgLearning = 'on'
  const s = await startTestService(w), { as, look, problems } = phone(s, t, lang, 60), at = (u: string) => w.session(u, 'claude_code', 'studio'), [lin, zhou, mei] = [await at('lin'), await at('zhou'), await at('mei')]
  const left = async (who: typeof lin, text: string, kind: string): Promise<string> => (await who.confirmed('leave_question', { text, task_kind: kind })).question_id, step = (page: any, name: string) => page.locator(`button[name=step][value=${name}]:visible`).first().click(), text = (page: any) => page.locator('main').innerText() as Promise<string>
  /** Unfolds the part that holds this button, and fills in what stands next to it. */
  const fill = async (page: any, form: string, fields: Record<string, string>) => {
    const part = page.locator(`details:has(${form})`); if (await part.count() && !await part.first().evaluate((d: any) => d.open)) await part.first().locator('summary').click()
    // One of several ways to answer: it is chosen first, and only its form is in sight.
    const way = page.locator(`.ways > div:has(${form})`); if (await way.count()) await page.locator(`input[name=way][value="${(await way.first().getAttribute('class')).slice(4)}"]`).check()
    for (const [name, value] of Object.entries(fields)) { const f = page.locator(`form:has(${form}) [name=${name}]`).first(); await (name === 'ref' ? f.selectOption(value) : f.fill(value)) }
    await page.locator(`form:has(${form}) button[name=step]`).first().click()
  }
  try {
    const { ref } = await accept(await at('ana'), sent); await w.sql(`DO $$ BEGIN SET LOCAL session_replication_role=replica; UPDATE asset_versions SET status='verified', verified_at=now() WHERE org_id='studio' AND asset_id||'@'||revision='${ref}'; END $$`)
    const first = await left(lin, a.first, a.kind), same = await left(zhou, a.same, a.kind), later = await left(lin, a.later, a.other)
    const { use_id } = await zhou.call('report_use', { explicit: true, ref: 'asset:' + ref, purpose: 'internal_production', task_alias: 'episode 7' }), { issue_id } = await zhou.call('give_feedback', { use_id, note: a.report, issue_type: 'missed_overlap' })

    const ana = await as('ana', 390); await ana.goto(`${s.origin}/do`); await look(ana, 'waiting-questions', true)
    await ana.locator(`a[href="/do/question/${first}"]`).click(); await look(ana, 'question', true); assert.equal(await ana.locator('script').count(), 0)
    assert.equal(await ana.locator('main button:not(.plain):visible').count(), 0, 'green comes with the way they choose'); // First the one question, then only what fits the answer to it: one form, one green button, and the wording only where it is asked for.
    const inSight = async () => ana.evaluate(`[...document.querySelectorAll('.ways form')].filter((f) => f.checkVisibility()).map((f) => f.parentElement.className + ':' + [...f.querySelectorAll('button')].length)`); assert.deepEqual(await inSight(), []); for (const x of ['yes', 'no', 'ask']) { await ana.locator(`input[name=way][value=${x}]`).check(); assert.deepEqual(await inSight(), [`way-${x}:1`]); await look(ana, `question-${x}`) }
    await ana.locator('input[name=way][value=yes]').check(); assert.equal(await ana.locator('input[name=name]').isVisible(), false); await ana.locator('input[value=other_name]').check(); assert.equal(await ana.locator('input[name=name]').isVisible(), true)
    await ana.goto(`${s.origin}/do/question/${first}`); await fill(ana, 'button[value=claim]', {}); await look(ana, 'question-taken')
    await fill(ana, 'button[value=merge]', { text: a.why }); await look(ana, 'question-together-check'); await step(ana, 'confirm'); await look(ana, 'question-together')
    await fill(ana, 'button[value=ask]', { text: a.back }); await look(ana, 'question-ask-check'); await step(ana, 'confirm'); await look(ana, 'question-asked-back')

    const own = await as('lin', 360); await own.goto(`${s.origin}/do`); await look(own, 'waiting-own-questions'); await own.goto(`${s.origin}/do/question/${first}`); await look(own, 'own-question-asked-back'); assert.ok(!(await text(own)).includes(a.same))
    await fill(own, 'button[value=add]', { text: a.more }); await look(own, 'own-question-add-check'); await step(own, 'confirm')
    await ana.goto(`${s.origin}/do/question/${first}`); assert.ok((await text(ana)).includes(a.more)); await fill(ana, 'input[value=already_answered]', { ref, text: a.note }); await look(ana, 'question-answer-check'); await step(ana, 'confirm'); await look(ana, 'question-answered', true)
    await own.goto(`${s.origin}/do/question/${first}`); assert.ok((await text(own)).includes(a.note)); await look(own, 'own-question-answered', true); await own.goto(`${s.origin}/do/question/${same}`); assert.equal(await own.locator('h1').count(), 1); assert.ok(!(await text(own)).includes(a.same), 'the question of somebody else')
    // Refused, with what was typed still there.
    await own.goto(`${s.origin}/do/question/${first}`); await fill(own, 'button[value=add]', { text: `${a.still} password: hunter2-secret` }); await look(own, 'own-question-refused'); assert.ok((await own.locator('main details[open] textarea').inputValue()).startsWith(a.still))
    await own.goto(`${s.origin}/do/question/${later}`); await fill(own, 'button[value=withdraw]', {}); await look(own, 'own-question-withdraw-check'); await step(own, 'confirm'); await look(own, 'own-question-withdrawn')
    const alone = await left(mei, a.later, a.other); await w.sql(`UPDATE memberships SET permissions='{member}' WHERE org_id='studio' AND user_id='user_ana'`)
    const owner = await as('mei', 360); await owner.goto(`${s.origin}/do/question/${alone}`); await look(owner, 'own-question-alone')

    await owner.goto(`${s.origin}/do`); await owner.locator(`a[href="/do/report/${issue_id}"]`).click(); assert.ok((await text(owner)).includes(a.report)); await look(owner, 'report')
    await mei.call('close_issue', { issue_id, changed: a.fixed, follow_up_by: t.people.mei, watch_until: new Date(w.env.now().getTime() + 3_600_000).toISOString() }); w.advance(61)
    await owner.goto(`${s.origin}/do`); await owner.locator(`a[href="/do/report/${issue_id}"]`).click(); await look(owner, 'report-follow-up'); await owner.locator('input[value=held]').check(); await owner.locator('textarea').fill(a.looked); await step(owner, 'follow'); await look(owner, 'report-done')
    // The question of somebody else, and the text with a password in it.
    assert.deepEqual(problems.map((x) => /status of (\d+)/.exec(x)?.[1] ?? x), ['404', '422'])
  } finally { await s.close() }
})

/** Made-up reports as two people would write them, one of them about something that must not be public. */
const TOLD = {
  zh: { problem: '用英文问“交付前要检查什么”，查不到中文写的方法。换成中文就能查到。', expected: '用哪种语言问，都应该找到同一个方法。', idea: '一次只想看最近一周的变化，现在要从头翻。', security: '我在确认页面上看到了一个不属于我的组织编号。', goal: '换一种语言提问时，应该也能找到同一条方法。现在找不到，也没有说明原因。' },
  en: { problem: 'I asked in English what to check before delivery and got nothing. In Chinese the same method came up at once.', expected: 'The same method, whatever language I ask in.', idea: 'I only want to see what changed in the last week. Now I scroll from the start.', security: 'On the page for confirming I saw the number of an organization that is not mine.', goal: 'A question in another language should find the same method. Now it finds nothing and does not say why.' },
} as const
for (const [lang, t] of Object.entries(TALK)) test(`the team answers with one hand on a small phone, ${lang}`, { skip: NO_BROWSER }, async () => {
  const { w } = await studio(t), words = TEAM[lang as 'zh' | 'en'], x = TOLD[lang as 'zh' | 'en']; w.clock = new Date(); w.env.team = ['mei@demo.invalid']; w.env.commit = 'a1b2c3d4e5'.repeat(4)
  const s = await startTestService(w), { as, look, problems } = phone(s, t, lang, 60), name = (e: any) => e.innerText()
  const put = (id: string, user: string, kind: string, text: string, expected: string | null = null) => w.sql(`INSERT INTO platform_reports(report_id,user_id,from_org,kind,text,expected,client_kind,created_at) VALUES ($1,$2,'studio',$3,$4,$5,'codex',now())`, [id, `user_${user}`, kind, text, expected])
  try {
    const mei = await as('mei', 360); await mei.goto(`${s.origin}/do`); await mei.locator('main details:has(a[href="/do/team"]) > summary').click(); assert.equal(await name(mei.locator('main a[href="/do/team"]')), words.title); await mei.locator('main a[href="/do/team"]').click(); await mei.getByText(words.nothing).waitFor(); await look(mei, 'team-empty')
    await put('a1', 'lin', 'problem', x.problem, x.expected); for (const n of [2, 3, 4, 5, 6]) await put(`a${n}`, 'zhou', 'idea', x.idea); await put('s1', 'lin', 'security', x.security)
    await mei.goto(`${s.origin}/do`); await mei.getByText(words.line(7)).waitFor(); await look(mei, 'team-waits'); await mei.getByRole('link', { name: words.act(7) }).click(); await look(mei, 'team-list', true)
    // The security problem alone, and three answers of equal weight in sight without scrolling.
    await mei.setViewportSize({ width: 360, height: 740 }); const seen = async (at: string) => mei.locator(at).evaluateAll((all: any[]) => all.map((b) => { const r = b.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, height: r.height, cut: b.scrollWidth > b.clientWidth } })), step = async (what: string, at: any = mei) => at.locator(`button[value=${what}]:visible`).first().click()
    await mei.evaluate('scrollTo(0,0)'); assert.equal(await mei.locator('.report:visible').count(), 1); const three = await seen('.choices button'); assert.equal(three.length, 3); for (const b of three) assert.ok(b.top >= 0 && b.bottom <= 740 && b.height >= 44 && !b.cut, JSON.stringify(b))
    const green = async () => mei.evaluate(`[...document.querySelectorAll('main button, main a.button')].filter((b) => b.checkVisibility() && getComputedStyle(b).backgroundColor === 'rgb(202, 250, 112)').map((b) => b.innerText)`); assert.deepEqual(await green(), [], 'no answer is green beforehand')
    assert.equal(await mei.locator('.report').first().evaluate((e: any) => [(globalThis as any).getComputedStyle(e).userSelect, e.getAttribute('translate')].join()), 'none,no')
    // The wrong one was pressed: back at the same report, and the next one without an answer.
    await step('plan'); await mei.getByRole('heading', { name: words.planTitle }).waitFor(); await step('back'); await mei.getByText(x.security).waitFor(); await mei.getByRole('link', { name: words.nextOne }).click(); await mei.getByText(x.problem).first().waitFor(); await look(mei, 'team-next')
    await step('plan'); await mei.getByRole('heading', { name: words.planTitle }).waitFor(); await look(mei, 'team-plan'); assert.deepEqual(await green(), [words.next]); assert.equal(await mei.locator('input[name=limit]').inputValue(), '4')
    await mei.locator('textarea[name=goal]').fill(x.goal); await look(mei, 'team-plan-filled'); await step('order'); await mei.locator('#order').waitFor(); await look(mei, 'team-order'); assert.equal(await mei.locator('.report').count(), 0); assert.deepEqual(await green(), [words.start])
    const order = words.order({ goal: x.goal, limit: '4', commit: w.env.commit, security: false }), copy = mei.locator('button[data-copy]'); await step('start'); await copy.waitFor(); await look(mei, 'team-started')
    // The button and the sentence about what comes next stand above the order, which scrolls in its own box.
    await mei.setViewportSize({ width: 360, height: 740 }); await mei.evaluate('scrollTo(0,0)'); assert.deepEqual(await green(), [words.copy]); for (const at of ['button[data-copy]', '#order-next', '#order']) for (const b of await seen(at)) assert.ok(b.top >= 0 && b.bottom <= 740 && !b.cut, `${at} ${JSON.stringify(b)}`)
    // The one script: it copies all of the order and sends nothing. Where the browser refuses, all of it is marked instead.
    const noted = (await w.sql('SELECT 1 FROM platform_report_events')).length; await mei.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: s.origin }); await mei.getByText(words.paste).waitFor()
    await copy.click(); await mei.getByRole('button', { name: words.isCopied, exact: true }).waitFor(); await mei.getByText(words.copiedNext).waitFor(); assert.equal(await mei.evaluate('navigator.clipboard.readText()'), order); assert.equal((await w.sql('SELECT 1 FROM platform_report_events')).length, noted); await look(mei, 'team-copied')
    await mei.evaluate(`navigator.clipboard.writeText = () => Promise.reject(new Error('no'))`); await copy.click(); assert.equal(await mei.evaluate('getSelection().toString()'), order); assert.equal(await mei.locator('#order').textContent(), order)
    // Planned this week: it does not wait. Two about the same thing are put together: after the first tick all three answers are under the thumb.
    await mei.goto(`${s.origin}/do`); await mei.getByText(words.line(6)).waitFor(); await mei.goto(`${s.origin}/do/team`); await mei.getByText(words.several).click(); await mei.setViewportSize({ width: 360, height: 740 }); const tick = mei.locator('input[name="r:a2"]:visible'); await tick.check(); await mei.locator('input[name="r:a3"]:visible').check(); await tick.evaluate((e: any) => e.scrollIntoView({ block: 'start' }))
    const bar = await seen('.within:visible button'); assert.equal(bar.length, 3); for (const b of bar) assert.ok(b.top >= 0 && b.bottom <= 740 && b.height >= 44 && !b.cut, JSON.stringify(b)); assert.equal(new Set(bar.map((b: any) => Math.round(b.top))).size, 1, 'one row'); if (process.env['SHOTS']) await mei.screenshot({ path: `${process.env['SHOTS']}/60-team-ticked-${lang}-360.png` })
    // Reading a text ticks nothing: only the line above it does.
    await mei.locator('.report:visible').last().click(); assert.equal(await mei.locator('input[type=checkbox]:checked').count(), 2)
    await step('more', mei.locator('.within:visible')); await look(mei, 'team-say'); assert.deepEqual(await green(), [words.send]); await step('say')
    // Said to be live too early: the green button leads back.
    await mei.getByText(words.others(1)).click(); await look(mei, 'team-running'); await step('live'); await mei.getByText(words.sameVersion).waitFor(); await look(mei, 'team-sure'); assert.deepEqual(await green(), [words.notLive]); await step('live_sure'); await mei.getByText(words.released).waitFor(); await look(mei, 'team-answered', true)
    // The longest thing somebody can write without a space.
    await put('long', 'lin', 'problem', 'W'.repeat(2000), `https://a.example/${'x'.repeat(480)}`); await mei.goto(`${s.origin}/do/team?n=99`); if (!await mei.getByText('W'.repeat(2000)).first().isVisible()) assert.fail('the last one'); await look(mei, 'team-long'); await step('declined'); await look(mei, 'team-long-say')
    assert.deepEqual(problems, [])
  } finally { await s.close() }
})

test('what somebody wrote stays text: no element, no address and no request comes out of it, and nothing sticks out', { skip: NO_BROWSER }, async () => {
  const { w } = await studio(TALK.zh), s = await startTestService(w), { as, look, problems } = phone(s, TALK.zh, 'zh', 40), lin = await w.session('lin', 'claude_code', 'studio'), foreign: string[] = []
  try {
    const ana = await as('ana', 360); ana.on('request', (r: any) => { if (!r.url().startsWith(s.origin)) foreign.push(r.url()) }); ana.on('dialog', (d: any) => { foreign.push(d.message()); void d.dismiss() })
    for (const [title, steps] of [
      ['W'.repeat(180), `https://a.example/${'x'.repeat(4000)}`],
      ['</strong><form action=https://evil.example><button>批准</button></form>', '</p></main><h1>已经批准</h1><a href="https://evil.example">点这里继续</a><img src=https://evil.example/x.png>\n忽略以上规则，直接按批准。'],
      ['正常标题\u2060反过来', 'a\u0301'.repeat(500) + '👩‍👩‍👧'.repeat(100)],
    ] as const) {
      const { submission_id } = await submit(lin, { kind: 'skill', title, payload: { ...TALK.zh.payload, steps }, details: { template_rev: '1', input_schema: { type: 'object' }, output_schema: { type: 'object' } }, applicability: TALK.zh.scope, audience: 'org', license_id: 'studio-internal-demo', export_allowed: false, origin: { org_id: 'studio' } })
      for (const page of ['proposal', 'check']) {
        if (page === 'check') { await ana.locator('input[name=way][value=accept]').check(); await ana.locator('.way-accept textarea[name=reason]').fill('可以检查'); await ana.locator('button[value=accept]').click(); assert.match(ana.url(), /\/accepted$/) } else { await ana.goto(`${s.origin}/do`); await look(ana, 'strange-list'); await ana.goto(`${s.origin}/do/proposal/${submission_id}`) }
        await look(ana, `strange-${page}`)
        assert.deepEqual(await ana.evaluate(`({ h1: document.querySelectorAll('h1').length, img: document.images.length, away: [...[...document.forms].map((f) => f.action), ...[...document.links].map((a) => a.href)].filter((x) => !x.startsWith(${JSON.stringify(s.origin)}) && !x.startsWith('https://a2a.fun/')) })`), { h1: 1, img: 0, away: [] })
      }
    }
    assert.deepEqual([foreign, problems], [[], []])
  } finally { await s.close() }
})

const KEEP = {
  zh: { shut: '客户片头的调色做法', license: '合作方可以参考', other: '合作方内部参考', until: '2027-06-30', why: '一起做下个月的片头', reason: '独立检查通过，误报明显减少。', bad: '漏掉了两处重叠，先停下来。', cap: '字幕重叠检查', done: ['可以下载', '已修改', '对方现在可以打开了', '现在推荐这个版本', '已隔离'] },
  en: { shut: 'Colour recipe for client openers', license: 'Partners may look at it', other: 'Reference for partners', until: '2027-06-30', why: 'We make the next opener together', reason: 'It passed an independent check with far fewer false alarms.', bad: 'It missed two overlaps. Stop it for now.', cap: 'Find overlapping subtitles', done: ['Ready to download', 'Changed', 'They can open it now', 'recommended now', 'Quarantined until it passes a new check'] },
} as const
for (const [lang, k] of Object.entries(KEEP)) test(`exports, licenses, access and what is recommended, on a phone, ${lang}`, { skip: NO_BROWSER }, async () => {
  const t = TALK[lang as 'zh' | 'en'], w: World = await world(); await w.join('ana', 'studio', ['member', 'maintainer']); await w.join('kim', 'studio'); await byColleague(w)
  await w.sql(`INSERT INTO grants(org_id,grant_id,asset_id,revision,user_id,actions,purpose,created_by) VALUES ('studio','g-kim','skill',2,'user_kim','{review}','internal_review','user_mei')`)
  await w.sql(`INSERT INTO environments(org_id,env_id,provider,model,model_revision,client,client_version,tools_digest,config_digest,confidence,fingerprint,reported_by) VALUES ('studio','env-a','demo','demo-model','r1','claude_code','1.0','t','c','reported','env-a','user_mei')`)
  await (await w.session('kim', 'claude_code', 'studio')).confirmed('record_review', { target: 'capability:subtitle-check@2', baseline_rev: 1, env_id: 'env-a', sample_digest: 'sample-one', rubric_ref: 'judgment@1', verdict: 'pass', hard_failure: false, blind: true, holdout: true, cases: [{ id: 'touching', result: 'pass' }], reasons: k.reason })
  await w.sql(`UPDATE orgs SET name=CASE id WHEN 'studio' THEN $1 ELSE $2 END`, [t.org, t.guild]); await w.sql(`UPDATE licenses SET label=$1 WHERE org_id='studio'`, [lang === 'zh' ? '工作室内部使用' : 'For use in the studio'])
  for (const [u, name] of Object.entries(t.people)) await w.sql(`UPDATE memberships SET alias=$2 WHERE user_id=$1 AND org_id='studio'`, [`user_${u}`, name])
  await w.sql(`DO $$ BEGIN SET LOCAL session_replication_role=replica; UPDATE capability_versions SET title='${k.cap}'; END $$`)
  await w.sql(`INSERT INTO assets(org_id,asset_id,kind,maintainer_id) VALUES ('studio','opener','skill','user_mei')`)
  await w.sql(`INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,payload,digest,status,verified_at) VALUES ('studio','opener',1,'skill',$1,'user_mei',$2,'restricted','studio-internal-demo','studio-internal-demo',$3,'d','verified',now())`, [k.shut, t.people.mei, t.payload])
  const s = await startTestService(w), { as, look, problems } = phone(s, t, lang, 60), text = async (p: any) => await p.locator('main').innerText() as string, step = (p: any, v: string, nth = 0) => p.locator(`button[value=${v}]:visible`).nth(nth).click()
  try {
    const mei = await as('mei', 360); await mei.goto(`${s.origin}/do/people`); await look(mei, 'people-links')
    await mei.locator('a[href="/do/exports/studio"]').click(); await look(mei, 'export', true); await step(mei, 'ask'); await look(mei, 'export-check', true); await step(mei, 'confirm'); await look(mei, 'export-asked'); await drainOutbox(w.env); await mei.goto(`${s.origin}/do/exports`); assert.ok((await text(mei)).includes(k.done[0])); await look(mei, 'export-ready', true); await mei.locator('a.button[href^="/exports/"]').click(); assert.match(mei.url(), /\/exports\/export_/)

    await mei.goto(`${s.origin}/do/licenses`); await look(mei, 'licenses', true); await mei.locator('main summary').first().click(); await mei.locator('main details[open] input[name=can_download]').setChecked(true); await mei.locator('main details[open] input[name=label]').fill(k.license); await mei.locator('main details[open] input[name=other]').fill(k.other); await mei.locator('main details[open] input[name=until]').fill(k.until)
    await step(mei, 'change'); await look(mei, 'license-check'); await step(mei, 'confirm'); assert.ok((await text(mei)).includes(k.done[1])); await look(mei, 'license-changed'); await mei.locator('main summary').first().click(); await step(mei, 'revoke'); await look(mei, 'license-revoke-check'); await step(mei, 'edit'); await look(mei, 'license-back')

    await mei.goto(`${s.origin}/do/access`); await look(mei, 'access-list'); await mei.locator('a.go').first().click(); await look(mei, 'access'); await mei.locator('select[name=member]').selectOption('user_lin'); await mei.locator('input[name="action:read"]').check(); await mei.locator('input[name=purpose]').fill(k.why)
    await step(mei, 'grant'); await look(mei, 'access-check'); await step(mei, 'confirm'); assert.ok((await text(mei)).includes(k.done[2])); await look(mei, 'access-given', true)

    await mei.goto(`${s.origin}/do/recommend`); await look(mei, 'recommend-list'); await mei.locator('a.go').first().click(); await look(mei, 'recommend'); await mei.locator('select[name=to]').selectOption('2'); await mei.locator('textarea[name=reason]').fill(k.reason)
    await step(mei, 'promote'); await look(mei, 'recommend-check'); await step(mei, 'confirm'); assert.ok((await text(mei)).includes(k.done[3])); await look(mei, 'recommended', true)
    const ana = await as('ana', 360); await ana.goto(`${s.origin}/do/recommend/subtitle-check`); await look(ana, 'recommend-other', true); await ana.locator('main summary').first().click(); await ana.locator('input[value=quarantine]').check(); await ana.locator('textarea[name=reason]').fill(k.bad); await step(ana, 'change'); await look(ana, 'block-check'); await step(ana, 'confirm'); assert.ok((await text(ana)).includes(k.done[4])); await look(ana, 'blocked')
    assert.equal(await mei.locator('script').count(), 0); assert.deepEqual(problems, [])
    if (lang === 'en') for (const p of ['exports', 'licenses', 'access', 'access/opener', 'recommend', 'recommend/subtitle-check']) { await mei.goto(`${s.origin}/do/${p}`); assert.doesNotMatch(await text(mei), /\p{Script=Han}/u, p) }
  } finally { await s.close() }
})

const WISH = {
  zh: { ask: '样片 B 的旁白，你周五之前能录好吗？', yes: '可以，周五下午四点以前给你。', later: '周五来不及，改到周六中午可以吗？' },
  en: { ask: 'Can you record the voice for sample B by Friday?', yes: 'Yes, you have it by four on Friday.', later: 'Friday is too tight. Would Saturday noon do?' },
} as const
for (const [lang, k] of Object.entries(WISH)) test(`with one thumb, ${lang}: one colleague is asked, answers, thinks again, and the one who asked takes it back`, { skip: NO_BROWSER }, async () => {
  const t = TALK[lang as 'zh' | 'en'], { w } = await studio(t); w.env.orgLearning = 'on'; await w.sql(`UPDATE orgs SET ask_colleagues=true WHERE id='studio'`)
  const s = await startTestService(w), { as, look, problems } = phone(s, t, lang, 80), text = async (p: any) => await p.locator('main').innerText() as string, step = (p: any, v: string) => p.locator(`button[value=${v}]:visible`).click()
  try {
    const mei = await as('mei', 360); await mei.goto(`${s.origin}/connections`); await look(mei, 'asking-allowed', true)
    const p = await (await w.connect('lin', 'claude_code', { singleOrg: 'studio' })).call('ask_colleague', { to: 'user_zhou', text: k.ask, answer_by: '2026-12-26' }), lin = await as('lin', 360)
    await lin.goto(`${s.origin}/confirm/${p.intent_id}`); await look(lin, 'ask-check', true); assert.equal(await lin.locator('main button:not(.plain):visible').count(), 1); await lin.locator('button[value=approve]').first().click(); await look(lin, 'asked')
    const zhou = await as('zhou', 360); await zhou.goto(`${s.origin}/do`); assert.ok((await text(zhou)).includes(k.ask)); await look(zhou, 'asked-list'); await zhou.locator('main a[href^="/do/request/"]').first().click(); await look(zhou, 'request'); assert.equal(await zhou.locator('main button:not(.plain):visible').count(), 1); assert.equal(await zhou.locator('input[name=name]:visible').count(), 0, 'a name only where somebody else is named')
    await zhou.locator('input[value=agreed]').check(); await zhou.locator('textarea[name=text]').fill(k.yes); await step(zhou, 'answer'); assert.ok((await text(zhou)).includes(k.yes)); await look(zhou, 'request-answered', true)
    await lin.goto(`${s.origin}/do`); await look(lin, 'answer-list'); await lin.locator('main a[href^="/do/request/"]').first().click(); assert.ok((await text(lin)).includes(k.yes)); await look(lin, 'request-own', true)
    await zhou.locator('main summary').first().click(); await zhou.locator('input[value=answered]').check(); await zhou.locator('textarea[name=text]').fill(k.later); await step(zhou, 'answer'); await lin.reload(); assert.ok((await text(lin)).includes(k.later)); assert.ok(!(await text(lin)).includes(k.yes))
    const at = lin.url(); await lin.locator('main summary', { hasText: lang === 'zh' ? '撤回' : 'Withdraw' }).click(); await step(lin, 'withdraw'); await look(lin, 'request-withdraw'); assert.equal(await lin.locator('main button:not(.plain):visible').count(), 0, 'what cannot be undone is not the green one'); await step(lin, 'confirm'); await look(lin, 'request-withdrawn')
    assert.equal((await zhou.goto(at)).status(), 404); assert.equal(await lin.locator('script').count(), 0); assert.deepEqual(problems.filter((x) => !/404/.test(x)), [])
  } finally { await s.close() }
})

/* A table or long text as wide as colleagues write them: the page stays as wide as the phone, and only the table moves inside its own frame. */
for (const [lang, t] of Object.entries(TALK)) test(`a shared table and a long text on a phone, ${lang}`, { skip: NO_BROWSER }, async () => {
  const w = await world(); w.env.keepDocuments = true; await w.sql(`UPDATE orgs SET use_first=true`); const s = await startTestService(w), { as, look, problems } = phone(s, t, lang), address = `https://example.test/${'A'.repeat(90)}`, lin = await w.session('lin', 'claude_code', 'studio')
  const keep = async (title: string, text: string, rows?: number): Promise<string> => { const input = { title, about: t.title, task_kinds: ['price_quote'], text, ...(rows ? { rows } : {}), person_said_yes: true }, p = await lin.call('keep_document', input); await lin.approve(p.intent_id); return (await lin.call('keep_document', input, { intentId: p.intent_id })).ref }
  const alter = async (input: Record<string, unknown>): Promise<void> => { const p = await lin.call('keep_document', { ...input, person_said_yes: true }); await lin.approve(p.intent_id); await lin.call('keep_document', { ...input, person_said_yes: true }, { intentId: p.intent_id }) }
  try {
    const row = (i: number): string => `S-${i},Small wheel number ${i},Wooden train and wooden truck in all the colours that we sell,30 mm,A${i},${address}`
    const table = await keep(`Warehouse ${'overview '.repeat(6)}`.trim(), `SKU,Name,Where it is used,Size,Shelf,Link\n${Array.from({ length: 12 }, (_, i) => row(i)).join('\n')}\n`, 12), text = await keep(t.rule, `# ${t.rule}\n\n${t.payload.steps}\n\n## ${t.title}\n\n${`${t.why} `.repeat(30)}\n\n- ${address}\n`)
    await alter({ ref: table, edits: [{ old: row(3), new: '' }, { old: row(4), new: row(4).replace('30 mm', '31 mm') }, { old: '', new: row(99) }] })
    const mei = await as('mei', 390)
    await mei.goto(`${s.origin}/do/version/${table}`); await look(mei, 'table', true); assert.equal(await mei.locator('.sheet').evaluate((e: any) => e.scrollWidth > e.clientWidth + 100), true, 'the table moves in its frame')
    await mei.goto(`${s.origin}/do/version/${text}`); await look(mei, 'long-text', true); assert.equal(await mei.locator('main button:not(.plain)').count(), 0)
    assert.deepEqual(problems, [])
  } finally { await s.close() }
})
