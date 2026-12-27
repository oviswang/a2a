/**
 * Two pages about what comes back from use. /do/question/<id>: whoever left a question reads what became of it, adds to it or takes it back, and a keeper deals with it.
 * /do/report/<id>: what was reported about a method, for whoever maintains it, and how it went after it was closed. Keepers are never told who wrote. No scripts.
 */
import express, { type Response } from 'express'
import type { Env } from '#core/types.ts'
import { fail } from '#core/errors.ts'
import { COMPANION_SETUP } from '#core/util.ts'
import { CHANGED, previewStep, takeStep, viewQuestion, viewReport, type QuestionView, type Step } from '#domain/act.ts'
import { OUT_OF_SIGHT } from '#domain/questions.ts'
import { day, html, type Html } from '../html.ts'
import { inLang, tagOf } from '../language.ts'
import type { WebSession } from '../login.ts'
import { e, z } from '../texts.ts'
import { pieces, type PageKit, type Tried, type Wrong } from './act.ts'

type Obj = Record<string, any>
type Text = string | Html
/** What a keeper answers with, and what has to be entered for it: a method, the other wording, words of their own. */
const OUTCOMES = {
  already_answered: { zh: '已经有方法', en: 'There is a method for it', ref: true, text: 'may' }, other_name: { zh: '换个说法就能找到', en: 'It is found under another wording', ref: true, name: true },
  condition_corrected: { zh: '方法的适用条件改正了', en: 'The conditions of a method were corrected', ref: 'may', text: 'may' }, conflict: { zh: '依据互相矛盾', en: 'The evidence contradicts itself', text: true }, no_conclusion: { zh: '目前还没有现成的方法', en: 'There is no method for this yet', text: true },
} as const
/** What the forms send, by the name of the operation's own fields. */
const FIELDS = ['outcome', 'ref', 'ref_other', 'name', 'text', 'with']

