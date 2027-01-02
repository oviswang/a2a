/** What an agent filled in for an owner, on one page: a question, all of what will happen, and one press. It is worked out anew each time, with the owner's own rights. */
import type { Request, Response } from 'express'
import { AppError } from '#core/errors.ts'
import type { Env } from '#core/types.ts'
import { previewStep, previewSteps, takeStep, viewFilledIn, viewPeople, viewQuestion, viewReply } from '#domain/act.ts'
import type { Prepared } from '#ops/prepare.ts'
import { forPage, html, strong, type Html } from '../html.ts'
import { inLang, tagOf } from '../language.ts'
import type { WebSession } from '../login.ts'
import { e, many, z } from '../texts.ts'
import type { PageKit, pieces, Tried } from './act.ts'
import { chatOffer, nothingMore } from './confirm.ts'
import { inARow } from './row.ts'

type Obj = Record<string, any>
type Pieces = ReturnType<typeof pieces>
interface Own { /** The preview of one or several invitations on one sheet. */ sheet: (res: Response, previews: Obj[], hours: number) => Obj; /** After inviting: the texts to pass on. */ invited: (res: Response, me: WebSession, org: string, done: Obj[]) => Promise<void>; /** What the highest of these rights allows, in words. */ means: (res: Response, permissions: string[]) => Html }

