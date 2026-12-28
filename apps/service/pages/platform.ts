/**
 * /do/platform: what somebody told the team of A2A.FUN, from all their organizations, and what became of it. Only they see it, also after they have left the organization.
 * Nothing is written here: that starts with the agent, and is confirmed on the page of confirm.ts. No scripts.
 */
import express, { type Response } from 'express'
import type { Env } from '#core/types.ts'
import { fail } from '#core/errors.ts'
import { answerReport, takeBackReport, viewReports, type State } from '#domain/platform.ts'
import { brief } from '#core/util.ts'
import { day, html, strong, theirs, type Html } from '../html.ts'
import { inLang, tagOf } from '../language.ts'
import type { WebSession } from '../login.ts'
import { e, z } from '../texts.ts'
import { pieces, type PageKit, type Tried } from './act.ts'
import { apart } from './row.ts'

type Report = Awaited<ReturnType<typeof viewReports>>[number]
const KIND: Record<string, readonly [zh: string, en: string]> = { problem: ['故障', 'Problem'], idea: ['想法', 'Idea'], security: ['安全问题', 'Security problem'] }
const STATE: Record<State, readonly [zh: string, en: string]> = {
  received: ['已收到，还没有答复', 'Received, no answer yet'], more_needed: ['还需要一个例子。请让你的智能体再说一次', 'Another example is needed. Please ask your agent to describe it once more'],
  example_sent: ['你已经补充了一个例子', 'You have sent another example'], planned: ['正在处理', 'Being worked on'], declined: ['这次不改', 'Will not be changed for now'], released: ['已上线。请新开一个对话，把当时没做成的事再试一次', 'It is live. Please start a new conversation and try again what did not work then'],
  works: ['你说已经好了', 'You said that it works now'], still_wrong: ['你说还是不对，已重新打开', 'You said that it is still not right, so it is open again'],
}
/** Whoever belongs to no organization has no agent that could send one. */
const ALONE = ['还需要一个例子。你现在不在任何组织里，加入一个组织以后才能发送', 'Another example is needed. You are not in any organization now, and can only send one after you join one'] as const
/** How a report stands, in one line. */
const stands = (res: Response, r: Report): string => { const t = inLang(res); return r.withdrawn ? t('已撤回，这里的文字已清除。备份里最多还保留 30 天。', 'Taken back, and the text here is erased. Backups can hold it for up to 30 days more.') : t(...(r.state === 'more_needed' && r.alone ? ALONE : STATE[r.state])) }

/** For /do: the way to the own reports, with the one that changed last, and before it one that waits for them: to be tried again, or for another example. Nothing for whoever never wrote one. */
export async function reportsLink(env: Env, res: Response, me: WebSession): Promise<Html | false> {
  const all = await viewReports(env, me.userId), at = (r: Report): number => (r.lines.at(-1)?.at ?? r.at).getTime(), theirTurn = (r: Report): number => Number(r.state === 'released' || r.state === 'more_needed')
  const last = all.filter((r) => !r.withdrawn).sort((a, b) => theirTurn(b) - theirTurn(a) || at(b) - at(a))[0]
  return !!all.length && html`<a class="go" href="/do/platform"><strong>${inLang(res)('我给 A2A.FUN 团队的反馈', 'What I told the A2A.FUN team')}</strong>${last && html`<small>${stands(res, last)}</small>`}</a>`
}
/** An owner says whether members may write from their organization. `feedback` null: no owner has said it yet, and until then they may. `back`: where the press was, for web.ts, which takes it. */
export function feedbackSwitch(res: Response, csrf: Html, org: { id: string; name: string | Html; feedback: boolean | null }, back: 'do' | 'connections'): Html {
  const t = inLang(res), name = strong(org.name, tagOf(res))
  return html`<form method="post" action="/connections">${csrf}<input type="hidden" name="org" value="${org.id}"><input type="hidden" name="back" value="${back}"><p>${org.feedback === false ? t(z`成员现在不能从 ${name} 向 A2A.FUN 团队反馈。`, e`Members of ${name} cannot write to the A2A.FUN team now.`)
    : t(z`成员可以从 ${name} 向 A2A.FUN 团队反馈。每一份都要本人先看过全文并确认。你的组织收不到这些文字。`, e`Members of ${name} can write to the A2A.FUN team. Each text needs their own yes after they have read all of it. Your organization does not get these texts.`)}</p>
    <div class="actions">${org.feedback !== true && html`<button class="plain" name="change" value="feedback_on">${t('允许', 'Allow it')}</button>`}${org.feedback !== false && html`<button class="plain" name="change" value="feedback_off">${t('不允许', 'Do not allow it')}</button>`}</div></form>`
}

