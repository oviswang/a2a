/**
 * The page behind an invitation, /do/join/<id>. The link names nothing, so it may be passed on: only the invited address sees what it is about, and somebody
 * else reads the same whether the invitation exists or not. Opened again, it says what is left to do, or that there is nothing. No scripts.
 */
import express, { type Response } from 'express'
import type { Env } from '#core/types.ts'
import { AppError, fail } from '#core/errors.ts'
import { JOIN_PAGE } from '#core/util.ts'
import { answerJoining, viewJoining, type Client } from '#domain/joining.ts'
import { LABEL } from '#ops/identity.ts'
import { html, when, type Html } from '../html.ts'
import { inLang, langOf } from '../language.ts'
import type { WebSession } from '../login.ts'
import { problem, say } from '../words.ts'
import type { PageKit } from './act.ts'

/** What the public join page asks about first, in its order (site/agents.json). A link with one of these opens it with the steps for that agent. */
export const AGENTS = [{ id: 'claude', name: 'Claude' }, { id: 'claude-code', name: 'Claude Code' }, { id: 'codex-cli', name: 'Codex' }, { id: 'chatgpt', name: 'ChatGPT' }, { id: 'muse', name: 'Muse Code' }, { id: 'opencode', name: 'OpenCode' }, { id: 'other', name: '' }]

