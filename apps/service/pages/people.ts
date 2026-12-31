/**
 * Pages about belonging: /do/people, where an owner removes a member and says who looks after what nobody does, and /do/leave/<organization>,
 * where anybody leaves. /do/close/<organization> closes one that nobody else belongs to, and takes that back. All show first what it means, and do only what was shown. No scripts.
 */
import express, { type Response } from 'express'
import type { Env } from '#core/types.ts'
import { fail } from '#core/errors.ts'
import { previewStep, previewSteps, RESUMED, takeStep, viewEnd, viewPeople } from '#domain/act.ts'
import { leaveHere, viewLeaving } from '#domain/connect.ts'
import { day, html, strong, type Html } from '../html.ts'
import { inLang, tagOf } from '../language.ts'
import type { WebSession } from '../login.ts'
import { e, many, z } from '../texts.ts'
import { pieces, type PageKit, type Tried, type Wrong } from './act.ts'
import { nothingMore } from './confirm.ts'
import { oneAfterAnother } from './row.ts'

/** How many things are handed over in one go. The page comes back with the rest. */
const AT_ONCE = 50

export function peoplePages(env: Env, kit: PageKit): express.Router {
  const r = express.Router(), { send, field, signedIn, posted, csrf } = kit, { inOrg, ours, rights, facts, shown, option, more, group, wrong, notice, choose, orAgain, taking, check, kept, once } = pieces(kit)
  const list = (xs: unknown[]): Html => html`<ul>${xs.map((x) => html`<li>${x}</li>`)}</ul>`

  // ── Members, and what nobody looks after ──────────────────────────────────────────────────
  async function peoplePage(res: Response, me: WebSession, org: string | undefined, tried?: Tried, done?: Html): Promise<void> {
    const v = await viewPeople(env, me.userId, org), t = inLang(res), title = t('组织成员', 'Organization members')
    if ('choose' in v) return choose(res, title, v.choose, (id) => `/do/people/${id}`)
    const was = (name: string) => tried?.was(name) ?? '', action = `/do/people/${v.place.id}`, now = v.needs.slice(0, AT_ONCE)
    const nobody = wrong(res, tried, 'keeper'), who = (name: string, label: Html | string, none: string, bad: Wrong = {}) => html`${bad.why}<label class="field">${label}<select name="${name}"${bad.field}><option value="">${none}</option>${v.keepers.map((k) => html`<option value="${k.id}"${was(name) === k.id && html` selected`}>${k.id === me.userId ? t(z`${k.name}（我自己）`, e`${k.name} (me)`) : k.name}</option>`)}</select></label>`
    send(res, title, notice(res, tried, html`${done && html`<div class="note" role="status">${done}</div>${!now.length && nothingMore(tagOf(res))}`}${inOrg(res, v.place)}<p>${t('这里列出组织里的人。邀请、移除成员，或选择内容由谁维护，也在这里做。', 'These are the people in the organization. Here you also invite or remove somebody, and say who looks after what.')}</p>
      ${!!now.length && html`<h2 id="needs">${t('这些内容现在没有维护人', 'These have no maintainer now')}</h2><p>${t('它们照常可以使用，但没有人批准新版本、处理修改建议。请指定一位。', 'They work as before, but nobody approves new versions or decides on suggested changes. Choose somebody.')}</p>
        ${v.needs.length > now.length && html`<p>${t(z`共 ${v.needs.length} 项，这里先列出 ${now.length} 项。`, e`${v.needs.length} in all. These are the first ${now.length}.`)}</p>`}<form method="post" action="${action}">${csrf(me)}
        ${now.length === 1 ? who(`to:${now[0]!.type}:${now[0]!.id}`, now[0]!.title!, t('请选择', 'Choose'), nobody) : html`${list(now.map((x) => x.title))}${who('all', t('全部交给', 'All of them go to'), t('请选择', 'Choose'), nobody)}
        ${more(t('逐项指定…', 'Choose for each…'), html`${now.map((x) => who(`to:${x.type}:${x.id}`, x.title!, t('和上面选的一样', 'Same as above')))}`)}`}
        <div class="actions"><button${!!was('member') && html` class="plain"`} name="step" value="assign">${t('下一步：核对', 'Next: look it over')}</button></div></form>`}
      ${!!v.hidden && html`<p>${t(z`另有 ${v.hidden} 项你看不到内容的资料也没有维护人或负责人。这里不显示它们的名称。`, many(v.hidden, e`1 more that you may not see has no maintainer or person responsible either. Its name is not shown here.`, e`${v.hidden} more that you may not see have no maintainer or person responsible either. Their names are not shown here.`))}</p>`}
      ${!!v.rewrite.length && html`<h2>${t('写明的负责人已经离开组织', 'The person named as responsible has left the organization')}</h2>${list(v.rewrite)}<p>${t('请对你的智能体说：“给这份资料提一个修改，把负责人换成……”。', 'Tell your agent: “Suggest a change to this resource that names … as the person responsible”.')}</p>`}
      ${!!now.length && html`<h2>${title}</h2>`}${v.members.length ? facts(v.members.map((m) => [strong(m.alias, tagOf(res)), rights(res, m.permissions)])) : html`<p>${t('组织里没有其他成员。', 'There are no other members.')}</p>`}
      <p><a class="button plain" href="/do/invite/${v.place.id}">${t('邀请成员、调整权限', 'Invite and set permissions')}</a></p>
      <p class="links"><a href="/do/licenses/${v.place.id}">${t('许可', 'Licenses')}</a><a href="/do/access">${t('谁可以打开受限的内容', 'Who may open restricted content')}</a><a href="/do/recommend">${t('推荐哪个版本', 'Which version is recommended')}</a><a href="/do/exports/${v.place.id}">${t('导出组织的资料', 'Export the organization\'s content')}</a></p>
      ${!!v.members.length && more(html`${t('移除成员', 'Remove a member')}…`, html`<form method="post" action="${action}">${csrf(me)}
        ${group(t('选择一位成员', 'Choose a member'), html`${v.members.map((m) => option('member', m.id, m.alias, was('member'), rights(res, m.permissions)))}`, wrong(res, tried, 'member'))}${v.more && html`<p class="muted">${t('这里只列出前 100 位成员。', 'Only the first 100 members are listed here.')}</p>`}
        <div class="actions"><button class="plain" name="step" value="remove">${t('下一步：看看会怎样', 'Next: see what it means')}</button></div></form>`, !!tried && (!!was('member') || !nobody.why))}
      <p class="muted">${t('还有人维护的内容，也可以换一位维护人。请对你的智能体说：“以后由……维护……”。', 'Something that still has a maintainer can go to another one, too. Tell your agent: “From now on … looks after …”.')}</p>
      <p class="links"><a href="/do/leave/${v.place.id}">${t('退出这个组织…', 'Leave this organization…')}</a></p>`))
  }
  r.get(['/do/people', '/do/people/:org'], signedIn(async (req, res, me) => peoplePage(res, me, req.params['org'] as string | undefined)))
  r.post('/do/people/:org', ...posted(async (req, res, me) => {
    const org = String(req.params['org']), step = field(req, 'step'), t = inLang(res), action = `/do/people/${org}`, ONE = /^to:(asset|capability):(.+)$/
    await orAgain(req, res, (tried) => peoplePage(res, me, org, tried), async () => {
      if (step === 'edit') return peoplePage(res, me, org, { was: (n) => field(req, n) })
      const member = field(req, 'member')
      if (step === 'remove' || step === 'confirm' && member) {
        if (!member) return fail('INVALID', '请选择一位成员。', { field: 'member' })
        if (step === 'remove') {
          const { preview, digest } = await previewStep(env, me.userId, org, 'remove_member', { user_id: member })
          return check(res, me, { title: t('请核对：移除成员', 'Please check: remove a member'), action, digest, removes: true, yes: t('确认移除', 'Yes, remove'), fields: [['member', member]], body: html`${shown(res, preview)}${!!preview['由其维护'] && html`<p>${t('移除以后，你可以马上选择这些内容以后由谁维护。', 'Right after that you can say who looks after these from now on.')}</p>`}` })
        }
        await takeStep(env, me.userId, org, 'remove_member', { user_id: member }, taking(req))
        return peoplePage(res, me, org, undefined, html`<p>${t('已移除。对方在这个组织的访问已经结束，其他组织不受影响。', 'Removed. Their access to this organization has ended. Their other organizations are not affected.')}</p>`)
      }
      if (step !== 'assign' && step !== 'confirm') return fail('INVALID', '请选择要做什么。')
      const each = kept(req, (n) => ONE.test(n)), all = field(req, 'all'), v = step === 'assign' && all ? await viewPeople(env, me.userId, org) : null
      const to = new Map(v && 'needs' in v ? v.needs.slice(0, AT_ONCE).map((x) => [`to:${x.type}:${x.id}`, all]) : []); for (const [n, id] of each) if (id) to.set(n, id)
      const inputs = [...to].map(([n, user_id]) => { const [, type, id] = ONE.exec(n)!; return { type, id, user_id } })
      if (!inputs.length) return fail('INVALID', '请选择由谁维护。', { field: 'keeper' })
      if (step === 'assign') {
        const { previews, digest } = await previewSteps(env, me.userId, org, 'assign_maintainer', inputs)
        return check(res, me, { title: t('请核对：内容由谁维护', 'Please check: who looks after what'), action, digest, yes: t('确认指定', 'Yes, hand over'), fields: [...to, ...(all ? [['all', all] as [string, string]] : [])], body: html`${facts(previews.map((p) => { const next = strong(p['after'], tagOf(res)); return [p['title'], html`${p['before'] ? t(z`现在：${p['before']}`, e`Now: ${p['before']}`) : t('现在：没有维护人', 'Now: nobody')}<br>${t(z`以后：${next}`, e`From now on: ${next}`)}`] }))}
          <p>${t('新的维护人以后批准新版本、处理修改建议。已有的版本和历史不变。新的维护人也能给自己和别人开通所接手内容的受限版本，包括你看不到的版本。', 'From then on the new maintainer approves new versions and decides on suggested changes. Versions and history stay as they are. The new maintainer can also give themselves and others access to the restricted versions of what they take over, including those you cannot see.')}</p>` })
      }
      await takeStep(env, me.userId, org, 'assign_maintainer', inputs, taking(req))
      return peoplePage(res, me, org, undefined, html`<p>${t('这些内容现在由新的维护人维护。', 'The new maintainer looks after these now.')}</p>`)
    })
  }))

  // ── Leaving ───────────────────────────────────────────────────────────────────────────────
  /** Said whether they just left, left before or were removed: there is nothing more to do. */
  const gone = (res: Response, name?: string): void => {
    const t = inLang(res)
    send(res, t('你已不在这个组织', 'You are no longer in this organization'), html`<p>${name ? t(z`你已退出「${name}」。你所有智能体在那里的访问都已结束。`, e`You have left “${name}”. Your access there has ended in every agent.`) : t('你在这个组织的访问已经结束。', 'Your access to this organization has ended.')} ${t('其他组织不变。要再加入，需要新的邀请。', 'Your other organizations have not changed. To come back you need a new invitation.')}</p>${nothingMore(tagOf(res))}`)
  }
  async function leavePage(res: Response, me: WebSession, org: string, tried?: Tried): Promise<void> {
    const v = await viewLeaving(env, me.userId, org), t = inLang(res)
    if (!v) return gone(res)
    if (v.last && v.alone) return send(res, t('退出组织', 'Leave an organization'), notice(res, tried, html`${inOrg(res, v.org)}
      <p>${t('这个组织只有你一个人，所以不能直接退出。不再需要它，可以把它注销。', 'You are the only one in this organization, so you cannot simply leave. If you no longer need it, you can close it.')}</p><p><a class="button plain" href="/do/close/${v.org.id}">${t('注销这个组织…', 'Close this organization…')}</a></p>
      <p class="links"><a href="/do/invite/${v.org.id}">${t('先邀请别人接手', 'Invite somebody to take over first')}</a><a href="/connections">${t('不退出', 'Stay')}</a></p>`))
    const p = v.preview as Record<string, any>, copies = (p['可先下载的版本'] ?? []) as { ref: string; title: string }[], titles = (p['维护的内容'] ?? []) as string[], unseen = (p['未列出名称的项数'] ?? 0) as number, further = p['由你维护'] - unseen - titles.length
    send(res, t('退出组织', 'Leave an organization'), notice(res, tried, html`${inOrg(res, v.org)}
      ${v.last && html`<div class="warn"><p>${t('你是最后一位所有者，所以现在不能退出。请先指定另一位所有者。', 'You are the last owner, so you cannot leave now. Appoint another owner first.')}</p><p><a class="button" href="/do/invite/${v.org.id}?members=1#members">${t('指定另一位所有者', 'Appoint another owner')}</a></p></div>`}
      <h2>${t('退出以后', 'After you leave')}</h2>${list([t('你在这个组织的访问立即结束，每个智能体都一样。', 'Your access to this organization ends at once, in every agent.'), v.org.closing ? t('已批准的内容留在组织，直到组织被删除，并继续显示你的名字。', 'Approved content stays with the organization until that is deleted, and goes on showing your name.') : t('已批准的内容留在组织，同事照常使用，并继续显示你的名字。', 'Approved content stays with the organization, colleagues go on using it, and it goes on showing your name.'), t('你发出的反馈、问题记录、回访结果、工作流的检查说明和试用方法的结果也会保留。你复查旧工作时写的备注会清除。', 'What you sent stays too: feedback, issue records, results of follow-ups, notes on workflow checks, and results of trying out a method. Notes you wrote when you looked at old work again are erased.'), t('你的其他组织和其他连接不变。', 'Your other organizations and connections do not change.'), t('已经读到、复制或下载到本地的内容无法远程收回。', 'What was already read, copied or downloaded cannot be taken back.'), t('要再加入，需要新的邀请。', 'To come back you need a new invitation.')])}
      ${!!p['注意'] && html`<p class="note">${oneAfterAnother((p['注意'] as string[]).map((x) => ours(res, x)), tagOf(res))}</p>`}
      ${!v.last && !!copies.length && html`<h2>${t('可以先下载', 'You may want to download first')}</h2><p>${t(z`你提交过的 ${p['可先下载的版本数']} 个版本，许可允许下载。退出后不能再下载。需要哪个，就对你的智能体说：“下载 ${copies[0]!.ref}”。`, e`Versions you submitted and may download: ${p['可先下载的版本数']}. After you leave you cannot. For one you want to keep, tell your agent: “Download ${copies[0]!.ref}”.`)}</p>${list(copies.map((c) => html`${c.title}<br><small class="muted">${c.ref}</small>`))}`}
      ${!v.last && !!p['由你维护'] && html`<h2>${t('由你维护', 'You look after')}</h2><p>${t(z`${p['由你维护']} 项。退出后，由所有者选择以后由谁维护。`, e`${p['由你维护']} in all. After you leave, an owner says who takes them over.`)}</p>${!!titles.length && list(titles)}${further > 0 && html`<p>${t(z`还有 ${further} 项。`, e`And ${further} more.`)}</p>`}`}
      ${!v.last && !!p['转给维护人和所有者的回访数'] && html`<p>${t(z`你答应过的 ${p['转给维护人和所有者的回访数']} 次回访会转给维护人和所有者。`, e`Follow-ups you promised that pass to the maintainers and owners: ${p['转给维护人和所有者的回访数']}.`)}</p>`}
      ${!v.last && !!v.questions.length && html`<h2>${t('你的提问', 'Your questions')}</h2><p>${t('退出后会一起撤回。', 'They are taken back when you leave.')}</p>${list(v.questions)}`}
      ${!v.last && !!v.requests.length && html`<h2>${t('你请同事决定的事', 'What you asked colleagues to decide')}</h2><p>${t('退出后会一起撤回，对方的答复也会清除。', 'They are taken back when you leave, and the answers to them are erased.')}</p>${list(v.requests)}`}
      ${!v.last && !!p['一起撤回的提案'] && html`<h2>${t('还没有接受的提案', 'Proposals nobody has accepted yet')}</h2><p>${t(z`${p['一起撤回的提案数']} 份。退出后会一起撤回，文字会清除。`, e`${p['一起撤回的提案数']} in all. They are withdrawn when you leave, and their text is erased.`)}</p>${list(p['一起撤回的提案'] as string[])}`}
      ${!v.last && html`<form method="post" action="/do/leave/${v.org.id}">${csrf(me)}<input type="hidden" name="seen" value="${v.digest}"><div class="actions final"><button class="plain" name="step" value="leave">${t('确定退出', 'Yes, leave')}</button><a class="button plain" href="/connections">${t('不退出', 'Stay')}</a></div></form>`}`))
  }
  r.get('/do/leave/:org', signedIn(async (req, res, me) => leavePage(res, me, String(req.params['org']))))
  r.post('/do/leave/:org', ...posted(async (req, res, me) => {
    const org = String(req.params['org'])
    await orAgain(req, res, (tried) => leavePage(res, me, org, tried), async () => { gone(res, (await leaveHere(env, me.userId, org, field(req, 'seen')))?.org_name) })
  }))

  // ── Closing ───────────────────────────────────────────────────────────────────────────────
  const KEPT_FOR = [7, 30, 90]
  /** What an owner can still do about an organization that is being closed, that stands still since, or that nobody else belongs to. `done`: what they did just now. */
  async function closePage(res: Response, me: WebSession, orgId?: string, tried?: Tried, done?: 'closed' | 'cancelled' | 'resumed'): Promise<void> {
    const v = await viewEnd(env, me.userId, orgId), t = inLang(res)
    if ('choose' in v) return choose(res, t('注销这个组织？', 'Close this organization?'), v.choose, (id) => `/do/close/${id}`)
    const org = v.place.id, action = `/do/close/${org}`, form = (body: Html, plain: boolean, step: string, text: Html | string) => html`<form method="post" action="${action}">${csrf(me)}${once()}${body}<div class="actions"><button${plain && html` class="plain"`} name="step" value="${step}">${text}</button></div></form>`
    if (v.place.closing) return send(res, done ? t('已开始注销', 'Closing has started') : t('取消注销？', 'Keep this organization after all?'), notice(res, tried, html`${inOrg(res, { id: org, name: v.place.name })}
      <p>${t(z`内容保留到 ${day(v.place.closing.until, tagOf(res))}。之后没有人能再查看，由服务运营方删除。在那之前，你可以取消注销。`, e`Its content is kept until ${day(v.place.closing.until, tagOf(res))}. After that nobody can read it, and the operator of the service deletes it. Until then you can cancel this.`)}</p>${done && nothingMore(tagOf(res))}
      ${form(html``, !!done, 'cancel', t('取消注销', 'Cancel closing'))}<p class="links"><a href="/do/leave/${org}">${t('现在就退出这个组织…', 'Leave this organization now…')}</a></p>`))
    const close = form(html`<p>${t('新增、修改、导出和业务连接会马上停止。内容先保留一段时间，在那之前可以取消。', 'Adding, changing, exports and business connections stop at once. The content is kept for a while, and until then you can cancel this.')} <a href="/do/exports/${org}">${t('先导出资料', 'Export the content first')}</a></p>
      ${group(t('内容保留多久？', 'How long shall the content be kept?'), html`${KEPT_FOR.map((n) => option('days', String(n), t(z`${n} 天`, many(n, e`1 day`, e`${n} days`)), tried?.was('days') ?? ''))}`, wrong(res, tried, 'days'))}`, true, 'close', t('下一步：核对', 'Next: look it over'))
    if (v.paused) return send(res, t('恢复使用？', 'Use it again?'), notice(res, tried, html`${done === 'cancelled' && html`<p>${t('注销已取消。还差一步：恢复使用。', 'Closing is cancelled. One step is left: use it again.')}</p>`}${inOrg(res, v.place)}<p>${t('新增、修改、导出或业务连接现在停着。', 'Adding, changing, exports or business connections are stopped now.')}</p>
      ${form(html`<input type="hidden" name="seen" value="${(await previewStep(env, me.userId, org, 'set_org_controls', { ...RESUMED })).digest}">`, false, 'resume', t('恢复使用', 'Use it again'))}<p class="muted">${t('成员自动查找要另外开启，在“我的连接”里。', 'Automatic lookup by members is switched on separately, on “My connections”.')}</p>${v.alone && more(html`${t('注销这个组织…', 'Close this organization…')}`, close)}`))
    if (done) return send(res, t('已恢复使用', 'In use again'), html`${inOrg(res, v.place)}${nothingMore(tagOf(res))}<p class="muted">${t('成员自动查找要另外开启，在“我的连接”里。', 'Automatic lookup by members is switched on separately, on “My connections”.')} <a href="/connections">${t('我的连接', 'My connections')}</a></p>`)
    send(res, t('注销这个组织？', 'Close this organization?'), notice(res, tried, html`${inOrg(res, v.place)}${v.alone ? close : html`<p>${t('组织里还有其他成员，所以不能在这里注销。请先移除他们，或者请另一位所有者接手后退出。', 'Others belong to this organization, so it cannot be closed here. Remove them first, or let another owner take over and leave.')}</p><p><a class="button" href="/do/people/${org}">${t('组织成员', 'Organization members')}</a></p>`}`))
  }
  r.get(['/do/close', '/do/close/:org'], signedIn(async (req, res, me) => closePage(res, me, req.params['org'] as string | undefined)))
  r.post('/do/close/:org', ...posted(async (req, res, me) => {
    const org = String(req.params['org']), step = field(req, 'step'), t = inLang(res), days = field(req, 'days'), input = { keep_days: Number(days) }
    await orAgain(req, res, (tried) => closePage(res, me, org, tried), async () => {
      if (step === 'edit') return closePage(res, me, org, { was: (n) => field(req, n) })
      if (step === 'cancel') { await takeStep(env, me.userId, org, 'cancel_org_closure', {}, taking(req)); return closePage(res, me, org, undefined, 'cancelled') }
      if (step === 'resume') { await takeStep(env, me.userId, org, 'set_org_controls', { ...RESUMED }, taking(req)); return closePage(res, me, org, undefined, 'resumed') }
      if (step !== 'close' && step !== 'confirm') return fail('INVALID', '请选择要做什么。')
      if (!KEPT_FOR.includes(input.keep_days)) return fail('INVALID', '请选择内容保留多久。', { field: 'days' })
      if (step === 'close') {
        const { preview, digest } = await previewStep(env, me.userId, org, 'request_org_closure', input)
        return check(res, me, { title: t('请核对：注销组织', 'Please check: close the organization'), action: `/do/close/${org}`, digest, removes: true, yes: t('确认注销', 'Yes, close it'), fields: [['days', days]], body: shown(res, preview) })
      }
      await takeStep(env, me.userId, org, 'request_org_closure', input, taking(req)); return closePage(res, me, org, undefined, 'closed')
    })
  }))
  return r
}