export function platformPages(env: Env, kit: PageKit): express.Router {
  const r = express.Router(), { send, field, signedIn, posted, csrf } = kit, { facts, said, more, nav, notice, orAgain } = pieces(kit)
  const one = (res: Response, me: WebSession, x: Report, open: boolean): Html => {
    const t = inLang(res), tag = tagOf(res), gone = t('文字已清除', 'The text is erased'), button = (step: string, text: string, plain = false) => html`<button${plain && html` class="plain"`} name="step" value="${step}">${text}</button>`
    const form = (body: Html) => html`<form method="post" action="/do/platform">${csrf(me)}<input type="hidden" name="report" value="${x.id}">${body}</form>`
    const tries = x.canTry && html`${x.state !== 'works' && button('works', t('现在好了', 'It works now'))}${x.state !== 'still_wrong' && button('still_wrong', t('还是不对', 'Still not right'))}`
    return html`<details class="text"${open && html` open`}><summary><strong>${x.text === null ? gone : theirs(brief(x.text), tag)}</strong><small>${apart([day(x.at, tag), t(...KIND[x.kind]!), stands(res, x)], tag)}</small></summary>
      ${!x.withdrawn && html`<div class="preview"><p>${x.text === null ? gone : said(theirs(x.text, tag))}</p>${x.expected !== null && html`<p><strong>${t('应该怎样', 'What should have happened')}</strong><br>${said(theirs(x.expected, tag))}</p>`}</div>`}
      ${!!x.lines.length && facts(x.lines.map((l) => [day(l.at, tag), html`${t(...STATE[l.what])}${l.note !== null && html`<br><span class="muted">${t('团队的说明', 'What the team says')}</span><br>${said(theirs(l.note, tag))}`}`]))}
      ${tries && form(html`<div class="actions">${tries}</div>`)}
      ${!x.withdrawn && more(t('撤回这份反馈…', 'Take this feedback back…'), form(html`<p>${t('文字会全部清除，不能恢复。', 'The whole text is erased and cannot be restored.')}</p><div class="actions">${button('withdraw', t('撤回，清除文字', 'Take it back and erase the text'), true)}</div>`))}</details>`
  }
  async function page(res: Response, me: WebSession, tried?: Tried): Promise<void> {
    const all = await viewReports(env, me.userId), t = inLang(res), which = tried?.was('report')
    send(res, t('我给 A2A.FUN 团队的反馈', 'What I told the A2A.FUN team'), notice(res, tried, html`${all.length ? all.map((x) => one(res, me, x, x.id === which)) : html`<p>${t('你还没有给 A2A.FUN 团队写过反馈。', 'You have not told the A2A.FUN team anything yet.')}</p>`}${nav(res, me)}`))
  }
  r.get('/do/platform', signedIn((_req, res, me) => page(res, me)))
  r.post('/do/platform', ...posted((req, res, me) => orAgain(req, res, (tried) => page(res, me, tried), async () => {
    const id = field(req, 'report'), step = field(req, 'step')
    if (step === 'works' || step === 'still_wrong') await answerReport(env, me.userId, id, step)
    else if (step === 'withdraw') await takeBackReport(env, me.userId, id)
    else return fail('INVALID', '请选择要做什么。')
    res.redirect(303, '/do/platform')
  })))
  return r
}
