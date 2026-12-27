/**
 * /do/team: what people told the A2A.FUN team about the service, and the team's few answers. Only for the addresses in TEAM_EMAILS. For everybody else there is
 * no such page, and nothing here may tell them otherwise. All words come from team-words.ts: this page exists in Chinese and English only.
 */
import express, { type Request, type Response } from 'express'
import type { Env } from '#core/types.ts'
import { fail } from '#core/errors.ts'
import { answerReports, checkOwn, NotDone, onTeam, stateOf, viewChosen, viewTeam, type Chosen, type Report } from '#domain/desk.ts'
import { called } from '../agents.ts'
import { day, html, type Html } from '../html.ts'
import { langOf, tagOf } from '../language.ts'
import type { WebSession } from '../login.ts'
import { pieces, type PageKit } from './act.ts'
import { TEAM } from './team-words.ts'

/** How many of a list the page shows at once. */
const FIRST_FEW = 50
/** For many ticks and a goal in words. */
const LONG_FORM = '64kb'
const ANSWERED = ['more_needed', 'declined']

export function teamPages(env: Env, kit: PageKit): express.Router {
  const r = express.Router(); if (!env.team?.length) return r
  const { field, signedIn, posted, csrf, session } = kit, { said, more, tick, nav, kept } = pieces(kit)
  /** A question that could not be asked counts as no: a page that does not exist does not answer "try again later" either. */
  const ours = async (req: Request) => { const me = await session(req); return !!me && onTeam(env, me.userId) }
  r.use('/do/team', async (req, _res, next) => next(await ours(req).catch(() => false) ? undefined : 'router'))

  const words = (res: Response) => TEAM[langOf(res)]
  /** On a page of another language ours stands in English and says so. The frame around it keeps the language of the reader. */
  const inEnglish = (res: Response) => !['zh', 'en'].includes(tagOf(res))
  const show = (res: Response, me: WebSession, title: string, body: Html, o: { status?: number; script?: boolean } = {}) =>
    kit.send(res, inEnglish(res) ? html`<span lang="en" dir="ltr">${title}</span>` : title, html`${inEnglish(res) ? html`<div lang="en" dir="ltr">${body}</div>` : body}${nav(res, me)}`, o)
  const warning = (text: string | undefined) => text && html`<p class="warn" role="alert" tabindex="-1" autofocus>${text}</p>`
  const why = (res: Response, e: NotDone): string => {
    const w = words(res)
    return { none: w.none, changed: w.changed, copied: w.copied(e.about), week_full: e.about ? w.securityFull : w.weekFull, same_version: w.sameVersion, no_version: w.noVersion }[e.why]
  }
  const statusOf = (e: NotDone): number => (['changed', 'week_full'].includes(e.why) ? 409 : 400)

  const head = (res: Response, x: Report) => [words(res).kinds[x.kind], called(x.client_kind, null, langOf(res)), day(x.day, langOf(res))].join(' · ')
  /** What the person wrote. Nothing in it is a link, and it cannot be marked: a long press must not hand it to a translator or a search. */
  const wrote = (res: Response, x: Report) => html`<div class="report" translate="no"><p dir="auto">${said(x.text)}</p>${x.expected && html`<p class="muted">${words(res).expected}</p><p dir="auto">${said(x.expected)}</p>`}</div>`
  const report = (res: Response, x: Report, all: Report[], title: Html = html`<h3>${head(res, x)}</h3>`) => {
    const w = words(res), before = all.find((y) => y.report_id === x.again_of && (y.needs || ANSWERED.includes(y.last ?? '')))
    return html`${title}${x.needs === 'again' && x.released_task && html`<p class="muted">${w.againLine(x.released_task)}</p>`}${before && html`<p class="muted">${w.follows(day(before.day, langOf(res)))}</p>`}${ANSWERED.includes(x.last ?? '') && html`<p class="muted">${w.lastAnswer[x.last!]}</p>`}${wrote(res, x)}`
  }
  const ticked = (res: Response, x: Report, all: Report[], on: boolean) => report(res, x, all, html`<label class="option"><input type="checkbox" name="r:${x.report_id}" value="yes"${on && ' checked'}> ${head(res, x)}</label>`)
  /** What a form is about. With `state` it only counts for what the page showed. */
  const about = (me: WebSession, ids: string[], state?: string) => html`${csrf(me)}${ids.map((id) => html`<input type="hidden" name="r:${id}" value="yes">`)}${state && html`<input type="hidden" name="state" value="${state}">`}`
  const three = (res: Response) => { const w = words(res); return html`<button name="step" value="plan">${w.work}</button><button class="plain" name="step" value="more">${w.example}</button><button class="plain" name="step" value="declined">${w.no}</button>` }
  const form = (body: Html) => html`<form method="post" action="/do/team">${body}</form>`

  async function list(res: Response, me: WebSession, o: { status?: number; notice?: string; /** Stay ticked. */ chosen?: string[] } = {}): Promise<void> {
    const { reports, since, figures } = await viewTeam(env, me.userId), w = words(res), lang = langOf(res)
    const byTask = (of: Report[], key: 'task' | 'released_task') => [...new Set(of.map((x) => x[key]!))].map((task) => [task, of.filter((x) => x[key] === task)] as const), ids = (of: Report[]) => of.map((x) => x.report_id)
    const open = reports.filter((x) => x.needs === 'new' || x.needs === 'again'), rest = open.filter((x) => x.kind !== 'security')
    /** With an example that somebody was asked for stands what they told before, so that one answer can be for both. */
    const before = (x: Report): Report[] => { const y = reports.find((r) => r.report_id === x.again_of && r.last === 'more_needed' && !r.taken_back); return y ? [...before(y), y] : [] }, withBefore = (of: Report[]) => [...new Set(of.flatMap((x) => [...before(x), x]))]
    const security = open.filter((x) => x.kind === 'security').map((x) => [...before(x), x]), again = withBefore(rest.filter((x) => x.needs === 'again')), fresh = withBefore(rest.filter((x) => x.needs === 'new')).filter((x) => !again.includes(x)), beside = [...security.flat(), ...again, ...fresh]
    const stop = byTask(reports.filter((x) => x.needs === 'stop'), 'task'), live = byTask(reports.filter((x) => x.needs === 'live'), 'task')
    const released = byTask(reports.filter((x) => x.last === 'released' && !x.taken_back && x.released_on! >= since), 'released_task'), answered = reports.filter((x) => !x.taken_back && ANSWERED.includes(x.last ?? '') && !beside.includes(x))
    const some = (of: Report[]) => html`${of.slice(0, FIRST_FEW).map((x) => ticked(res, x, reports, !!o.chosen?.includes(x.report_id)))}${of.length > FIRST_FEW && html`<p>${w.first(of.length)}</p>`}`
    const choose = (body: Html) => form(html`${csrf(me)}${body}<p class="muted">${w.together}</p><div class="within"><div class="actions">${three(res)}</div></div>`)
    show(res, me, w.title, html`${warning(o.notice)}<p>${w.above}</p>${!open.length && !stop.length && !live.length && html`<p>${w.nothing}</p>`}
      ${!!security.length && html`<section><h2>${w.security}</h2><p>${w.securityBelow}</p>${security.map((of) => html`${of.map((x) => report(res, x, reports))}${form(html`${about(me, ids(of))}<div class="actions">${three(res)}</div>`)}`)}</section>`}
      ${!!stop.length && html`<section><h2>${w.stop}</h2>${stop.map(([task, of]) => { const left = reports.filter((x) => x.task === task && x.needs === 'live').length; return html`<p>${left ? w.stopSome(task, of.length, left) : w.stopAll(task)}</p>${form(html`${about(me, ids(of), stateOf(of))}<div class="actions"><button name="step" value="stopped">${w.stopped}</button></div>`)}` })}</section>`}
      ${!!live.length && html`<section><h2>${w.live}</h2><p>${w.liveBelow}</p>${live.map(([task, of]) => html`${more(w.task(task, of.length), html`${of.map((x) => report(res, x, reports))}`)}
        ${form(html`${about(me, ids(of), stateOf(of))}<label class="field">${w.hours}<input type="text" name="hours" inputmode="decimal" maxlength="6" autocomplete="off"></label><div class="actions"><button name="step" value="live">${w.isLive}</button><button class="plain" name="step" value="not_yet">${w.notYet}</button></div>`)}
        ${form(html`${about(me, ids(of), stateOf(of))}<div class="actions"><button class="plain" name="step" value="rewrite">${w.rewrite}</button></div>`)}
        ${more(w.drop, form(html`${about(me, ids(of), stateOf(of))}<div class="actions"><button class="plain" name="step" value="more">${w.example}</button><button class="plain" name="step" value="declined">${w.no}</button></div>`))}`)}</section>`}
      ${!!released.length && html`<section><h2>${w.released}</h2>${released.map(([task, of]) => html`<p>${w.releasedLine(task, day(of[0]!.released_on!, lang))}</p>${form(html`${about(me, ids(of), stateOf(of))}<div class="actions"><button class="plain" name="step" value="slip">${w.slip}</button></div>`)}`)}</section>`}
      ${!!rest.length && choose(html`${!!again.length && html`<h2>${w.again}</h2>${some(again)}`}${!!fresh.length && html`<h2>${w.fresh}</h2>${some(fresh)}`}`)}
      ${!!answered.length && more(w.answered(answered.length), choose(some(answered)), answered.some((x) => o.chosen?.includes(x.report_id)))}
      ${figures && more(w.results, html`<p>${figures.tasks ? w.figures({ ...figures, share: Math.round(100 * figures.confirmed / figures.tasks) }) : w.noFigures}</p>`)}
      <p class="muted">${w.signedIn}</p><p class="muted">${env.commit ? w.running(env.commit) : w.unknown}</p><p class="muted">${env.platformFeedback === 'on' ? w.accepting : w.notAccepting}</p>`, o)
  }

  const chosenAbove = (res: Response, c: Chosen) => { const w = words(res); return html`<p>${w.chosen(c.reports.length, c.people === 'several')}${c.orgs === 'several' && html` ${w.severalOrgs}`}</p>${c.reports.map((x) => report(res, x, c.reports))}` }
  const idsOf = (c: Chosen) => c.reports.map((x) => x.report_id)
  const back = (res: Response, text: string) => html`<a class="button plain" href="/do/team">${text}</a>`

  /** Back to the list with the same ticks. */
  const unchosen = (res: Response) => html`<button class="plain" name="step" value="back" formnovalidate>${words(res).return}</button>`
  const beware = (res: Response) => { const w = words(res); return html`<p class="muted">${w.noBack}</p><p class="muted">${w.signedIn}</p>` }

  /** An answer in words: another example, or not now. */
  function sayPage(res: Response, me: WebSession, c: Chosen, what: string, was = '', e?: NotDone): void {
    const w = words(res)
    show(res, me, what === 'declined' ? w.noTitle : w.exampleTitle, html`${warning(e && why(res, e))}${chosenAbove(res, c)}${form(html`${about(me, idsOf(c), c.state)}<input type="hidden" name="what" value="${what}">
      <label class="field">${w.note}<textarea name="note" rows="3" maxlength="300">${was}</textarea><small>${w.noteBelow}</small></label>${c.people === 'several' && html`<p class="note">${w.noteSeveral}</p>`}
      ${beware(res)}<div class="actions"><button name="step" value="say">${w.send}</button>${unchosen(res)}</div>`)}`, e ? { status: statusOf(e) } : {})
  }
  /** These are at work as one task, whose order is written once more. */
  const taskOf = (c: Chosen) => (c.reports.every((x) => x.last === 'planned' && x.task === c.reports[0]!.task) ? c.reports[0]!.task! : undefined)
  const isSecurity = (c: Chosen) => c.reports.some((x) => x.kind === 'security') || !!taskOf(c)?.includes('-S')
  function planPage(res: Response, me: WebSession, c: Chosen, was: (name: string) => string = () => '', o: { status?: number; notice?: string } = {}): void {
    const w = words(res), task = taskOf(c)
    show(res, me, task ? w.rewrite : w.planTitle, html`${warning(o.notice)}${task && html`<p>${w.rewriting}</p>`}${chosenAbove(res, c)}${form(html`${about(me, idsOf(c), c.state)}<label class="field">${w.goal}<textarea name="goal" rows="5" maxlength="1000" required>${was('goal')}</textarea></label>
      <label class="field">${w.limit}<input type="text" name="limit" inputmode="numeric" maxlength="2" autocomplete="off" required value="${was('limit') || '4'}"></label>${!isSecurity(c) && !task && tick('secret', w.secret, was('secret'))}
      ${beware(res)}<div class="actions"><button name="step" value="order">${w.next}</button>${unchosen(res)}</div>`)}`, o)
  }
  /** The order, before and after it was begun. It is written down nowhere, so afterwards it stays here to be copied. Nothing of a report is on this page: only so may it have a script. */
  function orderPage(res: Response, me: WebSession, req: Request, of: Chosen | { task?: string; already: boolean }): void {
    const w = words(res), begun = 'already' in of ? of : undefined, again = 'already' in of ? undefined : taskOf(of), security = 'already' in of ? of.task!.includes('-S') : isSecurity(of) || field(req, 'secret') === 'yes', text = w.order({ goal: field(req, 'goal').trim(), limit: String(Number(field(req, 'limit'))), commit: env.commit, security })
    const copy = html`<button type="button"${begun || again ? '' : html` class="plain"`} data-copy="order" data-done="${w.isCopied}">${w.copy}</button>`, pre = html`<pre id="order" class="copy" tabindex="0">${text}</pre>`
    /** In sight from the first line of the order on: it is longer than a phone. */
    const bar = (buttons: Html) => html`<div class="within"><div class="actions">${buttons}</div></div>`
    show(res, me, w.orderTitle, html`${begun ? html`<p class="warn" role="alert">${begun.already ? w.already(begun.task!) : w.written(begun.task!)}</p>${!begun.already && html`<p>${w.writtenAbove}</p>`}` : html`<p>${again ? w.rewritten(again) : w.orderAbove}</p>`}${security && html`<p class="note">${w.orderSecurity}</p>`}
      ${'already' in of ? html`${pre}${bar(copy)}<div class="actions">${back(res, w.back)}</div>`
        : form(html`${about(me, idsOf(of), of.state)}${['goal', 'limit', 'secret'].map((n) => html`<input type="hidden" name="${n}" value="${field(req, n)}">`)}${pre}${bar(html`${copy}${!again && html`<button name="step" value="start">${w.start}</button>`}`)}<div class="actions"><button class="plain" name="step" value="edit">${w.edit}</button>${again && back(res, w.back)}</div>${beware(res)}`)}<script src="/assets/copy.js" defer></script>`, { script: true })
  }

  r.get('/do/team', signedIn(async (_req, res, me) => list(res, me)))
  r.post('/do/team', ...posted(async (req, res, me) => {
    const step = field(req, 'step'), state = field(req, 'state'), ids = kept(req, (n) => n.startsWith('r:')).filter(([, v]) => v === 'yes').map(([n]) => n.slice(2)), w = words(res), was = (name: string) => field(req, name)
    const chosen = (o: { plan?: boolean } = {}) => viewChosen(env, me.userId, ids, { ...o, ...(state ? { state } : {}), secret: was('secret') === 'yes' }), done = () => res.redirect(303, '/do/team')
    const LEFT_BLANK = '请选择要做什么。'
    try {
      switch (step) {
        case 'more': case 'declined': return sayPage(res, me, await chosen(), step === 'more' ? 'more_needed' : 'declined')
        case 'say': {
          const what = was('what'), note = was('note'); if ((what !== 'more_needed' && what !== 'declined') || note.length > 300) return fail('INVALID', LEFT_BLANK)
          try { await answerReports(env, me.userId, { ids, what, state, note }) } catch (e) { if (e instanceof NotDone && e.why === 'copied') return sayPage(res, me, await chosen(), what, note, e); throw e }
          return done()
        }
        case 'back': return await list(res, me, { chosen: ids })
        case 'plan':
          // With the week full the page still opens: only there can somebody say that it is about a hole.
          try { return planPage(res, me, await chosen({ plan: true })) } catch (e) { if (e instanceof NotDone && e.why === 'week_full' && !e.about) return planPage(res, me, await chosen(), was, { status: statusOf(e), notice: why(res, e) }); throw e }
        case 'rewrite':
        case 'edit': return planPage(res, me, await chosen(), was)
        case 'order': case 'start': {
          const goal = was('goal').trim(), limit = was('limit').trim()
          if (!goal || goal.length > 1000 || !/^\d{1,2}$/.test(limit) || !Number(limit)) return planPage(res, me, await chosen(), was, { status: 400, notice: w.entry })
          try {
            if (step === 'order') { const now = await chosen(), c = taskOf(now) ? now : await chosen({ plan: true }); await checkOwn(env, me.userId, ids, [goal]); return orderPage(res, me, req, c) }
            return orderPage(res, me, req, await answerReports(env, me.userId, { ids, what: 'planned', state, secret: was('secret') === 'yes', own: [goal] }))
          } catch (e) { if (e instanceof NotDone && ['copied', 'week_full'].includes(e.why)) return planPage(res, me, await chosen(), was, { status: statusOf(e), notice: why(res, e) }); throw e }
        }
        case 'live': case 'live_sure': {
          const hours = was('hours').trim().replace(',', '.'); if (!/^(\d{1,4}(\.\d)?)?$/.test(hours)) return await list(res, me, { status: 400, notice: w.badHours })
          try { await answerReports(env, me.userId, { ids, what: 'released', state, sure: step === 'live_sure', ...(hours ? { hours: Number(hours) } : {}) }) } catch (e) {
            if (!(e instanceof NotDone) || (e.why !== 'same_version' && e.why !== 'no_version')) throw e
            return show(res, me, w.really, html`<p>${why(res, e)}</p><p>${w.told}</p>${form(html`${about(me, ids, state)}<input type="hidden" name="hours" value="${hours}"><div class="actions"><button name="step" value="live_sure">${w.sure}</button>${back(res, w.return)}</div>`)}`)
          }
          return done()
        }
        case 'not_yet': return await list(res, me, { notice: w.later })
        case 'slip': case 'stopped': await answerReports(env, me.userId, { ids, what: step, state }); return done()
        default: return fail('INVALID', LEFT_BLANK)
      }
    } catch (e) { if (!(e instanceof NotDone)) throw e; return list(res, me, { status: statusOf(e), notice: why(res, e) }) }
  }, LONG_FORM))
  return r
}