export function questionPages(env: Env, kit: PageKit): express.Router {
  const r = express.Router(), { send, field, signedIn, posted, csrf, ways } = kit, { named, ours, facts, shown, said, more, option, words, line, group, wrong, once, nav, notice, alone, orAgain, taking, check, kept } = pieces(kit)
  const audience = (res: Response, a: string, mine = false): string => {
    const t = inLang(res), owners = a === 'owners'
    return mine ? owners ? t('你和所有者', 'You and the owners') : t('你、维护人和所有者', 'You, maintainers and owners') : owners ? t('提问的人和所有者', 'Whoever asked and the owners') : t('提问的人、维护人和所有者', 'Whoever asked, maintainers and owners')
  }
  const method = (v: QuestionView, ref: string): Html => (v.named[ref] ? html`<a href="/do/version/${ref}/${v.place.id}">${v.named[ref]}</a>` : html`${ref}`)

  // ── A question ────────────────────────────────────────────────────────────────────────────
  const WHAT: Record<string, [zh: string, en: string]> = { asked: ['问题', 'Question'], added: ['补充', 'Added'], asked_back: ['维护人追问', 'A maintainer asked back'], answered: ['答复', 'Answer'], merged: ['合并处理的理由', 'Why it is dealt with together'], split: ['已拆开处理', 'Taken apart again'], erased: ['文字已被清除', 'The text was erased'] }
  /** Everything said about it, oldest first. The day alone: to a keeper the moment could tell who asked. */
  const history = (res: Response, v: QuestionView, entries: Obj[]): Html => {
    const t = inLang(res)
    return facts(entries.map((x) => {
      const outcome = x['outcome'] as keyof typeof OUTCOMES | undefined, silent = ['split', 'erased'].includes(x['what'])
      return [html`${t(...WHAT[x['what']]!)} <small class="muted">${day(x['at'], tagOf(res))}</small>`, silent ? '' : html`${x['what'] === 'answered' && !outcome && ours(res, OUT_OF_SIGHT)}${outcome && html`<strong>${t(OUTCOMES[outcome].zh, OUTCOMES[outcome].en)}</strong>${(x['ref'] || x['text']) && html`<br>`}`}${x['ref'] && html`${method(v, x['ref'])}${x['text'] && html`<br>`}`}${x['text'] ? said(x['text']) : x['what'] !== 'answered' && html`<span class="muted">${t('文字已清除', 'The text is gone')}</span>`}`]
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
    send(res, t('你留下的问题', 'A question you left'), notice(res, tried, html`<p class="note"><strong>${ours(res, q.message)}</strong></p>${q.ref && html`<p><a class="button" href="/do/version/${q.ref}/${v.place.id}">${t('打开这个方法', 'Open this method')}</a></p>`}
      ${facts([[t('组织', 'Organization'), named(res, v.place)], [t('任务类型', 'Kind of work'), q.task_kind], ...(q.about_ref ? [[t('相关版本', 'About this version'), method(v, q.about_ref)] as [string, unknown]] : []), [t('谁能看到', 'Who can see it'), audience(res, q.audience, true)]])}${history(res, v, iso(q.entries))}
      ${v.nobody && !answered && html`<p>${t('现在没有可以处理它的人。它会留在这里，不会给更多人看。', 'Nobody can deal with it at the moment. It stays here and is shown to nobody else.')}</p>${q.audience === 'maintainers' && v.alone && alone(res, v.owner, v.place)}`}
      ${v.off ? html`<p>${t('这项功能目前关闭，暂时不能补充。你仍然可以撤回。', 'This is switched off at the moment, so nothing can be added. You can still take the question back.')}</p>` : (wanted ? html`<h2>${t('补充', 'Add something')}</h2>${add}` : unfolded(!!was, answered ? t('还没解决…', 'Still not right…') : t('补充…', 'Add something…'), add))}
      ${more(t('撤回这个问题…', 'Take this question back…'), form(me, v, html`<p>${t('文字会全部清除，不能恢复。', 'All of its text is erased and cannot be restored.')}</p>${button('withdraw', t('下一步：看看会怎样', 'Next: see what it means'), true)}`))}${nav(res, me)}`))
  }

  function keeperPage(res: Response, me: WebSession, v: QuestionView & { own: null }, tried?: Tried): void {
    const t = inLang(res), q = v.question, was = (n: string) => tried?.was(n) ?? '', yours = q['taken'] === 'by_you', free = q['taken'] !== 'by_another', settled = q['status'] === 'answered' && !!q['entries'].findLast((x: Obj) => x['what'] === 'answered')?.['ref'], act = free && !v.off, doing = was('step') === 'answer' || was('do') === 'answer', at = (step: string) => was('step') === step || was('do') === step, bad = (name: string, here: boolean): Wrong => wrong(res, tried, name, here)
    const texts = (x: Obj): Html[] => (x['entries'] as Obj[]).filter((y) => y['by'] === 'asker').map((y) => (y['text'] ? said(y['text']) : html`<span class="muted">${t('文字已清除', 'The text is gone')}</span>`))
    const other = (x: Obj): Html => html`<div class="preview">${texts(x).map((y) => html`<p>${y}</p>`)}</div>`
    const which = (must: boolean, w: Wrong) => html`${w.why}<label class="field">${must ? t('哪一个方法', 'Which method') : t('改正后的版本（还没批准就不选）', 'The corrected version (leave empty while it is not approved)')}<select name="ref"${w.field}><option value="">${t('请选择', 'Choose')}</option>${v.methods.map((m) => html`<option value="${m.ref}"${was('ref') === m.ref && html` selected`}>${t(z`${m.title}（${m.ref}）`, e`${m.title} (${m.ref})`)}</option>`)}</select></label>
      ${v.more && line('ref_other', t('不在上面？写它的编号', 'Not in the list? Write its number'), was('ref_other'), { max: 90, hint: 'skill@2' })}`
    const optional = (title: string, w: Wrong) => html`${w.why}<label class="field">${title}<textarea name="text" rows="3" maxlength="1000"${w.field}>${was('text')}</textarea></label>`
    const answer = (key: keyof typeof OUTCOMES): Html => {
      const o: { zh: string; en: string; ref?: true | 'may'; name?: true; text?: true | 'may' } = OUTCOMES[key], here = doing && was('outcome') === key
      return unfolded(here, html`${t(o.zh, o.en)}…`, form(me, v, html`<input type="hidden" name="outcome" value="${key}">${key === 'no_conclusion' && html`<p class="muted">${t('你知道答案的话，可以写在下面。要让答案成为方法，请对你的智能体说一声，让它分享。批准以后，再到这里选“已经有方法”。在那之前，这个问题会一直列在这里。', 'If you know the answer, you can write it below. To make it a method, ask your agent to share it. Once it is approved, come back and choose “There is a method for it”. Until then the question stays on the list.')}</p>`}${o.ref && which(o.ref === true, bad('ref', here))}${o.name && line('name', t('用哪个说法能找到它', 'The wording that finds it'), was('name'), { max: 60, required: true, wrong: bad('name', here) })}${o.text === true ? words('text', t('为什么（提问的人会看到）', 'Why (whoever asked reads it)'), was('text'), 1000, bad('text', here)) : o.text && optional(t('说明（可以不写）', 'A note (optional)'), bad('text', here))}${button('answer', t('下一步：核对', 'Next: look it over'))}`))
    }
    const asked = q['status'] === 'needs_more', state = settled ? t('已经答复。', 'It has been answered.') : q['status'] === 'answered' ? t('已经答复，但还没有方法。', 'It has been answered, but there is no method yet.') : !free ? t('另一位维护人正在处理。', 'Another maintainer is looking at it.')
      : yours ? asked ? t('这个问题由你处理。等提问的人补充。', 'You have taken it. It waits for whoever asked to add something.') : t('这个问题由你处理。', 'You have taken it.') : asked ? t('等提问的人补充。', 'It waits for whoever asked to add something.') : t('还没有人处理。', 'Nobody is looking at it yet.')
    send(res, t('成员留下的问题', 'A question somebody left'), notice(res, tried, html`<p class="note"><strong>${state}</strong></p>${history(res, v, q['entries'])}
      <p class="muted">${t('这里不显示是谁问的。请不要猜。', 'Who asked is not shown. Please do not guess.')}</p>${facts([[t('组织', 'Organization'), named(res, v.place)], [t('任务类型', 'Kind of work'), q['task_kind']], ...(q['about_ref'] ? [[t('相关版本', 'About this version'), method(v, q['about_ref'])] as [string, unknown]] : []), [t('谁能看到', 'Who can see it'), audience(res, q['audience'])]])}
      ${free && (yours ? form(me, v, button('release', t('放回，让别人处理', 'Release it for others'), true)) : act && q['status'] !== 'answered' && form(me, v, html`<p class="muted">${t('选“由我来处理”以后，别的维护人就不会重复处理。也可以直接在下面答复。', 'Then other maintainers do not work on it as well. You can also answer right away below.')}</p>${button('claim', t('由我来处理', 'I will deal with it'))}`))}
      ${!!v.group.length && html`<h2>${t('一起处理的问题', 'Dealt with together')}</h2>${v.group.map(other)}${act && form(me, v, button('split', t('把这个问题拿出来单独处理', 'Take this question out again'), true))}`}
      ${!!v.alike.length && html`<h2>${t('可能是同一个问题', 'Possibly the same question')}</h2>${v.alike.map((x) => html`${other(x)}${act && q['status'] !== 'answered' && x['status'] !== 'answered' && x['taken'] !== 'by_another' && unfolded(at('merge') && was('with') === x['question_id'], t('是同一个问题，一起答复…', 'It is the same one, answer them together…'), form(me, v, html`<input type="hidden" name="with" value="${x['question_id']}">${words('text', t('为什么是同一个问题（提问的人看不到）', 'Why it is the same (whoever asked does not see this)'), at('merge') ? was('text') : '', 1000, bad('text', at('merge') && was('with') === x['question_id']))}${button('merge', t('下一步：核对', 'Next: look it over'))}`))}`)}`}
      ${v.off && html`<p>${t('这项功能目前关闭，暂时不能处理或答复。', 'This is switched off at the moment, so no question can be taken or answered.')}</p>`}${act && html`<h2>${settled ? t('改一下答复', 'Change the answer') : t('答复', 'Answer')}</h2><p class="note">${t('每位提问人都会看到同一段答复。不要写明还有谁问过。', 'Everybody who asked sees the same answer. Do not say who else asked.')}</p>${Object.keys(OUTCOMES).map((k) => answer(k as keyof typeof OUTCOMES))}
        ${q['status'] !== 'answered' && html`<h2>${t('还答不了', 'Cannot be answered yet')}</h2>${unfolded(at('ask'), t('追问…', 'Ask back…'), form(me, v, html`${words('text', t('你想多了解什么', 'What you need to know'), at('ask') ? was('text') : '', 1000, bad('text', at('ask')))}${button('ask', t('下一步：核对', 'Next: look it over'))}`))}`}`}
      ${more(t('清除问题的文字…', 'Erase the question\'s text…'), form(me, v, html`<p>${t('只在文字里有密码、密钥或个人信息时使用。清除后不能恢复，提问的人可以重新写。', 'Only for a password, a key or personal data in the text. It cannot be restored. Whoever asked can write it again.')}</p>${button('erase', t('下一步：看看会怎样', 'Next: see what it means'), true)}`))}${nav(res, me)}`))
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
      const what = step === 'confirm' ? field(req, 'do') : step, text = field(req, 'text').trim(), ref = field(req, 'ref_other').trim() || field(req, 'ref'), entered = { text, ref, name: field(req, 'name').trim(), outcome: field(req, 'outcome'), with_question_id: field(req, 'with') }
      if (!['claim', 'release', 'split', ...Object.keys(SECOND)].includes(what)) return fail('INVALID', '请选择要做什么。')
      if (what === 'answer' && !Object.hasOwn(OUTCOMES, entered.outcome)) return fail('INVALID', '请选择要做什么。')
      const needs: { ref?: unknown; name?: unknown; text?: unknown } = what === 'answer' ? OUTCOMES[entered.outcome as keyof typeof OUTCOMES] : { text: ['ask', 'merge', 'add'].includes(what) }
      if (needs.ref === true && !ref) return fail('INVALID', '请选择一个方法。', { field: 'ref' })
      if (needs.name === true && !entered.name || needs.text === true && !text) return fail('INVALID', '请写出具体内容。', { field: needs.name === true && !entered.name ? 'name' : 'text' })
      const name: Step = what === 'add' ? 'leave_question' : what === 'withdraw' ? 'withdraw_question' : 'handle_question'
      const input: Obj = what === 'withdraw' ? { question_id: id } : what === 'add' ? { question_id: id, text } : { question_id: id, version: Number(field(req, 'version')), action: what, ...Object.fromEntries(Object.entries(entered).filter(([, x]) => x)) }
      if (SECOND[what] && step !== 'confirm') {
        // What a keeper said since this page was drawn is read first: adding to a question that is answered opens it again.
        if (what === 'add') { const now = await viewQuestion(env, me.userId, id); if (now.own && now.state !== field(req, 'state')) return fail('CONFLICT', CHANGED) }
        const { preview, digest } = await previewStep(env, me.userId, org, name, input), { title, yes } = SECOND[what]!, { 目标版本: ref, ...seen } = preview     // its name stands in the result
        return check(res, me, { title: t(...title), action, digest, yes: t(...yes), fields: [['do', what], ...kept(req, (n) => ['org', 'version', 'state', ...FIELDS].includes(n))], body: html`${shown(res, seen)}${!!ref && more(t('技术信息', 'Technical details'), shown(res, { 目标版本: ref }))}` })
      }
      await takeStep(env, me.userId, org, name, input, taking(req))
      if (what === 'withdraw') return send(res, t('已经撤回', 'Taken back'), html`<p>${t('这个问题已经撤回，文字已清除。', 'The question was taken back and its text is erased.')}</p>${ways(res)}`)
      res.redirect(303, action)
    })
  }))

  // ── A report ──────────────────────────────────────────────────────────────────────────────
  const HOW = { held: ['用过了，没有再出现', 'It was used and did not come back'], not_observed: ['用得太少，还说不准', 'Too little use to tell'], recurred: ['又出现了', 'It came back'] } as const
  async function reportPage(res: Response, me: WebSession, id: string, tried?: Tried): Promise<void> {
    const v = await viewReport(env, me.userId, id), t = inLang(res), i = v.issue, newer = v.newer?.replace(/^asset:/, ''), was = (n: string) => tried?.was(n) ?? '', ref = /^asset:(.+)$/.exec(i['target'])?.[1], closed = i['status'] === 'closed', conflict = i['issue_type'] === 'conflict'
    send(res, t('使用反馈', 'A report from use'), notice(res, tried, html`
      ${facts([[t('组织', 'Organization'), named(res, v.place)], [t('方法', 'Method'), ref ? html`<a href="/do/version/${ref}/${v.place.id}">${v.title ?? ref}</a>` : v.title ?? i['target']], [t('问题代号', 'Code of the problem'), i['issue_type']], [t('程度', 'Severity'), i['severity'] === 'critical' ? i['awaiting_confirmation'] ? t('严重，还没有确认', 'Critical, not confirmed yet') : t('严重', 'Critical') : t('一般', 'Normal')], [t('出现次数', 'Times seen'), i['occurrences']],
        [t('状态', 'Status'), closed ? t('已关闭', 'Closed') : i['status'] === 'reopened' ? t('关闭后又出现', 'Closed before, came back') : t('还没有处理', 'Not dealt with yet')], [t('第一次出现', 'First seen'), day(i['created_at'], tagOf(res))], ...(i['changed'] ? [[t('改了什么', 'What was changed'), said(i['changed'])] as [string, unknown]] : [])])}
      ${!!v.said.length && html`<h2>${t('使用的人写了什么', 'What people wrote')}</h2><p class="muted">${t('这里不显示是谁写的。', 'Who wrote it is not shown.')}</p>${v.said.map((f) => html`<div class="preview"><p>${said(f['note'])}</p>${f['counterexample'] && shown(res, { counterexample: f['counterexample'] })}</div>`)}`}
      ${v.due ? html`<h2>${t('后来怎样', 'How it went')}</h2><form method="post" action="/do/report/${id}">${csrf(me)}${once()}<input type="hidden" name="org" value="${v.place.id}"><input type="hidden" name="seen" value="${v.digest}">${group(t('你看到了什么', 'What you saw'), html`${Object.entries(HOW).map(([k, [zh, en]]) => option('result', k, t(zh, en), was('result')))}`, wrong(res, tried, 'result'))}
          ${words('note', t('你看了什么（一句话就可以）', 'What you looked at (one sentence is enough)'), was('note'), 500, wrong(res, tried, 'note'))}<p class="muted">${t('选“又出现了”会重新打开这个反馈。', '“It came back” opens this report again.')}</p>${button('follow', t('登记', 'Record it'))}</form>`
        : closed ? html`<p>${i['follow_up_result'] || !i['watch_until'] || !v.keeper ? t('这里没有需要你做的事。', 'There is nothing for you to do here.') : t(z`观察到 ${day(i['watch_until'], tagOf(res))}，之后由 ${i['follow_up_by']} 说说后来怎样。`, e`Watched until ${day(i['watch_until'], tagOf(res))}. After that ${i['follow_up_by']} says how it went.`)}</p>`
        : html`<h2>${t('怎么处理', 'What to do')}</h2>${conflict ? html`<p>${t('两份依据互相矛盾。目前要在 Claude Code 或 Codex 里通过 A2A Companion 决定保留哪一份。', 'Two pieces of evidence contradict each other. For now, deciding which one stays needs the A2A Companion in Claude Code or Codex.')} <a href="${COMPANION_SETUP}">${t('怎么设置', 'How to set it up')}</a></p><p>${t('已经在用的，请在那里说：', 'If you have it, say there:')}</p><p class="copy" tabindex="0">${t('列出互相矛盾的依据，我来决定保留哪一份', 'Show me the evidence that contradicts itself, I will decide which one stays')}</p>` : html`<p>${t('要改方法，请对你的智能体说：', 'To change the method, tell your agent:')}</p><p class="copy" tabindex="0">${t(z`给 ${ref ?? i['target']} 提一个修改，处理反馈 ${id}`, e`Suggest a change to ${ref ?? i['target']} that deals with report ${id}`)}</p><p>${t('改好以后：', 'Once that is done:')}</p><p class="copy" tabindex="0">${t(z`写明改了什么，两周后由我看看后来怎样，然后关闭反馈 ${id}`, e`Close report ${id}, say what was changed, and I will look in two weeks how it went`)}</p>
            ${!!newer && html`${facts([[t('后来批准的版本', 'Approved since then'), v.newer!.startsWith('asset:') ? html`<a href="/do/version/${newer}/${v.place.id}">${newer}</a>` : newer]])}<p>${t('如果它修好了这个问题，请改说：', 'If it solves this problem, say this instead:')}</p><p class="copy" tabindex="0">${t(z`写明改了什么，修好的版本是 ${newer}，两周后由我看看后来怎样，然后关闭反馈 ${id}`, e`Close report ${id}, say what was changed, name ${newer} as the version that solves it, and I will look in two weeks how it went`)}</p>`}`}`}${nav(res, me)}`))
  }
  r.get('/do/report/:id', signedIn(async (req, res, me) => reportPage(res, me, String(req.params['id']))))
  r.post('/do/report/:id', ...posted(async (req, res, me) => {
    const id = String(req.params['id']), result = field(req, 'result')
    await orAgain(req, res, (tried) => reportPage(res, me, id, tried), async () => {
      if (field(req, 'step') !== 'follow') return fail('INVALID', '请选择要做什么。')
      if (!Object.hasOwn(HOW, result)) return fail('INVALID', '请选择你看到了什么。', { field: 'result' })
      await takeStep(env, me.userId, field(req, 'org'), 'record_follow_up', { issue_id: id, result, note: field(req, 'note').trim() }, taking(req))
      res.redirect(303, `/do/report/${id}`)
    })
  }))
  return r
}