export function joinPages(env: Env, { send, field, signedIn, posted, csrf, whoami, ways, client }: PageKit): express.Router {
  const r = express.Router()
  /** The one step that is left once somebody has joined. */
  const agents = (res: Response, title: string): Html => {
    const t = inLang(res)
    return html`<h2>${title}</h2><div class="actions">${AGENTS.map((a) => html`<a class="button plain" href="${t(JOIN_PAGE.zh, JOIN_PAGE.en)}#way-${a.id}">${a.name || t('其他智能体', 'Another agent')}</a>`)}</div>
      <p class="muted">${t('它在另一台设备上？在那台设备上再打开这个链接就可以。', 'Is it on another device? Open this link again there.')}</p>`
  }
  /** What to do with a client that is connected, but not to this organization. */
  const move = (res: Response, c: Client, org: string): string => {
    const t = inLang(res), name = client(res, c)
    if (c.uses === undefined) return t(`${name} 每次会话单独选择组织。新开会话时选「${org}」就可以。`, `${name} chooses an organization for each session. Choose "${org}" in a new one.`)
    return t(`${name} 现在${c.uses ? `固定使用「${c.uses}」` : '没有使用任何组织'}。要让它使用「${org}」，请在 ${name} 里断开 A2A.FUN 再连接，并在打开的页面上选「${org}」。`,
      `${name} ${c.uses ? `always uses "${c.uses}"` : 'uses no organization'} now. To use "${org}" there, disconnect A2A.FUN in ${name}, connect again and choose "${org}" on the page that opens.`)
  }
  async function joinPage(res: Response, me: WebSession, id: string, refused?: AppError): Promise<void> {
    const v = await viewJoining(env, me.userId, id), t = inLang(res), back = res.req.path
    const answer = (value: string, text: string, plain = false) => html`<form method="post">${csrf(me)}<div class="actions"><button${plain && html` class="plain"`} name="answer" value="${value}">${text}</button></div></form>`
    if (v.state === 'unknown') return send(res, t('没有找到邀请', 'No invitation found'), html`<p>${v.email ? t(`没有发给 ${v.email} 的这份邀请。它可能发给了你的另一个邮箱。`, `There is no such invitation for ${v.email}. It may have gone to another address of yours.`)
      : t('你登录的账号没有已验证的邮箱，所以看不到按邮箱发出的邀请。请换被邀请的邮箱登录。', 'The account you are signed in with has no verified address, so invitations sent to an address do not show. Sign in with the invited address.')}</p>
      <form method="post" action="/logout">${csrf(me)}<input type="hidden" name="next" value="${back}"><div class="actions"><button>${t('换一个账号', 'Use another account')}</button></div></form>`, { status: 404 })
    if (v.state === 'over') return send(res, v.declined ? t('你没有加入', 'You did not join') : t('邀请已失效', 'The invitation is no longer valid'), html`<p>${v.declined ? t(`你没有加入「${v.org}」。想加入时，请联系 ${v.inviter} 重新邀请。`, `You did not join "${v.org}". If you want to later, ask ${v.inviter} for a new invitation.`)
      : t(`这份邀请已失效。请联系 ${v.inviter} 重新邀请。`, `This invitation is no longer valid. Ask ${v.inviter} for a new one.`)}</p>${whoami(res, me)}`)
    if (v.state === 'open') return send(res, t(`加入「${v.org}」？`, `Join "${v.org}"?`), html`${refused && html`<p class="warn" role="alert">${t(refused.message, problem(refused.code, refused.message))}</p>`}
      <div class="facts"><dl><dt>${t('组织', 'Organization')}</dt><dd><strong>${v.org}</strong></dd><dt>${t('邀请人', 'Invited by')}</dt><dd>${v.inviter}</dd><dt>${t('邀请人邮箱', 'Address of the inviter')}</dt><dd>${v.address ?? t('没有记录', 'Not recorded')}</dd>
        <dt>${t('你的权限', 'Your permissions')}</dt><dd>${v.permissions.map((p) => t(LABEL[p], say(LABEL[p]))).join(t('、', ', '))}</dd><dt>${t('邀请到期', 'Expires')}</dt><dd>${when(v.expires, langOf(res))}</dd></dl></div>
      <p>${t('加入后，你可以使用这个组织已批准的方法。你的对话、文件和私人内容不会交给组织。', 'After joining you can use the methods this organization approved. Your conversations, files and private content are not given to it.')}</p>
      ${answer('join', t('加入', 'Join'))}<details><summary>${t('不加入…', 'Do not join…')}</summary><p>${t('以后想加入，需要对方重新邀请。', 'To join later, you need a new invitation.')}</p>${answer('decline', t('确定不加入', 'Yes, do not join'), true)}</details>${whoami(res, me)}`)
    const several = (all: Client[]): string => [...new Set(all.map((c) => client(res, c)))].join(t('、', ', '))
    if (v.here.length) return send(res, t('你已连接', 'You are connected'), html`<p>${t(`你已连接「${v.org}」，用的是 ${several(v.here)}。`, `You are connected to "${v.org}" with ${several(v.here)}. `)}${v.here.some((c) => c.looks) ? t('照常工作就行。', 'Just work as usual.')
      : html`${t('智能体只在你要求时查找，比如说：“看看组织里有没有适合这项工作的方法”。', 'Your agent looks only when you ask, for example: “See whether my organization has a method for this work.”')} <a href="/connections">${t('让它在工作时自己查找', 'Let it look by itself while you work')}</a>`}</p>${ways(res)}${whoami(res, me)}`)
    send(res, t('你已加入', 'You have joined'), html`<p>${t(`你已加入「${v.org}」。`, `You have joined "${v.org}". `)}${!v.others.length && t('还差一步：让你平时用的智能体连接一次。', 'One step is left: connect the agent you already use.')}</p>
      ${[...new Set(v.others.map((c) => move(res, c, v.org)))].map((x) => html`<p class="note">${x}</p>`)}${agents(res, v.others.length ? t('或者连接另一个智能体', 'Or connect another agent') : t('选择我的智能体', 'Choose my agent'))}${ways(res)}${whoami(res, me)}`)
  }

  r.get('/do/join/:invitation', signedIn(async (req, res, me) => joinPage(res, me, String(req.params['invitation'])), (req, res) => {
    const t = inLang(res)
    send(res, t('你收到一份邀请', 'You have an invitation'), html`<p>${t('有人邀请你加入 A2A.FUN 上的一个组织。请用收到邀请的邮箱登录，查看是谁邀请了你。', 'Somebody invited you to an organization on A2A.FUN. Sign in with the invited address to see who.')}</p>
      <p><a class="button" href="/login?next=${encodeURIComponent(req.path)}">${t('登录', 'Sign in')}</a></p>`)
  }))
  r.post('/do/join/:invitation', ...posted(async (req, res, me) => {
    const id = String(req.params['invitation']), answer = field(req, 'answer')
    try { await answerJoining(env, me.userId, id, answer === 'join' || answer === 'decline' ? answer : fail('INVALID', '请选择要做什么。')) } catch (e) {
      if (!(e instanceof AppError) || !['CONFLICT', 'NOT_FOUND', 'UNAVAILABLE'].includes(e.code)) throw e
      // Answered already, by a first tap or in the chat, or no longer open: the page says what holds now. Only what may pass is told as a refusal.
      if (e.code === 'UNAVAILABLE') { res.status(e.status); return joinPage(res, me, id, e) }
    }
    res.redirect(303, req.path)
  }))
  return r
}
