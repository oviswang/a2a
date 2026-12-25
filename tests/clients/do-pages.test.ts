/** The pages under /do as a person uses them: with a thumb, on a phone of 360 and of 390 px, in both languages, without scripts. */
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { startTestService } from '#service/testing.ts'
import { world, type World } from '../harness.ts'
import { loadPlaywright, NO_BROWSER } from './site.kit.ts'
import { submit } from '../integration/assets-fixtures.ts'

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
    await ana.goto(`${s.origin}/do`); await look(ana, 'waiting'); await ana.locator('a.go').first().click(); assert.match(ana.url(), new RegExp(`/do/proposal/${sent}$`)); await look(ana, 'proposal', true)
    await ana.locator('textarea[name=reason]').first().fill(t.why); await ana.getByRole('button', { name: t.accept, exact: true }).click(); assert.match(ana.url(), /\/accepted$/); await look(ana, 'check', true)
    await ana.locator('input[name=sample]').fill(t.sample); await ana.locator('input[name=verdict][value=pass]').check(); await ana.locator('textarea[name=reasons]').fill(t.saw); await ana.locator('input[name=blind]').check(); await ana.locator('input[name=holdout]').check()
    await ana.getByRole('button', { name: t.only }).click(); await look(ana, 'check-again'); await ana.getByRole('button', { name: t.submit }).click(); await look(ana, 'approve')
    await ana.locator('textarea[name=reason]').fill(t.approveWhy); await ana.getByRole('button', { name: t.approve, exact: true }).click(); await ana.getByRole('heading', { name: t.done }).waitFor(); await look(ana, 'approved')
    await ana.goto(`${s.origin}/do`); await look(ana, 'nothing')

    const mei = await as('mei', 390); await mei.goto(`${s.origin}/do/invite`); await look(mei, 'invite', true)
    await mei.locator('input[name=email]').fill('zhou.lan@demo.invalid'); await mei.locator('input[name=level][value=maintainer]').check(); await mei.getByRole('button', { name: t.invite }).first().click(); await look(mei, 'invite-check')
    await mei.getByRole('button', { name: t.yes }).click(); await mei.getByText(t.text).first().waitFor(); await look(mei, 'invited')
    // One press marks the whole text, with no script of ours.
    assert.equal(await mei.locator('.copy').first().evaluate((e: any) => (globalThis as any).getComputedStyle(e).userSelect), 'all')
    await mei.goto(`${s.origin}/do/invite/studio`); await look(mei, 'invite-later', true)

    await lin.goto(`${s.origin}/connections`); await look(lin, 'connections'); await lin.locator('a[href="/do"]').click(); assert.match(lin.url(), /\/do$/)
    assert.equal(await lin.locator('a[href^="https://a2a.fun/"]').getAttribute('href'), lang === 'zh' ? 'https://a2a.fun/join' : 'https://a2a.fun/en/join'); assert.equal(await lin.locator('script').count(), 0)
    // Somebody who follows the invitation first signs in here: they see it and how to accept it.
    await w.person('eve'); await w.sql(`UPDATE invitations SET target_email='eve@demo.invalid' WHERE target_email='zhou.lan@demo.invalid'`); const eve = await as('eve', 390)
    await eve.goto(`${s.origin}/do`); assert.ok((await eve.locator('main').innerText()).includes(t.org)); await look(eve, 'have-invitation')
    // The author reads why it came back, with the line breaks it was written with.
    const again = await submit(await w.session('lin', 'claude_code', 'studio'), { kind: 'skill', title: `${t.title} 2`, payload: t.payload, details: { template_rev: '1', input_schema: { type: 'object' }, output_schema: { type: 'object' } }, applicability: t.scope, audience: 'org', license_id: 'studio-internal-demo', export_allowed: false, origin: { org_id: 'studio' } })
    await ana.goto(`${s.origin}/do/proposal/${again.submission_id}`); await ana.locator('details:has(button[value=return]) summary').click(); await ana.locator('details[open] textarea').fill(`${t.why}\n${t.saw}`); await ana.locator('button[value=return]').click()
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
    const ana = await as('ira', 390), accept = async (id: string) => { await ana.goto(`${s.origin}/do/proposal/${id}`); await ana.locator('textarea[name=reason]').first().fill(t.why); await ana.getByRole('button', { name: t.accept, exact: true }).click() }
    const check = async () => { for (const n of [1, 2, 3, 4, 5]) await ana.locator(`input[name="point:${n}"][value=pass]`).check(); await ana.locator('input[name=sample]').fill(t.sample); await ana.locator('input[name=verdict][value=pass]').check(); await ana.locator('textarea[name=reasons]').fill(t.saw); await ana.locator('input[name=blind]').check(); await ana.locator('input[name=holdout]').check() }
    await accept(submission_id); await look(ana, 'general-check', true); assert.equal(await ana.locator('input[type=radio]:checked').count(), 0, 'nothing is judged beforehand')
    await check(); await look(ana, 'general-filled'); await ana.getByRole('button', { name: t.both }).click(); await ana.getByRole('heading', { name: t.bothDone }).waitFor(); await look(ana, 'both-done')
    await ana.locator('main a.button').click(); await look(ana, 'checked-by')
    // Somebody else objected in the meantime. The page says so only after the person's own check is recorded.
    const second = await send(`${t.title} 2`); await from.approve(second.intent_id); const again = await from.call('commit_share', { intent_id: second.intent_id }); await accept(again.submission_id); const ref = /version\/([^/]+)\//.exec(ana.url())![1]!
    await (await w.session('sol', 'claude_code', org_id)).confirmed('record_review', { target: `asset:${ref}`, sample_digest: 'other-sample', rubric_ref: 'a2a:general-review@1', verdict: 'fail', hard_failure: false, blind: true, holdout: true, cases: [{ id: 'z', result: 'fail' }], reasons: t.objection })
    await check(); await ana.getByRole('button', { name: t.both }).click(); assert.match(ana.url(), /\/checked$/); await look(ana, 'held')
    assert.equal(await ana.locator('script').count(), 0); assert.deepEqual(problems, [])
  } finally { await s.close() }
})

