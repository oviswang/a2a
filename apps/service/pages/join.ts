/**
 * The page behind an invitation, /do/join/<id>. The link names nothing, so it may be passed on: only the invited address sees what it is about, and somebody
 * else reads the same whether the invitation exists or not. Opened again, it says what is left to do, or that there is nothing.
 */
import express, { type Response } from 'express'
import type { Env } from '#core/types.ts'
import { AppError, fail } from '#core/errors.ts'
import { joinPage as howToJoin } from '#core/util.ts'
import { answerJoining, viewJoining, type Client, type Named } from '#domain/joining.ts'
import { LABEL } from '#ops/identity.ts'
import { beforeYes, askYourself, html, when, strong, type Html } from '../html.ts'
import { inLang, tagOf } from '../language.ts'
import type { WebSession } from '../login.ts'
import { e, z } from '../texts.ts'
import { problemOf, saying } from '../words.ts'
import type { PageKit } from './act.ts'
import { nothingMore } from './confirm.ts'
import { copyable } from './copyable.ts'
import { different, inARow, ofOurs, oneAfterAnother, toldApart } from './row.ts'

/** What the public join page asks about first, in its order (site/agents.json). A link with one of these opens it with the steps for that agent. */
export const AGENTS = [{ id: 'claude', name: 'Claude' }, { id: 'claude-code', name: 'Claude Code' }, { id: 'codex-cli', name: 'Codex' }, { id: 'chatgpt', name: 'ChatGPT' }, { id: 'muse', name: 'Muse Code' }, { id: 'opencode', name: 'OpenCode' }, { id: 'other', name: '' }]

