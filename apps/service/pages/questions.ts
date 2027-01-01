/**
 * Two pages about what comes back from use. /do/question/<id>: whoever left a question reads what became of it, adds to it or takes it back, and a keeper deals with it: first whether there is a method, then only what that takes.
 * /do/report/<id>: what was reported about a method, for whoever maintains it, and how it went after it was closed. Keepers are never told who wrote. No scripts.
 */
import express, { type Response } from 'express'
import type { Env } from '#core/types.ts'
import { fail } from '#core/errors.ts'
import { CHANGED, previewStep, takeStep, viewQuestion, viewReport, viewVersion, type QuestionView, type ReportView, type Step } from '#domain/act.ts'
import { OUT_OF_SIGHT } from '#domain/questions.ts'
import { copyable } from './copyable.ts'
import { day, html, WORDS, type Html } from '../html.ts'
import { inLang, tagOf } from '../language.ts'
import type { WebSession } from '../login.ts'
import { e, z } from '../texts.ts'
import { pieces, type PageKit, type Tried, type Wrong } from './act.ts'
import { nothingMore } from './confirm.ts'

type Obj = Record<string, any>
type Text = string | Html
/** What a keeper answers with, and what has to be entered for it: a method, the other wording, words of their own. */
const OUTCOMES = {
  already_answered: { zh: '已经有方法', en: 'There is a method for it', ref: true, text: 'may' }, other_name: { zh: '换个说法就能找到', en: 'It is found under another wording', ref: true, name: true },
  condition_corrected: { zh: '方法的适用条件改正了', en: 'The conditions of a method were corrected', ref: 'may', text: 'may' }, conflict: { zh: '依据互相矛盾', en: 'The evidence contradicts itself', text: true }, no_conclusion: { zh: '目前还没有现成的方法', en: 'There is no method for this yet', text: true },
  decided: { zh: '只决定这一件事', en: 'Decided for this matter only', text: true },
} as const
/** What the forms send, by the name of the operation's own fields. */
const FIELDS = ['outcome', 'ref', 'ref_other', 'name', 'text', 'with']