/** What leaves with an export, first in one sentence: a yes to it is the only one that whole tables and long texts get. */
export const exported = (res: Response, p: Obj, { shown, more }: Pick<Pieces, 'shown' | 'more'>): Html => {
  const t = inLang(res), { tables = 0, long_texts: texts = 0, ...counted } = (p['included'] ?? {}) as Record<string, any>, n = Number(counted['versions'] ?? 0), out = Object.values((p['excluded'] ?? {}) as Record<string, number>).reduce((x, y) => x + Number(y), 0), { 注意: warnings, ...rest } = { ...p, included: counted } as Obj, whole = [tables && t(z`${tables} 张共用的表格`, many(tables, e`1 shared table`, e`${tables} shared tables`)), texts && t(z`${texts} 份共用的长文`, many(texts, e`1 shared long text`, e`${texts} shared long texts`))].filter(Boolean) as Html[]
  return html`<p><strong>${t(z`会导出 ${n} 个版本。`, many(n, e`1 version will be exported.`, e`${n} versions will be exported.`))}${!!whole.length && html`${tagOf(res) !== 'zh' && ' '}${t(z`其中有 ${inARow(whole, tagOf(res))}，带着里面的全部内容。`, e`Among them: ${inARow(whole, tagOf(res))}, with everything that stands in them.`)}`}</strong> ${!!out && t(z`另有 ${out} 个不能导出，不在文件里。`, many(out, e`1 more may not be exported and is not in the file.`, e`${out} more may not be exported and are not in the file.`))}</p>${p['scope'] !== 'all' && shown(res, forPage('request_export', { scope: p['scope'] }, tagOf(res)) as Obj)}${!!warnings && shown(res, { 注意: warnings })}${more(t('看明细', 'See the details'), shown(res, forPage('request_export', rest, tagOf(res)) as Obj))}`
}
/** After an owner erased what a table or long text holds, from a sheet or from its page. */
export const isErased = (res: Response): [string, Html] => { const t = inLang(res); return [t('已删掉', 'Erased'), html`<p>${t('里面的内容已经删掉，找不回来。只留下名字、用途，还有谁在什么时候留过、改过。', 'What stood in it is gone for good. Only its name, what it was for, and who kept or changed it when are left.')}</p>${nothingMore(tagOf(res))}`] }
export function filledIn(env: Env, { send, field, csrf }: PageKit, { notice, inOrg, ours, shown, said, orAgain, go, more }: Pieces, own: Own) {
  /** Nothing was filled in for these: the person said only which one. */
  const PLAIN: Prepared[] = ['request_export', 'erase_document']
  const REMOVES: Prepared[] = ['remove_member', 'request_org_closure', 'revoke_invite', 'erase_document']
  const yes = (res: Response, step: Prepared, n: number): string | Html => {
    const t = inLang(res)
    return { invite_member: n === 1 ? t('确认邀请', 'Yes, invite') : t(z`确认邀请这 ${n} 位`, e`Yes, invite these ${n}`), set_member_permissions: t('确认调整', 'Yes, change it'), remove_member: t('确认移除', 'Yes, remove'),
      assign_maintainer: t('确认指定', 'Yes, hand over'), request_export: t('确认导出', 'Yes, export'), request_org_closure: t('确认注销', 'Yes, close it'), revoke_invite: t('确认撤回', 'Yes, take it back'), erase_document: t('确认删掉', 'Yes, erase it') }[step]
  }
  const asks = (res: Response, step: Prepared, previews: Obj[]): string | Html => {
    const t = inLang(res), p = previews[0]!, name = (x: unknown): Html => strong(String(x ?? ''), tagOf(res)), n = previews.length
    switch (step) {
      case 'invite_member': { const who = name(p['邀请对象']); return n === 1 ? t(z`邀请 ${who} 加入吗？`, e`Invite ${who}?`) : t(z`邀请这 ${n} 位加入吗？`, many(n, e`Invite this person?`, e`Invite these ${n} people?`)) }
      case 'set_member_permissions': { const who = name(p['成员']); return t(z`调整 ${who} 的权限吗？`, e`Change what ${who} may do?`) }
      case 'remove_member': { const who = name(p['移除成员']); return t(z`移除 ${who} 吗？`, e`Remove ${who}?`) }
      case 'assign_maintainer': { const who = name(p['after']), what = name(p['title']); return t(z`以后由 ${who} 维护“${what}”吗？`, e`Shall ${who} look after “${what}” from now on?`) }
      case 'request_export': return t('导出组织的资料吗？', 'Export the content of the organization?')
      case 'revoke_invite': { const who = name(p['邀请对象']); return t(z`撤回给 ${who} 的邀请吗？`, e`Take back the invitation for ${who}?`) }
      case 'erase_document': { const what = name(p['标题']); return t(z`彻底删掉“${what}”的内容吗？`, e`Erase what “${what}” holds for good?`) }
      case 'request_org_closure': return t('注销这个组织吗？', 'Close this organization?')
    }
  }
  async function page(res: Response, me: WebSession, id: string, tried?: Tried): Promise<boolean> {
    const x = await viewFilledIn(env, me.userId, id); if (!x) return false
    const t = inLang(res), { step, inputs, place } = x, no = html`<form method="post" action="/confirm/${id}">${csrf(me)}<input type="hidden" name="digest" value="${x.digest}"><div class="actions"><button class="plain" name="decision" value="deny">${t('先不处理', 'Not now')}</button></div></form>`
    let v: { previews: Obj[]; digest: string }
    try { v = await previewSteps(env, me.userId, place.id, step, inputs) } catch (why) {
      if (!(why instanceof AppError) || why.code === 'INTERNAL') throw why
      send(res, t('这一项现在不能确认', 'This cannot be confirmed now'), notice(res, { ...tried, error: why, was: () => '' }, html`${inOrg(res, place)}${no}`))
      return true
    }
    // What the heading and the line below it say already is not said again.
    const { 组织: _, 邀请对象: _w, 成员: _m, 移除成员: _r, 注销的组织: _c, 由其维护: keeps, ...p } = v.previews[0]!, gives = (inputs[0]!['permissions'] ?? ['member']) as string[]
    const sheet = (): Obj => { const { 组织: _o, 邀请对象: all, ...rest } = own.sheet(res, v.previews, inputs[0]!['expires_in_hours'] ?? 72); return inputs.length > 1 ? { 邀请对象: all, ...rest } : rest }
    const erased = (): Html => { const { 标题: _t, 说明: says, ...rest } = p; return html`<p>${ours(res, String(says))}</p>${shown(res, rest)}` }
    const body = step === 'invite_member' ? html`${shown(res, sheet())}<p class="note">${own.means(res, gives)}</p>`
      : step === 'set_member_permissions' ? html`${shown(res, p)}<p class="note">${own.means(res, gives)}</p>`
      : step === 'assign_maintainer' ? html`${shown(res, { 现在的维护人: p['before'] ?? null, 以后的维护人: p['after'] })}<p>${t('新的维护人以后批准新版本、处理修改建议。已有的版本和历史不变。新的维护人也能给自己和别人开通所接手内容的受限版本，包括你看不到的版本。', 'From then on the new maintainer approves new versions and decides on suggested changes. Versions and history stay as they are. The new maintainer can also give themselves and others access to the restricted versions of what they take over, including those you cannot see.')}</p>`
      : step === 'request_export' ? html`${exported(res, p, { shown, more })}<p>${t('文件离开这里以后，里面的内容谁也无法收回。请只交给应该看到的人。', 'Once the file has left this place, nobody can take back what is in it. Give it only to people who should see it.')}</p>`
      : step === 'revoke_invite' ? html`${shown(res, p)}<p>${t('撤回后，对方不能再用这份邀请加入。以后可以重新邀请。', 'After that they cannot join with this invitation any more. You can invite them again later.')}</p>`
      : step === 'erase_document' ? erased()
      : shown(res, { ...(keeps ? { 由其维护: keeps } : {}), ...p })
    const removes = REMOVES.includes(step)
    send(res, asks(res, step, v.previews), notice(res, tried, html`${inOrg(res, place)}${!PLAIN.includes(step) && html`<p>${t('你的智能体按你说的填好了。请核对，没有要填的。', 'Your agent filled this in from what you said. Look it over. There is nothing to fill in.')}</p>`}${body}
      <form method="post">${csrf(me)}<input type="hidden" name="seen" value="${v.digest}"><div class="actions${removes ? ' final' : ''}"><button${removes && html` class="plain"`} name="step" value="yes">${yes(res, step, inputs.length)}</button></div></form>${no}`))
    return true
  }
  async function press(req: Request, res: Response, me: WebSession, id: string): Promise<boolean> {
    const x = await viewFilledIn(env, me.userId, id); if (!x) return false
    const { step, inputs, place } = x, t = inLang(res)
    await orAgain(req, res, async (tried) => { if (!await page(res, me, id, tried)) res.redirect(303, `/confirm/${id}`) }, async () => {
      const { done } = await takeStep(env, me.userId, place.id, step, inputs, { seen: field(req, 'seen'), once: id, prepared: id }) as { done: Obj[] }
      if (step === 'invite_member') return own.invited(res, me, place.id, done)
      if (step === 'request_export') return res.redirect(303, `/do/exports/${place.id}`)
      if (step === 'request_org_closure') return res.redirect(303, `/do/close/${place.id}`)
      if (step === 'set_member_permissions') return send(res, t('已调整', 'Changed'), html`<p>${t('新的权限已经生效，对方的智能体可以继续使用。如果对方用 A2A Companion，请新开会话重新选择组织。', 'The new permissions are in force, and their agents can go on. If they use the A2A Companion, they open a new session and choose the organization again.')}</p>${nothingMore(tagOf(res))}`)
      if (step === 'assign_maintainer') return send(res, t('已指定', 'Handed over'), html`<p>${t('这些内容现在由新的维护人维护。', 'The new maintainer looks after these now.')}</p>${nothingMore(tagOf(res))}`)
      if (step === 'revoke_invite') return send(res, t('已撤回', 'Taken back'), html`<p>${t('这份邀请已经不能使用。', 'This invitation cannot be used any more.')}</p>${nothingMore(tagOf(res))}`)
      if (step === 'erase_document') return send(res, ...isErased(res))
      const people = await viewPeople(env, me.userId, place.id), left = 'needs' in people && !!people.needs.length
      send(res, t('已移除', 'Removed'), html`<p>${t('已移除。对方在这个组织的访问已经结束，其他组织不受影响。', 'Removed. Their access to this organization has ended. Their other organizations are not affected.')}</p>${left ? go(res, `/do/people/${place.id}#needs`, t('这些内容现在没有维护人', 'These have no maintainer now'), t('请选择以后由谁维护', 'Choose who looks after them')) : nothingMore(tagOf(res))}`)
    })
    return true
  }
  // ── What a maintainer dictated to a colleague, see ops/reply.ts ──
  async function replyPage(res: Response, me: WebSession, id: string, tried?: Tried): Promise<boolean> {
    const x = await viewReply(env, me.userId, id); if (!x) return false
    const t = inLang(res), { step, input, place } = x, back = step === 'resolve_submission', ask = input['action'] === 'ask', reject = input['decision'] === 'reject', erase = input['action'] === 'erase', final = reject || erase
    const no = html`<form method="post" action="/confirm/${id}">${csrf(me)}<input type="hidden" name="digest" value="${x.digest}"><div class="actions"><button class="plain" name="decision" value="deny">${final ? t('先不处理', 'Not now') : t('先不发', 'Not now')}</button></div></form>`
    let v: { preview: Obj; digest: string }
    try { v = await previewStep(env, me.userId, place.id, step, input) } catch (why) {
      if (!(why instanceof AppError) || why.code === 'INTERNAL') throw why
      send(res, t('这一项现在不能确认', 'This cannot be confirmed now'), notice(res, { ...tried, error: why, was: () => '' }, html`${inOrg(res, place)}${no}`))
      return true
    }
    if (step === 'answer_request') {
      const { 结果: result, 说明: says, '对方请你决定的事（原文）': text } = v.preview
      send(res, t('这样答复吗？', 'Send this answer?'), notice(res, tried, html`${inOrg(res, place)}<p>${t('你的智能体按你说的写好了。请核对，没有要填的。', 'Your agent wrote this down from what you said. Look it over. There is nothing to fill in.')}</p>
        <h2>${t(z`${v.preview['答复给']} 请你决定`, e`${v.preview['答复给']} asks you to decide`)}</h2><p>${said(text)}</p><h2>${t('对方会看到', 'What they will read')}</h2><div class="preview"><p><strong>${ours(res, String(result))}</strong></p>${input['text'] && html`<p>${said(input['text'])}</p>`}</div><p class="muted">${ours(res, String(says))}</p>
        <form method="post">${csrf(me)}<input type="hidden" name="seen" value="${v.digest}"><div class="actions"><button name="step" value="yes">${t('确认答复', 'Yes, answer')}</button></div></form>${no}`))
      return true
    }
    // First what the colleague wrote, then what goes to them.
    const about = back ? null : await viewQuestion(env, me.userId, input['question_id']), asked = about && !about.own ? (about.question['entries'] as Obj[]).filter((y) => y['by'] === 'asker' && y['text']) : []
    const { 操作: _, 你写的内容: _w, 目标版本: _r, 一起处理的问题: others, ...p } = v.preview, answer = p['结果'] as string | undefined
    send(res, reject ? t('拒绝并删除这份提案吗？', 'Reject and delete this proposal?') : erase ? t('清除这个问题的文字吗？', 'Erase the text of this question?') : back ? t('退回这份提案吗？', 'Send this proposal back?') : ask ? t('这样追问吗？', 'Ask this back?') : t('这样答复吗？', 'Send this answer?'), notice(res, tried, html`${inOrg(res, place)}<p>${t('你的智能体按你说的写好了。请核对，没有要填的。', 'Your agent wrote this down from what you said. Look it over. There is nothing to fill in.')}</p>
      ${back ? html`<p>${strong(String(v.preview['title'] ?? ''), tagOf(res))} <a href="/do/proposal/${input['submission_id']}">${t('看全文', 'Read all of it')}</a></p>` : html`<h2>${t('同事的问题', 'What the colleague asked')}</h2>${asked.map((y) => html`<p>${said(y['text'])}</p>`)}`}
      ${erase ? html`<p>${t('文字会全部清除，不能恢复。提问的人会看到文字已被清除，可以重新写。', 'All of the text is erased for good. Whoever asked sees that it was erased and can write it again.')}</p>` : html`${reject && html`<p>${t('内容会删除，不能恢复。', 'Its content will be deleted for good.')}</p>`}<h2>${t('对方会看到', 'What they will read')}</h2><div class="preview">${!back && answer && html`<p><strong>${ours(res, answer)}</strong></p>`}${back && input['reason_code'] && shown(res, { reason_code: input['reason_code'] })}${(input['text'] ?? input['reason']) && html`<p>${said(input['text'] ?? input['reason'])}</p>`}</div>`}
      ${!!others?.length && (erase ? html`<p>${t(z`一起处理的 ${others.length + 1} 个问题，文字都会清除。`, e`The text of all ${others.length + 1} questions that are dealt with together is erased.`)}</p>` : html`<p>${t(z`这段答复会同时发给 ${others.length + 1} 个一起处理的问题。`, e`The same answer goes to all ${others.length + 1} questions that are dealt with together.`)}</p>`)}
      <form method="post">${csrf(me)}<input type="hidden" name="seen" value="${v.digest}"><div class="actions${final ? ' final' : ''}"><button${final && html` class="plain"`} name="step" value="yes">${reject ? t('确认拒绝并删除', 'Yes, reject and delete') : erase ? t('确认清除', 'Yes, erase') : back ? t('确认退回', 'Yes, send it back') : ask ? t('确认追问', 'Yes, ask') : t('确认答复', 'Yes, answer')}</button></div></form>${no}`))
    return true
  }
  async function replyPress(req: Request, res: Response, me: WebSession, id: string): Promise<boolean> {
    const x = await viewReply(env, me.userId, id); if (!x) return false
    const t = inLang(res)
    await orAgain(req, res, async (tried) => { if (!await replyPage(res, me, id, tried)) res.redirect(303, `/confirm/${id}`) }, async () => {
      await takeStep(env, me.userId, x.place.id, x.step, x.input, { seen: field(req, 'seen'), once: id, prepared: id })
      const final = x.input['decision'] === 'reject' || x.input['action'] === 'erase'
      send(res, x.input['decision'] === 'reject' ? t('已拒绝', 'Rejected') : final ? t('文字已清除', 'The text is gone') : x.step === 'resolve_submission' ? t('已退回', 'Sent back') : t('已发出', 'Sent'), !final && await chatOffer(env, res, me, csrf(me), x.connection) || nothingMore(tagOf(res)))
    })
    return true
  }
  return { page: async (res: Response, me: WebSession, id: string) => await page(res, me, id) || replyPage(res, me, id), press: async (req: Request, res: Response, me: WebSession, id: string) => await press(req, res, me, id) || replyPress(req, res, me, id) }
}