export function joinPages(env: Env, { send, field, signedIn, posted, csrf, client }: PageKit): express.Router {
  const r = express.Router()
  const shown = (res: Response, { name, twin }: Named): string | Html => (twin ? toldApart(tagOf(res), twin, name) : name)
  /** The way to an agent that is not connected yet. */
  const agents = (res: Response): Html => {
    const t = inLang(res)
    return html`<div class="actions">${AGENTS.map((a) => html`<a class="button plain" href="${howToJoin(tagOf(res))}#way-${a.id}">${a.name || t('其他智能体', 'Another agent')}</a>`)}</div>
      <p class="muted">${t('你的智能体在另一台设备上？在那台设备上再打开这个链接就可以。', 'Is your agent on another device? Open this link again there.')}</p>`
  }
  /** What to do with a client that is connected, but not to this organization, step by step. Only of Claude do we know where that is. */
  const move = (res: Response, c: Client, org: string | Html): Html => {
    const t = inLang(res), name = client(res, c)
    if (c.uses === undefined) return html`<p>${t(z`在 ${name} 里，每次会话都由你选择组织。新开会话时选「${org}」就可以。`, e`In ${name}, you choose the organization for each session. Choose "${org}" when you open a new one.`)}</p>`
    const claude = c.called === 'Claude' && !c.agent
    return html`<ol><li>${claude ? t('打开 Claude 的连接器页面，点 A2A.FUN，先断开，再连接。', 'Open the connectors page of Claude, choose A2A.FUN, disconnect it and connect it again.') : t(z`在 ${name} 里断开 A2A.FUN，再连接。`, e`In ${name}, disconnect A2A.FUN and connect it again.`)}</li>
      <li>${t(z`在打开的页面上选「${org}」，再点“连接，并自动查找方法（推荐）”。`, e`On the page that opens, choose "${org}" and press “Connect with automatic lookup”.`)}</li>
      <li>${t(z`在 ${name} 里新开一个对话，照常工作。`, e`Open a new conversation in ${name} and work as usual.`)}</li></ol>${claude && html`<p><a class="button" href="https://claude.ai/customize/connectors">${t('打开 Claude 的连接器页面', 'Open the connectors page of Claude')}</a></p>`}`
  }
  /** The one step that is left once somebody has joined: for the agent they have, or if there are several, for the one they say. Which of them is in their hand is not ours to guess. */
  const last = (res: Response, all: Client[], org: string | Html): Html => {
    const t = inLang(res), some = all.some((c) => c.uses !== null) ? all.filter((c) => c.uses !== null) : all, byName = new Map(some.map((c) => [html`${client(res, c)}`.text, c]))
    if (!byName.size) return html`<h2>${t('选择我的智能体', 'Choose my agent')}</h2>${agents(res)}`
    const [one] = byName.size === 1 ? byName.values() : []
    return html`<h2>${one ? t(z`让 ${client(res, one)} 改用「${org}」`, e`Let ${client(res, one)} use "${org}"`) : t('你平时用哪一个？', 'Which one do you use?')}</h2>${one ? move(res, one, org) : [...byName.values()].map((c) => html`<details class="text"><summary><strong>${client(res, c)}</strong></summary>${move(res, c, org)}</details>`)}
      <details><summary>${t('连接另一个智能体', 'Connect another agent')}</summary>${agents(res)}</details>`
  }
  async function joinPage(res: Response, me: WebSession, id: string, refused?: AppError): Promise<void> {
    const v = await viewJoining(env, me.userId, id), t = inLang(res), lang = tagOf(res), back = res.req.path, org = 'org' in v ? shown(res, v.org) : ''
    const answer = (value: string, text: string, plain = false) => html`<form method="post">${csrf(me)}<div class="actions"><button${plain && html` class="plain"`} name="answer" value="${value}">${text}</button></div></form>`
    if (v.state === 'unknown') return send(res, t('没有找到邀请', 'No invitation found'), html`<p>${v.email ? t(z`没有发给 ${v.email} 的这份邀请。它可能发给了你的另一个邮箱。`, e`There is no such invitation for ${v.email}. It may have gone to another address of yours.`)
      : t('你登录的账号没有已验证的邮箱，所以看不到按邮箱发出的邀请。请换被邀请的邮箱登录。', 'The account you are signed in with has no verified address, so invitations sent to an address do not show. Sign in with the invited address.')}</p>
      <form method="post" action="/logout">${csrf(me)}<input type="hidden" name="next" value="${back}"><div class="actions"><button>${t('换一个账号', 'Use another account')}</button></div></form>`, { status: 404 })
    if (v.state === 'over') return send(res, v.declined ? t('你没有加入', 'You did not join') : t('邀请已失效', 'The invitation is no longer valid'), html`<p>${v.declined ? t(z`你没有加入「${org}」。想加入时，请联系 ${v.inviter} 重新邀请。`, e`You did not join "${org}". If you want to later, ask ${v.inviter} for a new invitation.`)
      : t(z`这份邀请已失效。请联系 ${v.inviter} 重新邀请。`, e`This invitation is no longer valid. Ask ${v.inviter} for a new one.`)}</p>${v.declined && nothingMore(lang)}`)
    if (v.state === 'open') return send(res, t(z`加入「${org}」？`, e`Join "${org}"?`), html`${refused && html`<p class="warn" role="alert">${t(refused.message, problemOf(refused.code, refused.message))}</p>`}
      <div class="facts"><dl><dt>${t('组织', 'Organization')}</dt><dd>${strong(org, tagOf(res))}</dd><dt>${t('邀请人', 'Invited by')}</dt><dd>${v.inviter}</dd><dt>${t('邀请人邮箱', 'Address of the inviter')}</dt><dd>${v.address ?? t('没有记录', 'Not recorded')}</dd>
        <dt>${t('你的权限', 'Your permissions')}</dt><dd>${ofOurs(v.permissions.map((p) => t(LABEL[p], saying(LABEL[p]))), lang)}</dd><dt>${t('邀请到期', 'Expires')}</dt><dd>${when(v.expires, lang)}</dd></dl></div>
      <p>${t('加入后，你可以使用这个组织的方法。你的对话、你没有选中的文件和私人内容不会交给组织。', 'After joining you can use the methods of this organization. Your conversations, files you did not choose and private content are not given to it.')}</p>
      ${beforeYes(lang)}${answer('join', t('加入', 'Join'))}<details><summary>${t('不加入…', 'I do not want to join…')}</summary><p>${t('以后想加入，需要对方重新邀请。', 'To join later, you need a new invitation.')}</p>${answer('decline', t('确定不加入', 'Yes, I am not joining'), true)}</details>`)
    const names = inARow(different(v.here.map((c) => client(res, c))), lang)
    if (v.here.length) return send(res, t('你已连接', 'You are connected'), html`<p>${oneAfterAnother([t(z`你已连接「${org}」，用的是 ${names}。`, e`You are connected to "${org}" with ${names}.`), v.here.some((c) => c.looks) ? t('照常工作就行。', 'Just work as usual.') : askYourself(lang)], lang)}</p><p>${t('想知道有没有事，对智能体说：', 'To hear whether anything needs you, ask your agent:')}</p>${copyable(res, t('有什么等我处理？', 'What is waiting for me?'), 'agent')}`)
    send(res, t('你已加入', 'You have joined'), html`<p>${oneAfterAnother([t(z`你已加入「${org}」。`, e`You have joined "${org}".`), v.others.length ? t('还差一步：让你平时用的智能体改用它。', 'One step is left: let the agent you use work with it.') : t('还差一步：让你平时用的智能体连接一次。', 'One step is left: connect the agent you already use.')], lang)}</p>
      ${last(res, v.others, org)}`)
  }

  r.get('/do/join/:invitation', signedIn(async (req, res, me) => joinPage(res, me, String(req.params['invitation'])), (req, res) => {
    const t = inLang(res)
    send(res, t('你收到一份邀请', 'You have an invitation'), html`<p>${t('有人邀请你加入 A2A.FUN 上的一个组织。请用收到邀请的邮箱登录，查看是谁邀请了你。', 'Somebody invited you to an organization on A2A.FUN. Sign in with the invited address to see who.')}</p>
      ${beforeYes(tagOf(res))}<p><a class="button" href="/login?next=${encodeURIComponent(req.path)}">${t('登录', 'Sign in')}</a></p><p class="muted">${t('如果登录被拒绝，请用手机的浏览器打开这个链接。', 'If sign-in is refused, open this link in your phone\'s browser.')}</p>`)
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