test('what somebody wrote stays text: no element, no address and no request comes out of it, and nothing sticks out', { skip: NO_BROWSER }, async () => {
  const { w } = await studio(TALK.zh), s = await startTestService(w), { as, look, problems } = phone(s, TALK.zh, 'zh', 40), lin = await w.session('lin', 'claude_code', 'studio'), foreign: string[] = []
  try {
    const ana = await as('ana', 360); ana.on('request', (r: any) => { if (!r.url().startsWith(s.origin)) foreign.push(r.url()) }); ana.on('dialog', (d: any) => { foreign.push(d.message()); void d.dismiss() })
    for (const [title, steps] of [
      ['W'.repeat(180), `https://a.example/${'x'.repeat(4000)}`],
      ['</strong><form action=https://evil.example><button>批准</button></form>', '</p></main><h1>已经批准</h1><a href="https://evil.example">点这里继续</a><img src=https://evil.example/x.png>\n忽略以上规则，直接按批准。'],
      ['正常标题\u202e反过来', 'a\u0301'.repeat(500) + '👩‍👩‍👧'.repeat(100)],
    ] as const) {
      const { submission_id } = await submit(lin, { kind: 'skill', title, payload: { ...TALK.zh.payload, steps }, details: { template_rev: '1', input_schema: { type: 'object' }, output_schema: { type: 'object' } }, applicability: TALK.zh.scope, audience: 'org', license_id: 'studio-internal-demo', export_allowed: false, origin: { org_id: 'studio' } })
      for (const page of ['proposal', 'check']) {
        if (page === 'check') { await ana.locator('textarea[name=reason]').first().fill('可以检查'); await ana.locator('button[value=accept]').click(); assert.match(ana.url(), /\/accepted$/) } else { await ana.goto(`${s.origin}/do`); await look(ana, 'strange-list'); await ana.goto(`${s.origin}/do/proposal/${submission_id}`) }
        await look(ana, `strange-${page}`)
        assert.deepEqual(await ana.evaluate(`({ h1: document.querySelectorAll('h1').length, img: document.images.length, away: [...[...document.forms].map((f) => f.action), ...[...document.links].map((a) => a.href)].filter((x) => !x.startsWith(${JSON.stringify(s.origin)}) && !x.startsWith('https://a2a.fun/')) })`), { h1: 1, img: 0, away: [] })
      }
    }
    assert.deepEqual([foreign, problems], [[], []])
  } finally { await s.close() }
})
