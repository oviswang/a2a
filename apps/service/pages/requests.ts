/**
 * /do/request/<id>: a request between two people. Whoever was asked reads it and answers with one press, or changes an earlier answer; whoever asked reads what came of it and may take it back.
 * Nobody else finds a page here, owners included. No scripts.
 */
import express, { type Response } from 'express'
import type { Env } from '#core/types.ts'
import { fail } from '#core/errors.ts'
import { previewStep, takeStep, viewRequest, type RequestView } from '#domain/act.ts'
import { saysAll, saysNews } from '#domain/requests.ts'
import { day, html, when, type Html } from '../html.ts'
import { inLang, tagOf } from '../language.ts'
import type { WebSession } from '../login.ts'
import { e, z } from '../texts.ts'
import { pieces, type PageKit, type Tried } from './act.ts'
import { nothingMore } from './confirm.ts'

type Obj = Record<string, unknown>
const OUTCOMES = { agreed: ['同意', 'I agree'], answered: ['用自己的话答复', 'Answer in my own words'], declined: ['不同意', 'I do not agree'], other_person: ['应该找别人', 'Somebody else should be asked'] } as const

export function requestPages(env: Env, kit: PageKit): express.Router {
  const r = express.Router(), { send, field, signedIn, posted, csrf } = kit, { named, told, facts, shown, said, more, option, line, group, wrong, once, notice, orAgain, taking, check, kept } = pieces(kit)
  const form = (me: WebSession, v: RequestView, inner: Html): Html => html`<form method="post" action="/do/request/${v.request.id}">${csrf(me)}${once()}<input type="hidden" name="org" value="${v.place.id}"><input type="hidden" name="version" value="${v.request.version}">${inner}</form>`
  const button = (step: string, title: string, plain = false): Html => html`<div class="actions"><button${plain && html` class="plain"`} name="step" value="${step}">${title}</button></div>`
  /** What was asked and what was said to it, for both of them. */
  const both = (res: Response, { request: q, ...v }: RequestView): Html => {
    const t = inLang(res), mine = v.you === 'asked', answered = q.status in OUTCOMES
    return facts([[mine ? t('你请对方决定的事', 'What you asked') : t('对方请你决定的事', 'What you are asked'), said(q.text)], ...(q.by ? [[t('最晚答复', 'Answer wished by'), when(q.by, tagOf(res))] as [string, unknown]] : []),
      ...(answered ? [[mine ? t(z`${q.with} 的答复`, e`What ${q.with} answered`) : t('你的答复', 'Your answer'), html`<strong>${q.name ? t(z`应该找别人：${q.name}`, e`Somebody else should be asked: ${q.name}`) : t(OUTCOMES[q.status as keyof typeof OUTCOMES][0], OUTCOMES[q.status as keyof typeof OUTCOMES][1])}</strong>${q.answer && html`<br>${said(q.answer)}`}${q.by_agent && html`<br><small class="muted">${t('由智能体代为记录', 'recorded by an agent')}</small>`}`] as [Html | string, unknown]] : [])])
  }
  const about = (res: Response, { request: q, place }: RequestView): Html => { const t = inLang(res); return more(t('关于这件事', 'About this request'), facts([[t('组织', 'Organization'), named(res, place)], [t('发出日期', 'Sent on'), day(q.asked, tagOf(res))], [t('谁能看到', 'Who can see it'), t(z`只有你和 ${q.with}，所有者和维护人也看不到`, e`Only you and ${q.with}, no owner or maintainer`)]])) }

  async function page(res: Response, me: WebSession, id: string, tried?: Tried): Promise<void> {
    const v = await viewRequest(env, me.userId, id), q = v.request, t = inLang(res), was = (n: string) => tried?.was(n) ?? '', bad = wrong(res, tried, 'text')
    if (v.you === 'asked') return send(res, t('你请同事决定的事', 'What you asked a colleague'), notice(res, tried, html`<p class="note"><strong>${told(res, saysAll(q))}</strong></p>${both(res, v)}${nothingMore(tagOf(res))}${about(res, v)}
      ${more(t('撤回…', 'Take it back…'), form(me, v, html`<p>${t('文字会全部清除，不能恢复。', 'All of its text is erased and cannot be restored.')}</p>${button('withdraw', t('下一步：看看会怎样', 'Next: see what it means'), true)}`))}`))
    const answered = q.status in OUTCOMES, ways = form(me, v, html`${group(t('你的答复', 'Your answer'), html`${Object.entries(OUTCOMES).map(([k, [zh, en]]) => option('outcome', k, t(zh, en), was('outcome')))}`, wrong(res, tried, 'outcome'))}
      <div class="named">${line('name', t('应该找谁（只告诉对方名字，不会转过去）', 'Who should be asked (only the name is told, nothing is passed on)'), was('name'), { max: 100, wrong: wrong(res, tried, 'name') })}</div>
      ${bad.why}<label class="field">${t('你想说的话（同意或不同意时可以不写）', 'What you want to say (optional if you agree or do not agree)')}<textarea name="text" rows="3" maxlength="1000"${bad.field}>${was('text')}</textarea></label>${button('answer', t('发出答复', 'Send the answer'))}`)
    send(res, answered ? t('你已经答复', 'You have answered') : html`${told(res, saysNews({ ...q, status: 'waiting' }))}`, notice(res, tried, html`${q.status === 'overdue' && html`<p class="note">${told(res, '说好的时间已经过了，仍然可以答复。')}</p>`}${answered && html`<p class="note"><strong>${told(res, saysAll(q))}</strong></p>`}${both(res, v)}
      ${v.off ? html`<p>${t('这项功能目前关闭，暂时不能答复。', 'This is switched off at the moment, so it cannot be answered.')}</p>` : answered ? html`${nothingMore(tagOf(res))}${more(t('改一下答复…', 'Change the answer…'), ways, !!tried)}` : ways}
      <p class="muted">${t('只有你们两人能看到。答复只对这件事有效，不会变成组织规定。', 'Only the two of you can see it. The answer is for this matter only and becomes no rule of the organization.')}</p>${about(res, v)}`))
  }
  r.get('/do/request/:id', signedIn(async (req, res, me) => page(res, me, String(req.params['id']))))
  r.post('/do/request/:id', ...posted(async (req, res, me) => {
    const id = String(req.params['id']), step = field(req, 'step'), what = step === 'confirm' ? 'withdraw' : step, org = field(req, 'org'), t = inLang(res)
    await orAgain(req, res, (tried) => page(res, me, id, tried), async () => {
      if (step === 'edit') return page(res, me, id)
      if (what === 'answer') {
        const outcome = field(req, 'outcome'), text = field(req, 'text').trim(), name = field(req, 'name').trim()
        if (!Object.hasOwn(OUTCOMES, outcome)) return fail('INVALID', '请选择要做什么。', { field: 'outcome' })
        if (outcome === 'answered' && !text) return fail('INVALID', '请写出具体内容。', { field: 'text' })
        if (outcome === 'other_person' && !name) return fail('INVALID', '请写明应该找谁。', { field: 'name' })
        const input: Obj = { request_id: id, version: Number(field(req, 'version')), outcome, ...(text ? { text } : {}), ...(outcome === 'other_person' ? { name } : {}) }
        // All of it stood on the page that was pressed, and its version guards the rest: no second page.
        const { digest } = await previewStep(env, me.userId, org, 'answer_request', input)
        await takeStep(env, me.userId, org, 'answer_request', input, { ...taking(req), seen: digest })
        return res.redirect(303, `/do/request/${id}`)
      }
      if (what !== 'withdraw') return fail('INVALID', '请选择要做什么。')
      const input: Obj = { question_id: id }
      if (step !== 'confirm') {
        const { preview, digest } = await previewStep(env, me.userId, org, 'withdraw_question', input)
        return check(res, me, { title: t('请核对：撤回', 'Please check: take it back'), action: `/do/request/${id}`, digest, removes: true, yes: t('确认撤回', 'Yes, take it back'), fields: kept(req, (n) => ['org', 'version'].includes(n)), body: shown(res, preview) })
      }
      await takeStep(env, me.userId, org, 'withdraw_question', input, taking(req))
      send(res, t('已经撤回', 'Taken back'), html`<p>${t('已经撤回，两边的文字都已清除。', 'It was taken back, and the text is erased for both of you.')}</p>${nothingMore(tagOf(res))}`)
    })
  }))
  return r
}