export function questionPages(env: Env, kit: PageKit): express.Router {
  const r = express.Router(), { send, field, signedIn, posted, csrf } = kit, { named, ours, told, facts, shown, said, more, option, words, line, tick, group, wrong, once, notice, alone, orAgain, taking, check, kept } = pieces(kit)
  const audience = (res: Response, a: string, mine = false): string => {
    const t = inLang(res), owners = a === 'owners'
    return mine ? owners ? t('你和所有者', 'You and the owners') : t('你、维护人和所有者', 'You, maintainers and owners') : owners ? t('提问的人和所有者', 'Whoever asked and the owners') : t('提问的人、维护人和所有者', 'Whoever asked, maintainers and owners')
  }
  /** For which language and market it was asked. Nobody told: nothing is said about it. */
  const forWhich = (res: Response, q: Obj): [string, unknown][] => [...(q['language'] ? [[inLang(res)('语言', 'Language'), ((x: string) => (Object.hasOwn(WORDS['language']!, x) ? ours(res, WORDS['language']![x]!) : x))(q['language'] as string)] as [string, unknown]] : []), ...(q['market'] ? [[inLang(res)('市场', 'Market'), q['market']] as [string, unknown]] : [])]
  const method = (v: QuestionView, ref: string): Html => (v.named[ref] ? html`<a href="/do/version/${ref}/${v.place.id}">${v.named[ref]}</a>` : html`${ref}`)

  // ── A question ────────────────────────────────────────────────────────────────────────────
  const WHAT: Record<string, [zh: string, en: string]> = { asked: ['问题', 'Question'], added: ['补充', 'Added'], asked_back: ['维护人追问', 'A maintainer asked back'], answered: ['答复', 'Answer'], merged: ['合并处理的理由', 'Why it is dealt with together'], split: ['已拆开处理', 'Taken apart again'], erased: ['文字已被清除', 'The text was erased'] }
  /** Everything said about it, oldest first. The day alone: to a keeper the moment could tell who asked. */
  const history = (res: Response, v: QuestionView, entries: Obj[]): Html => {
    // To whoever asked nothing says that there is a method while the one named has ended or has a newer one.
    const t = inLang(res), over = !!v.own && (!v.own.ref || !!v.own.instead)
    return facts(entries.map((x) => {
      const outcome = x['outcome'] as keyof typeof OUTCOMES | undefined, silent = ['split', 'erased'].includes(x['what'])
      return [html`${t(...WHAT[x['what']]!)} <small class="muted">${day(x['at'], tagOf(res))}${x['by_agent'] && html` · ${t('由智能体代为记录', 'recorded by an agent')}`}</small>`, silent ? '' : html`${x['what'] === 'answered' && !outcome && ours(res, OUT_OF_SIGHT)}${outcome && html`<strong>${over && 'ref' in OUTCOMES[outcome] ? t('当时的答复', 'The answer of then') : t(OUTCOMES[outcome].zh, OUTCOMES[outcome].en)}</strong>${(x['ref'] || x['text'] || x['note']) && html`<br>`}`}${x['ref'] && html`${method(v, x['ref'])}${(x['text'] || x['note']) && html`<br>`}`}${x['note'] && html`${ours(res, x['note'])}${x['text'] && html`<br>`}`}${x['text'] ? said(x['text']) : x['what'] !== 'answered' && html`<span class="muted">${t('文字已清除', 'The text is gone')}</span>`}`]
    }))
  }
  const iso = (entries: Obj[]): Obj[] => entries.map((x) => ({ ...x, at: x['at'] instanceof Date ? x['at'].toISOString() : x['at'] }))
  /** Everything a form needs besides what is entered. */
  const form = (me: WebSession, v: QuestionView, inner: Html): Html => html`<form method="post" action="/do/question/${v.own ? v.own.question_id : v.question['question_id']}">${csrf(me)}${once()}<input type="hidden" name="org" value="${v.place.id}">${v.own ? html`<input type="hidden" name="state" value="${v.state}">` : html`<input type="hidden" name="version" value="${v.question['version']}">`}${inner}</form>`
  const button = (step: string, title: Text, plain = false): Html => html`<div class="actions"><button${plain && html` class="plain"`} name="step" value="${step}">${title}</button></div>`
  const unfolded = (open: boolean, title: Text, body: Html): Html => html`<details${open && html` open`}><summary>${title}</summary>${body}</details>`

  function ownPage(res: Response, me: WebSession, v: QuestionView & { own: Obj }, tried?: Tried): void {
    const t = inLang(res), q = v.own, answered = q.status === 'answered', wanted = q.status === 'needs_more', was = tried?.was('text') ?? ''
    const add = form(me, v, html`${words('text', answered ? t('哪里还没解决', 'What is still not right') : t('要补充什么', 'What you want to add'), was, 1000, wrong(res, tried, 'text'))}<p class="muted">${t('请只写问题本身。不要写姓名、客户资料、密码或对话原文。', 'Write the question only. No names, customer data, passwords or conversation text.')}</p>${button('add', t('下一步：核对', 'Next: look it over'))}`)
    send(res, wanted ? t('请补充你的问题', 'Please add to your question') : answered ? q.answered_with ? t('你的问题，答复有变化', 'The answer to your question has changed') : t('你的问题有了答复', 'Your question has an answer') : t('你留下的问题', 'A question you left'), notice(res, tried, html`<p class="note"><strong>${ours(res, q.message)}</strong></p>${!!q.limits?.length && html`<p>${q.limits.map((x: string) => html`${ours(res, x)} `)}</p>`}${!!q.instead?.says && html`<p>${said(q.instead.says)}</p>`}${q.instead ? html`<p><a class="button" href="/do/version/${q.instead.ref}/${v.place.id}">${t('打开现在有效的方法', 'Open the method that holds now')}</a></p>` : q.ref && html`<p><a class="button" href="/do/version/${q.ref}/${v.place.id}">${t('打开这个方法', 'Open this method')}</a></p>`}
      ${history(res, v, iso(q.entries))}
      ${v.nobody && !answered && html`<p>${t('现在没有可以处理它的人。它会留在这里，不会给更多人看。', 'Nobody can deal with it at the moment. It stays here and is shown to nobody else.')}</p>${q.audience === 'maintainers' && v.alone && alone(res, v.owner, v.place, 0, wanted)}`}
      ${v.off ? html`<p>${t('这项功能目前关闭，暂时不能补充。你仍然可以撤回。', 'This is switched off at the moment, so nothing can be added. You can still take the question back.')}</p>` : wanted ? add : html`${!q.ref && !v.nobody && nothingMore(tagOf(res))}${unfolded(!!was, answered ? t('还没解决…', 'Still not right…') : t('补充…', 'Add something…'), add)}`}
      ${more(t('关于这个问题', 'About this question'), facts([[t('组织', 'Organization'), named(res, v.place)], [t('任务类型', 'Kind of work'), q.task_kind], ...forWhich(res, q), ...(q.about_ref ? [[t('相关版本', 'About this version'), method(v, q.about_ref)] as [string, unknown]] : []), [t('谁能看到', 'Who can see it'), audience(res, q.audience, true)]]))}
      ${more(t('撤回这个问题…', 'Take this question back…'), form(me, v, html`<p>${t('文字会全部清除，不能恢复。', 'All of its text is erased and cannot be restored.')}</p>${button('withdraw', t('下一步：看看会怎样', 'Next: see what it means'), true)}`))}`))
  }

  function keeperPage(res: Response, me: WebSession, v: QuestionView & { own: null }, tried?: Tried): void {
    const t = inLang(res), q = v.question, was = (n: string) => tried?.was(n) ?? '', yours = q['taken'] === 'by_you', free = q['taken'] !== 'by_another', answered = q['status'] === 'answered', last = answered && q['entries'].findLast((x: Obj) => x['what'] === 'answered'), settled = !!last && (!!last['ref'] || last['outcome'] === 'decided'), act = free && !v.off, at = (step: string) => was('step') === step || was('do') === step
    const outcome = was('outcome'), way = at('ask') ? 'ask' : !at('answer') ? '' : outcome === 'decided' ? 'once' : outcome === 'no_conclusion' || outcome === 'conflict' ? 'no' : 'yes', bad = (name: string, here: boolean): Wrong => wrong(res, tried, name, here), note = bad('text', way === 'yes'), ref = bad('ref', way === 'yes')
    const texts = (x: Obj): Html[] => (x['entries'] as Obj[]).filter((y) => y['by'] === 'asker').map((y) => (y['text'] ? said(y['text']) : html`<span class="muted">${t('文字已清除', 'The text is gone')}</span>`))
    const other = (x: Obj): Html => html`<div class="preview">${texts(x).map((y) => html`<p>${y}</p>`)}</div>`
    const become = (of: string, key: keyof typeof OUTCOMES, first: boolean, title = t(OUTCOMES[key].zh, OUTCOMES[key].en), more: Text = '') => option('outcome', key, title, way === of && outcome ? outcome : first ? key : '', more), next = t('下一步：核对', 'Next: look it over')
    const same = html`<p class="note">${t('每位提问人都会看到同一段答复。不要写明还有谁问过。', 'Everybody who asked sees the same answer. Do not say who else asked.')}</p>`
    const WAYS: [way: string, title: string, body: Html][] = [
      ['yes', t('已经有方法', 'There is a method for it'), html`${ref.why}<label class="field">${t('哪一个方法', 'Which method')}<select name="ref"${ref.field}><option value="">${t('请选择', 'Choose')}</option>${v.methods.map((m) => html`<option value="${m.ref}"${was('ref') === m.ref && html` selected`}>${t(z`${m.title}（${m.ref}）`, e`${m.title} (${m.ref})`)}</option>`)}</select></label>
        ${v.more && line('ref_other', t('不在上面？写它的编号', 'Not in the list? Write its number'), was('ref_other'), { max: 90, hint: 'skill@2' })}
        ${group(t('怎么告诉提问的人', 'What to tell whoever asked'), html`${become('yes', 'already_answered', true, t('直接用这个方法', 'Use this method as it is'))}${become('yes', 'other_name', false)}${become('yes', 'condition_corrected', false, undefined, t('选改正后的版本。还没批准，就先不选方法。', 'Choose the corrected version. While it is not approved, choose no method.'))}`)}
        <div class="renamed">${line('name', t('用哪个说法能找到它', 'The wording that finds it'), was('name'), { max: 60, wrong: bad('name', way === 'yes') })}</div>
        <div class="noted">${note.why}<label class="field">${t('说明（可以不写）', 'A note (optional)')}<textarea name="text" rows="3" maxlength="1000"${note.field}>${way === 'yes' && was('text')}</textarea></label></div>${same}${button('answer', next)}`],
      ['no', t('还没有方法', 'There is no method for it yet'), html`${group(t('怎么告诉提问的人', 'What to tell whoever asked'), html`${become('no', 'no_conclusion', true)}${become('no', 'conflict', false)}`)}${words('text', t('为什么（提问的人会看到）', 'Why (whoever asked reads it)'), way === 'no' ? was('text') : '', 1000, bad('text', way === 'no'))}
        <p class="muted">${t('你知道答案的话，可以写在上面。要让答案成为方法，请对你的智能体说一声，让它分享。批准以后，再到这里选“已经有方法”。在那之前，这个问题会一直列在这里。', 'If you know the answer, you can write it above. To make it a method, ask your agent to share it. Once it is approved, come back and choose “There is a method for it”. Until then the question stays on the list.')}</p>${same}${button('answer', next)}`],
      ['once', t('没有方法，只决定这一件事', 'No method, decide this one matter only'), html`<input type="hidden" name="outcome" value="decided">${words('text', t('你的决定（提问的人会看到）', 'What you decide (whoever asked reads it)'), way === 'once' ? was('text') : '', 1000, bad('text', way === 'once'))}
        <p class="muted">${t('它只适用于这件事，不会成为组织规定，别人也查不到。', 'It is for this matter only. It becomes no rule of the organization, and nobody finds it by a search.')}</p>${same}${button('answer', next)}`],
      ['ask', t('问题还不清楚，先追问', 'The question is not clear, ask back first'), html`${words('text', t('你想多了解什么', 'What you need to know'), way === 'ask' ? was('text') : '', 1000, bad('text', way === 'ask'))}${button('ask', next)}`],
    ]
    /** The three stand outside of the forms: they only decide which one is in sight. A browser that does not know :has shows all, each under its name. */
    const ways = (all: typeof WAYS) => html`<div class="ways">${group(t('有现成的方法吗？', 'Is there a method for it already?'), html`${all.map(([value, title]) => html`<label class="option"><input type="radio" name="way" value="${value}"${way === value && html` checked`}> ${title}</label>`)}`)}${all.map(([value, title, body]) => html`<div class="way-${value}"><h3>${title}</h3>${form(me, v, body)}</div>`)}</div>`
    const asked = q['status'] === 'needs_more', now = act && !answered && !asked, state = settled ? t('已经答复。', 'It has been answered.') : answered ? t('已经答复，但还没有方法。', 'It has been answered, but there is no method yet.') : !free ? t('另一位维护人正在处理。', 'Another maintainer is looking at it.')
      : yours ? asked ? t('这个问题由你处理。等提问的人补充。', 'You have taken it. It waits for whoever asked to add something.') : t('这个问题由你处理。', 'You have taken it.') : asked ? t('等提问的人补充。', 'It waits for whoever asked to add something.') : t('还没有人处理。', 'Nobody is looking at it yet.')
    send(res, now ? t('请答复这个问题', 'Please answer this question') : t('成员留下的问题', 'A question somebody left'), notice(res, tried, html`<p class="note">${now ? state : html`<strong>${state}</strong>`}</p>${!now && !v.off && (answered && !settled && free ? html`<p>${t('批准了合适的方法以后，请回到这里，打开“改一下答复…”，选“已经有方法”。在那之前，这个问题会一直列在你的页面上。', 'Once a method that fits is approved, come back here, open “Change the answer…” and choose “There is a method for it”. Until then the question stays on your list.')}</p>` : nothingMore(tagOf(res)))}${history(res, v, q['entries'])}
      ${!!v.group.length && html`<h2>${t('一起处理的问题', 'Dealt with together')}</h2>${v.group.map(other)}`}
      ${v.off && html`<p>${t('这项功能目前关闭，暂时不能处理或答复。', 'This is switched off at the moment, so no question can be taken or answered.')}</p>`}
      ${now ? ways(WAYS) : act && more(asked ? t('现在就答复…', 'Answer it now…') : t('改一下答复…', 'Change the answer…'), ways(answered ? WAYS.slice(0, 3) : WAYS), !!way)}
      ${!!v.alike.length && more(t('可能是同一个问题', 'Possibly the same question'), html`${v.alike.map((x) => { const here = at('merge') && was('with') === x['question_id']; return html`${other(x)}${act && !answered && x['status'] !== 'answered' && x['taken'] !== 'by_another' && form(me, v, html`<input type="hidden" name="with" value="${x['question_id']}">${words('text', t('为什么是同一个问题（提问的人看不到）', 'Why it is the same (whoever asked does not see this)'), here ? was('text') : '', 1000, bad('text', here))}${button('merge', t('是同一个问题，一起答复…', 'It is the same one, answer them together…'), true)}`)}` })}`, at('merge'))}
      ${act && !!v.group.length && more(t('拆开处理…', 'Take them apart…'), form(me, v, button('split', t('把这个问题拿出来单独处理', 'Take this question out again'), true)))}
      ${free && (yours ? more(t('我不处理了…', 'I will not deal with it…'), form(me, v, button('release', t('放回，让别人处理', 'Release it for others'), true))) : act && !answered && more(t('先接手，晚点答复…', 'Take it now, answer later…'), form(me, v, html`<p class="muted">${t('选“由我来处理”以后，别的维护人就不会重复处理。', 'Then other maintainers do not work on it as well.')}</p>${button('claim', t('由我来处理', 'I will deal with it'), true)}`)))}
      ${more(t('关于这个问题', 'About this question'), html`<p class="muted">${t('这里不显示是谁问的。请不要猜。', 'Who asked is not shown. Please do not guess.')}</p>${facts([[t('组织', 'Organization'), named(res, v.place)], [t('任务类型', 'Kind of work'), q['task_kind']], ...forWhich(res, q), ...(q['about_ref'] ? [[t('相关版本', 'About this version'), method(v, q['about_ref'])] as [string, unknown]] : []), [t('谁能看到', 'Who can see it'), audience(res, q['audience'])]])}`)}
      ${more(t('清除问题的文字…', 'Erase the question\'s text…'), form(me, v, html`<p>${t('只在文字里有密码、密钥或个人信息时使用。清除后不能恢复，提问的人可以重新写。', 'Only for a password, a key or personal data in the text. It cannot be restored. Whoever asked can write it again.')}</p>${button('erase', t('下一步：看看会怎样', 'Next: see what it means'), true)}`))}`))
  }
  async function questionPage(res: Response, me: WebSession, id: string, tried?: Tried): Promise<void> {
    const v = await viewQuestion(env, me.userId, id)
    return v.own ? ownPage(res, me, v as QuestionView & { own: Obj }, tried) : keeperPage(res, me, v as QuestionView & { own: null }, tried)
  }

  /** The steps with a second page: what is on it, and the word on its button. `answer`, `ask`, `merge` and `erase` are one operation, as `claim`, `release` and `split` are. */
  const SECOND: Record<string, { title: readonly [string, string]; yes: readonly [string, string] }> = {
    answer: { title: ['请核对你的答复', 'Please go over your answer'], yes: ['确认答复', 'Yes, answer'] }, ask: { title: ['请核对你的追问', 'Please go over your question'], yes: ['确认追问', 'Yes, ask'] }, merge: { title: ['请核对：一起处理', 'Please check: deal with them together'], yes: ['确认合并', 'Yes, together'] },
    erase: { title: ['请核对：清除文字', 'Please check: erase the text'], yes: ['确认清除', 'Yes, erase'] }, add: { title: ['请核对你要补充的内容', 'Please go over what you add'], yes: ['确认补充', 'Yes, add'] }, withdraw: { title: ['请核对：撤回问题', 'Please check: take the question back'], yes: ['确认撤回', 'Yes, take it back'] },
  }
  r.get('/do/question/:id', signedIn(async (req, res, me) => questionPage(res, me, String(req.params['id']))))
  r.post('/do/question/:id', ...posted(async (req, res, me) => {
    const id = String(req.params['id']), step = field(req, 'step'), t = inLang(res), org = field(req, 'org'), action = `/do/question/${id}`
    await orAgain(req, res, (tried) => questionPage(res, me, id, tried), async () => {
      if (step === 'edit') return questionPage(res, me, id, { was: (n) => field(req, n) })
      const what = step === 'confirm' ? field(req, 'do') : step, text = field(req, 'text').trim(), ref = field(req, 'ref_other').trim() || field(req, 'ref'), entered = { text, ref, name: field(req, 'name').trim(), outcome: field(req, 'outcome'), with_question_id: field(req, 'with') } as Record<string, string>
      if (!['claim', 'release', 'split', ...Object.keys(SECOND)].includes(what)) return fail('INVALID', '请选择要做什么。')
      if (what === 'answer' && !Object.hasOwn(OUTCOMES, entered['outcome']!)) return fail('INVALID', '请选择要做什么。')
      const needs: { ref?: unknown; name?: unknown; text?: unknown } = what === 'answer' ? OUTCOMES[entered['outcome'] as keyof typeof OUTCOMES] : { text: ['ask', 'merge', 'add'].includes(what) }
      if (needs.ref === true && !ref) return fail('INVALID', '请选择一个方法。', { field: 'ref' })
      if (needs.name === true && !entered['name'] || needs.text === true && !text) return fail('INVALID', '请写出具体内容。', { field: needs.name === true && !entered['name'] ? 'name' : 'text' })
      // What was entered for another outcome is out of sight by now, so it is neither sent nor held against them.
      const unused = (n: string) => what === 'answer' && ['ref', 'name', 'text'].some((k) => n.startsWith(k) && !needs[k as 'ref']); for (const k of Object.keys(entered)) if (unused(k)) delete entered[k]
      const name: Step = what === 'add' ? 'leave_question' : what === 'withdraw' ? 'withdraw_question' : 'handle_question'
      const input: Obj = what === 'withdraw' ? { question_id: id } : what === 'add' ? { question_id: id, text } : { question_id: id, version: Number(field(req, 'version')), action: what, ...Object.fromEntries(Object.entries(entered).filter(([, x]) => x)) }
      if (SECOND[what] && step !== 'confirm') {
        // What a keeper said since this page was drawn is read first: adding to a question that is answered opens it again.
        if (what === 'add') { const now = await viewQuestion(env, me.userId, id); if (now.own && now.state !== field(req, 'state')) return fail('CONFLICT', CHANGED) }
        const { preview, digest } = await previewStep(env, me.userId, org, name, input), { title, yes } = SECOND[what]!, { 目标版本: ref, ...seen } = preview     // its name stands in the result
        return check(res, me, { title: t(...title), action, digest, removes: what === 'erase' || what === 'withdraw', yes: t(...yes), fields: [['do', what], ...kept(req, (n) => ['org', 'version', 'state', ...FIELDS].includes(n) && !unused(n))], body: html`${shown(res, seen)}${!!ref && more(t('技术信息', 'Technical details'), shown(res, { 目标版本: ref }))}` })
      }
      await takeStep(env, me.userId, org, name, input, taking(req))
      if (what === 'withdraw') return send(res, t('已经撤回', 'Taken back'), html`<p>${t('这个问题已经撤回，文字已清除。', 'The question was taken back and its text is erased.')}</p>${nothingMore(tagOf(res))}`)
      res.redirect(303, action)
    })
  }))

  // ── A report ──────────────────────────────────────────────────────────────────────────────
  const HOW = { held: ['用过了，没有再出现', 'It was used and did not come back'], not_observed: ['用得太少，还说不准', 'Too little use to tell'], recurred: ['又出现了', 'It came back'] } as const
  /** What colleagues read where nobody wrote why. It names neither side, because not everybody may know of the other one. */
  const SAME = (t: ReturnType<typeof inLang>): string => t('两份说法不一样，维护人留下了另一份。', 'The two said different things. The maintainer kept the other one.')
  /** Two rules that contradict each other: which one holds is decided here, with both in view. Until then nobody is given either. */
  function decideSides(res: Response, me: WebSession, id: string, v: ReportView, tried?: Tried): Html {
    const t = inLang(res), was = (n: string) => tried?.was(n) ?? '', { sides } = v
    if (!sides?.some((x) => x.mine)) return html`<p>${sides ? t('这两份互相矛盾。留哪一份，要由其中一份的维护人或组织所有者决定。', 'These two contradict each other. Which one stays is decided by whoever looks after one of them, or by an owner of the organization.') : t('它和另一份内容互相矛盾。留哪一份，只有两份都能看到的人可以决定，组织所有者也一样。', 'It contradicts another one. Which one stays can only be decided by somebody who can see both. That holds for owners too.')}${!sides && v.owner && ` ${t('另一份只有部分人能看到，所以请负责它的人来决定，或者先让对方给你开通。', 'The other one is open to some people only, so ask whoever looks after it to decide, or to give you access first.')}`}</p>`
    const own = sides.filter((x) => x.mine), starts = own.some((x) => x.starts), other = SAME(t), bad = wrong(res, tried, 'reason')
    return html`<p>${t('你决定以前，同事两份都拿不到。留下一份，另一份就停用。', 'Until you decide, colleagues are given neither. One stays, the other one is stopped.')}</p>
      <form method="post" action="/do/report/${id}">${csrf(me)}${once()}<input type="hidden" name="org" value="${v.place.id}">${group(t('留哪一份', 'Which one stays'), html`${own.map((x) => option('keep', x.ref, said(x.title), was('keep'), html`${!!x.says && said(x.says)}${(x.later || x.starts) && html`${!!x.says && html`<br>`}${x.later ? told(res, x.later) : t('还没有生效。选它，它就马上生效。', 'Not in force yet. If you choose it, it takes effect at once.')}`}`))}`, wrong(res, tried, 'keep'))}
        ${starts && html`<p class="muted">${t('马上生效的，同事会看到：由负责人确认，没有经过独立检查。', 'Of one that takes effect at once, colleagues see that whoever looks after it confirmed it and that nobody checked it independently.')}</p>`}${button('keep', t('留下选中的这一份', 'Keep the chosen one'))}${more(t('先看两份的全文…', 'Read both in full first…'), html`${sides.map((x) => html`<div class="preview"><p><a href="/do/version/${x.ref}/${v.place.id}">${said(x.title)}</a></p>${!!x.says && html`<p>${said(x.says)}</p>`}</div>`)}`, own.length < sides.length)}
        ${starts && more(t('这是合同，或者对客户的承诺…', 'It is a contract or a promise to customers…'), tick('approval', t('先检查和批准，再生效', 'Have it checked and approved before it takes effect'), was('approval')), was('approval') === 'yes')}
        ${more(t('告诉同事为什么…', 'Tell colleagues why…'), html`${bad.why}<label class="field">${t(z`不写也可以。用过另一份的同事会看到：${other}`, e`You can leave it empty. Colleagues who used the other one then read: ${other}`)}<textarea name="reason" rows="3" maxlength="200"${bad.field}>${was('reason')}</textarea></label>`, !!was('reason'))}</form>`
  }
  async function reportPage(res: Response, me: WebSession, id: string, tried?: Tried): Promise<void> {
    const v = await viewReport(env, me.userId, id), t = inLang(res), i = v.issue, newer = v.newer?.replace(/^asset:/, ''), was = (n: string) => tried?.was(n) ?? '', ref = /^asset:(.+)$/.exec(i['target'])?.[1], closed = i['status'] === 'closed', conflict = i['issue_type'] === 'conflict'
    const open = conflict && !closed, about: [Html | string, unknown][] = [[t('方法', 'Method'), ref ? html`<a href="/do/version/${ref}/${v.place.id}">${v.title ?? ref}</a>` : v.title ?? i['target']], [t('程度', 'Severity'), i['severity'] === 'critical' ? i['awaiting_confirmation'] ? t('严重，还没有确认', 'Critical, not confirmed yet') : t('严重', 'Critical') : t('一般', 'Normal')], [t('出现次数', 'Times seen'), i['occurrences']],
        [t('状态', 'Status'), closed ? t('已关闭', 'Closed') : i['status'] === 'reopened' ? t('关闭后又出现', 'Closed before, came back') : t('还没有处理', 'Not dealt with yet')], ...(i['changed'] ? [[t('改了什么', 'What was changed'), said(i['changed'])] as [string, unknown]] : [])]
    const rest: [Html | string, unknown][] = [...(open ? about : []), [t('组织', 'Organization'), named(res, v.place)], [t('问题代号', 'Code of the problem'), i['issue_type']], [t('第一次出现', 'First seen'), day(i['created_at'], tagOf(res))]]
    send(res, v.due ? t('请说说后来怎样', 'Please say how it went') : closed ? t('使用反馈', 'A report from use') : open && v.sides?.some((x) => x.mine) ? t('两份说法不一样，留哪一份？', 'Two of them disagree. Which one stays?') : t('请处理这份使用反馈', 'Please deal with this report from use'), notice(res, tried, html`
      ${closed && !v.due && html`<p>${i['follow_up_result'] || !i['watch_until'] || !v.keeper ? t('这里没有需要你做的事。', 'There is nothing for you to do here.') : t(z`观察到 ${day(i['watch_until'], tagOf(res))}，之后由 ${i['follow_up_by']} 说说后来怎样。`, e`Watched until ${day(i['watch_until'], tagOf(res))}. After that ${i['follow_up_by']} says how it went.`)}</p>`}${!closed && !conflict && html`<p>${t('先看下面写了什么。要改方法，就把最后的那句话告诉你的智能体，由它提出修改。', 'First read what stands below. To change the method, pass the sentence at the end on to your agent. It then suggests the change.')}</p>`}
      ${!open && facts(about)}
      ${!!v.said.length && html`<h2>${t('使用的人写了什么', 'What people wrote')}</h2><p class="muted">${t('这里不显示是谁写的。', 'Who wrote it is not shown.')}</p>${v.said.map((f) => html`<div class="preview"><p>${said(f['note'])}</p>${f['counterexample'] && shown(res, { counterexample: f['counterexample'] })}</div>`)}`}
      ${v.due ? html`<form method="post" action="/do/report/${id}">${csrf(me)}${once()}<input type="hidden" name="org" value="${v.place.id}"><input type="hidden" name="seen" value="${v.digest}">${group(t('你看到了什么', 'What you saw'), html`${Object.entries(HOW).map(([k, [zh, en]]) => option('result', k, t(zh, en), was('result')))}`, wrong(res, tried, 'result'))}
          ${words('note', t('你看了什么（一句话就可以）', 'What you looked at (one sentence is enough)'), was('note'), 500, wrong(res, tried, 'note'))}<p class="muted">${t('选“又出现了”会重新打开这个反馈。', '“It came back” opens this report again.')}</p>${button('follow', t('登记', 'Record it'))}</form>`
        : open ? decideSides(res, me, id, v, tried) : !closed && html`<h2>${t('怎么处理', 'What to do')}</h2>${html`<p>${t('要改方法，请对你的智能体说：', 'To change the method, tell your agent:')}</p>${copyable(res, t(z`给 ${ref ?? i['target']} 提一个修改，处理反馈 ${id}`, e`Suggest a change to ${ref ?? i['target']} that deals with report ${id}`), 'agent')}
            ${more(t('改好以后…', 'Once that is done…'), html`<p>${t('要关闭这份反馈，请对你的智能体说：', 'To close this report, tell your agent:')}</p>${copyable(res, t(z`写明改了什么，两周后由我看看后来怎样，然后关闭反馈 ${id}`, e`Close report ${id}, say what was changed, and I will look in two weeks how it went`), 'agent')}
            ${!!newer && html`${facts([[t('后来批准的版本', 'Approved since then'), v.newer!.startsWith('asset:') ? html`<a href="/do/version/${newer}/${v.place.id}">${newer}</a>` : newer]])}<p>${t('如果它修好了这个问题，请改说：', 'If it solves this problem, say this instead:')}</p>${copyable(res, t(z`写明改了什么，修好的版本是 ${newer}，两周后由我看看后来怎样，然后关闭反馈 ${id}`, e`Close report ${id}, say what was changed, name ${newer} as the version that solves it, and I will look in two weeks how it went`), 'agent')}`}`, !!newer)}`}`}
      ${more(t('技术信息', 'Technical details'), facts(rest))}`))
  }
  r.get('/do/report/:id', signedIn(async (req, res, me) => reportPage(res, me, String(req.params['id']))))
  r.post('/do/report/:id', ...posted(async (req, res, me) => {
    const id = String(req.params['id']), result = field(req, 'result')
    await orAgain(req, res, (tried) => reportPage(res, me, id, tried), async () => {
      if (field(req, 'step') === 'keep') {
        const keep = field(req, 'keep'), org = field(req, 'org'), t = inLang(res); if (!keep) return fail('INVALID', '请选择留哪一份。', { field: 'keep' })
        const out = await takeStep(env, me.userId, org, 'resolve_conflict', { issue_ids: [id], keep_ref: keep, ...(field(req, 'reason').trim() ? { reason: field(req, 'reason').trim() } : {}), ...(field(req, 'approval') === 'yes' ? { approval_first: true } : {}) }, taking(req))
        const v = out['usable'] ? undefined : await viewVersion(env, me.userId, keep, org), starts = v && 'plan' in v && v.plan?.starts
        return send(res, t('已经决定', 'Decided'), html`<p>${starts ? told(res, starts) : out['usable'] ? t('同事现在用的就是你留下的这一份。', 'Colleagues now use the one you kept.') : t('你留下的这一份现在还不能用。点下面的按钮，看看还差什么。', 'The one you kept cannot be used yet. Press the button below to see what is still missing.')}</p><p><a class="button" href="/do/version/${keep}/${org}">${t('打开它', 'Open it')}</a></p>`)
      }
      if (field(req, 'step') !== 'follow') return fail('INVALID', '请选择要做什么。')
      if (!Object.hasOwn(HOW, result)) return fail('INVALID', '请选择你看到了什么。', { field: 'result' })
      await takeStep(env, me.userId, field(req, 'org'), 'record_follow_up', { issue_id: id, result, note: field(req, 'note').trim() }, taking(req))
      res.redirect(303, `/do/report/${id}`)
    })
  }))
  return r
}
