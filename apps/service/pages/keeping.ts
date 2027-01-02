/**
 * Four pages for what an agent may only point to: /do/exports and /do/licenses for owners, /do/access and /do/recommend for whoever maintains
 * something. Each shows what there is, then on a second page all of what would be done, and does only that. No scripts.
 */
import express, { type Request, type Response } from 'express'
import type { Env } from '#core/types.ts'
import { fail } from '#core/errors.ts'
import { newId } from '#core/util.ts'
import { previewStep, takeStep, type Step } from '#domain/act.ts'
import { viewAccess, viewCapabilities, viewExports, viewLicenses, viewRecommended, viewRestricted, type Recommended } from '#domain/keeping.ts'
import { copyable } from './copyable.ts'
import { closingNote, describe, forPage, html, RULES, when, WORDS, strong, type Html } from '../html.ts'
import { inLang, tagOf } from '../language.ts'
import type { WebSession } from '../login.ts'
import { e, z } from '../texts.ts'
import { headline, nothingMore } from './confirm.ts'
import { pieces, type PageKit, type Tried, type Wrong } from './act.ts'
import { exported } from './filled.ts'
import { apart, inARow, ofOurs } from './row.ts'

type Obj = Record<string, any>
type Text = string | Html
type Two = readonly [zh: string, en: string]
const EXPORTS: Two = ['导出组织的资料', 'Export the organization\'s content'], LICENSES: Two = ['许可', 'Licenses'], ACCESS: Two = ['谁可以打开受限的内容', 'Who may open restricted content'], RECOMMEND: Two = ['推荐哪个版本', 'Which version is recommended']
/** Why an export stopped. Any other reason is one of ours that the person can do nothing about. */
const STOPPED: Record<string, Two> = {
  cancelled: ['已取消。', 'Cancelled.'], rights_changed: ['导出以后，有内容的权限或许可变了，所以这个文件不能再下载。请重新导出。', 'Permissions or licenses changed after this was made, so the file can no longer be downloaded. Export again.'],
  requester_access_changed: ['发起人的权限变了。请重新导出。', 'The permissions of whoever asked for it have changed. Export again.'], connection_revoked: ['发起时用的智能体连接已经断开。请重新导出。', 'The agent connection it was asked for with has ended. Export again.'],
  content_changed: ['做文件的时候，有共用的表格或长文改过了，现在提到了不能带走的内容。请重新导出。', 'While the file was being made, a shared table or long text was changed and now names something that has to stay. Export again.'],
  content_erased: ['导出以后，所有者彻底删掉了其中的内容，所以这个文件不能再下载。请重新导出。', 'An owner erased something in it for good after this was made, so the file can no longer be downloaded. Export again.'],
  exports_paused: ['组织暂停了导出。', 'The organization has paused exports.'], content_check_failed: ['下面这些内容没有通过安全检查，所以没有做成文件。', 'These did not pass the safety check, so no file was made.'],
}
const CAN: [key: string, zh: string, en: string][] = [['can_read', '阅读', 'Read'], ['can_modify', '修改', 'Change'], ['can_download', '下载', 'Download'], ['can_export', '随组织导出', 'Take out with an export']]
const ACTIONS = WORDS['actions']!
const STATE: Record<Recommended['state'], Two> = { active: ['正在推荐', 'Recommended now'], suspended: ['已暂停推荐', 'Paused'], quarantined: ['已隔离，重新检查通过后才能恢复', 'Quarantined until it passes a new check'], retired: ['已停用', 'Retired'] }
const CHANGES: Record<string, { name: Two; note: Two }> = {
  suspend: { name: ['暂停推荐', 'Pause it'], note: ['以后可以再推荐。', 'It can be recommended again later.'] },
  rollback: { name: ['退回旧版本', 'Go back to an earlier version'], note: ['请在下面选择。旧版本现在也不能用的话，就只暂停。', 'Choose it below. If that one cannot be used now either, this only pauses.'] },
  quarantine: { name: ['出了严重问题，立即隔离', 'Serious problem: quarantine it now'], note: ['要重新检查通过才能恢复。', 'It comes back only after it passes a new check.'] },
  retire: { name: ['在这里不再使用', 'Stop using it here'], note: ['适合已经过时的做法。', 'For something that is out of date.'] },
}
/** A day as the browser's own field writes it, in the time that the pages use, and its last second. */
const dayOf = (at: string | Date | null | undefined): string => (at ? new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date(at)) : '')
const endOf = (day: string): string => (/^\d{4}-\d\d-\d\d$/.test(day) ? `${day}T23:59:59+08:00` : fail('INVALID', '日期写得不完整。', { field: 'until' }))

export function keepingPages(env: Env, kit: PageKit): express.Router {
  const r = express.Router(), { send, field, signedIn, posted, csrf } = kit, { named, inOrg, ours, checking, codeName, kindName, statusName, facts, shown, more, go, option, tick, words, line, group, wrong, once, notice, choose, orAgain, taking, check, kept } = pieces(kit)
  const note = (done?: Html | false): Html | false => !!done && html`<p class="note" role="status">${done}</p>`
  const date = (name: string, title: Text, was: string, w: Wrong): Html => html`${w.why}<label class="field">${title}<input type="date" name="${name}" value="${was}"${w.field}></label>`
  const select = (name: string, title: Text, was: string, from: [value: string, label: Text][], none?: Text, w: Wrong = {}): Html => html`${w.why}<label class="field">${title}<select name="${name}"${none === undefined && html` required`}${w.field}>${none !== undefined && html`<option value="">${none}</option>`}${from.map(([v, l]) => html`<option value="${v}"${v === was && html` selected`}>${l}</option>`)}</select></label>`
  /** A version and what it stands at. */
  const standing = (res: Response, name: Html, status: string): Html => { const at = statusName(res, status); return inLang(res)(z`${name}（${at}）`, e`${name} (${at})`) }
  const next = (res: Response): Html => html`${inLang(res)('下一步：核对', 'Next: look it over')}`
  /** The second page: what the operation says it would do, and the same form again. */
  async function lookOver(req: Request, res: Response, me: WebSession, o: { org: string; name: Step; input: Obj; action: string; yes: Two; keep: (n: string) => boolean; set?: Obj; after?: Html; /** Where the name of the operation says too little. */ title?: Two; removes?: boolean }): Promise<void> {
    const { preview, digest } = await previewStep(env, me.userId, o.org, o.name, o.input), t = inLang(res)
    if (Array.isArray(preview['变化']) && !preview['变化'].length) return fail('INVALID', '没有改动。')
    check(res, me, { title: o.title ? t(...o.title) : checking(res, o.name), removes: o.removes, action: o.action, yes: t(...o.yes), digest, fields: [...kept(req, (n) => o.keep(n) && !(o.set && n in o.set)), ...Object.entries(o.set ?? {}) as [string, string][]], body: html`${o.name === 'request_export' ? exported(res, preview, { shown, more }) : shown(res, forPage(o.name, preview, tagOf(res)) as Obj)}${o.after}` })
  }

  // ── Exports ───────────────────────────────────────────────────────────────────────────────
  const KINDS = Object.keys(WORDS['kind']!)
  function oneExport(res: Response, me: WebSession, x: Obj & { mine: boolean }, action: string, first: boolean): Html {
    const t = inLang(res), until = when(new Date(x['expires_at']), tagOf(res)), live = ['queued', 'building', 'ready'].includes(x['status']), problems = (x['problems'] ?? []) as { ref: string; rules: string[] }[]
    const state = x['status'] === 'ready' ? t('可以下载', 'Ready to download') : live ? t('正在准备', 'Being prepared') : x['status'] === 'expired' ? t('已过期，文件已删除', 'Expired, the file is deleted') : t(...STOPPED[x['reason']] ?? ['没有做成文件。请重新导出。', 'No file could be made. Export again.'] as const)
    return html`${facts([[t('发起时间', 'Asked for'), when(new Date(x['requested_at']), tagOf(res))], [t('状态', 'Status'), html`<strong>${state}</strong>`], ...(live ? [[t('保留到', 'Kept until'), until] as [string, string]] : []), ...(x['contents'] ? [[t('版本数', 'Versions'), x['contents'].versions] as [string, number]] : [])])}
      ${!!problems.length && html`<ul>${problems.map((p) => { const why = ofOurs(p.rules.map((k) => codeName(res, RULES, k)), tagOf(res)); return html`<li>${t(z`${p.ref}：${why}`, e`${p.ref}: ${why}`)}</li>` })}</ul>`}
      ${x['status'] === 'ready' && (x.mine ? html`<p><a class="button${!first && ' plain'}" href="/exports/${x['export_id']}">${t('去下载', 'Go to the download')}</a></p>` : html`<p>${t('只有发起的那位所有者可以下载。需要的话，请自己导出一份。', 'Only the owner who asked for it can download it. If you need one, make your own.')}</p>`)}
      ${live && more(t('取消这次导出…', 'Cancel this export…'), html`<form method="post" action="${action}">${csrf(me)}${once()}<input type="hidden" name="export" value="${x['export_id']}"><p>${t('文件会删除，不能再下载。已经下载的无法收回。', 'The file is deleted and can no longer be downloaded. Copies already downloaded cannot be taken back.')}</p><div class="actions"><button class="plain" name="step" value="cancel">${t('确定取消', 'Yes, cancel it')}</button></div></form>`)}`
  }
  async function exportsPage(res: Response, me: WebSession, org: string | undefined, tried?: Tried): Promise<void> {
    const v = await viewExports(env, me.userId, org), t = inLang(res)
    if ('choose' in v) return choose(res, t(...EXPORTS), v.choose, (id) => `/do/exports/${id}`)
    const action = `/do/exports/${v.place.id}`, was = (n: string) => tried?.was(n) ?? '', some = KINDS.some((k) => was(`kind:${k}`))
    // One that was asked for goes first: to be fetched, or to be looked at again in a few minutes. Asking for another is folded away then.
    const coming = !v.paused && v.exports.some((x) => ['queued', 'building'].includes(x['status'])), ready = v.paused || coming ? undefined : v.exports.find((x) => x['status'] === 'ready' && x.mine), waits = !tried && (!!ready || coming)
    const ask = html`<p>${t('把组织允许带出的资料做成一个文件。先给你看里面有什么，你确认后才开始。', 'Makes one file of everything the organization allows to be taken out. You first see what is in it, and it starts only when you confirm.')}</p>
        <form method="post" action="${action}">${csrf(me)}<details${some && html` open`}><summary>${t('只要其中几类…', 'Only some kinds…')}</summary><fieldset><legend>${t('选了哪些就只导出哪些', 'Only what you tick is exported')}</legend>${KINDS.map((k) => tick(`kind:${k}`, kindName(res, k), was(`kind:${k}`)))}</fieldset></details>
          <div class="actions"><button${waits && html` class="plain"`} name="step" value="ask">${t('下一步：看看里面有什么', 'Next: see what is in it')}</button></div></form>`
    send(res, t(...EXPORTS), notice(res, tried, html`${inOrg(res, v.place)}
      ${v.paused ? html`<p class="warn">${t('组织暂停了导出，现在不能导出，也不能下载。', 'The organization has paused exports. Nothing can be exported or downloaded now.')}</p>` : !waits && ask}
      ${coming ? html`<p>${t('文件正在准备，通常几分钟就好。', 'The file is being prepared. It usually takes a few minutes.')}</p><p><a class="button${!waits && ' plain'}" href="${action}">${t('再看一次', 'Look again')}</a></p>` : waits && html`<p>${t('文件准备好了，可以下载。', 'The file is ready to download.')}</p>`}
      ${!!v.exports.length && html`${!waits && html`<h2>${t('以前的导出', 'Exports so far')}</h2>`}${[...v.exports].sort((x, y) => Number(y === ready) - Number(x === ready)).map((x) => oneExport(res, me, x, action, waits && x === ready))}${v.more && html`<p class="muted">${t('这里只列出最近 20 次。', 'Only the latest 20 are listed here.')}</p>`}`}${waits && more(t('再导出一份…', 'Export once more…'), ask)}`))
  }
  r.get(['/do/exports', '/do/exports/:org'], signedIn(async (req, res, me) => exportsPage(res, me, req.params['org'] as string | undefined)))
  r.post('/do/exports/:org', ...posted(async (req, res, me) => {
    const org = String(req.params['org']), step = field(req, 'step'), action = `/do/exports/${org}`, kinds = KINDS.filter((k) => field(req, `kind:${k}`) === 'yes'), input = { scope: kinds.length ? { kinds } : 'all' }, t = inLang(res)
    await orAgain(req, res, (tried) => exportsPage(res, me, org, tried), async () => {
      if (step === 'edit') return exportsPage(res, me, org, { was: (n) => field(req, n) })
      if (step === 'ask') return lookOver(req, res, me, { org, name: 'request_export', input, action, yes: ['确认导出', 'Yes, export'], keep: (n) => n.startsWith('kind:'), after: html`<p>${t('文件离开这里以后，里面的内容谁也无法收回。请只交给应该看到的人。', 'Once the file has left this place, nobody can take back what is in it. Give it only to people who should see it.')}</p>` })
      if (step === 'cancel') await takeStep(env, me.userId, org, 'cancel_export', { export_id: field(req, 'export') }, taking(req))
      else if (step === 'confirm') await takeStep(env, me.userId, org, 'request_export', input, taking(req))
      else return fail('INVALID', '请选择要做什么。')
      res.redirect(303, action)
    })
  }))

  // ── Licenses ──────────────────────────────────────────────────────────────────────────────
  const COMMON = Object.keys(WORDS['purposes']!)
  const purposeName = (res: Response, p: string): Text => codeName(res, WORDS['purposes']!, p)
  /** The terms, as they stand or as they were entered. */
  const terms = (res: Response, l: Obj | null, tried: Tried | undefined, back: boolean): Html => {
    const t = inLang(res), at = (name: string, now: string) => (back ? tried!.was(name) : now), offered = [...new Set([...COMMON, ...(l?.['purposes'] ?? []) as string[]])], bad = (name: string) => wrong(res, tried, name, back)
    return html`${line('label', t('名称', 'Name'), at('label', l?.['label'] ?? ''), { max: 120, required: true, note: t('大家共享内容时按名称选择。', 'People choose it by this name when they share something.'), wrong: bad('label') })}
      <fieldset><legend>${t('允许做什么', 'What it allows')}</legend>${CAN.map(([k, zh, en]) => tick(k, t(zh, en), at(k, (l ? l[k] : k === 'can_read') ? 'yes' : '')))}</fieldset>
      ${group(t('可以用来做什么', 'What it may be used for'), html`${offered.map((p) => tick(`purpose:${p}`, purposeName(res, p), at(`purpose:${p}`, (l ? l['purposes'].includes(p) : p === COMMON[0]) ? 'yes' : '')))}`, bad('purposes'))}
      ${line('other', t('其他用途（可以不写）', 'Another use (optional)'), at('other', ''), { max: 80, wrong: bad('other') })}
      ${date('until', t('最后一天（不写就是长期有效）', 'Last day (leave it empty for no end)'), at('until', dayOf(l?.['valid_until'])), bad('until'))}`
  }
  async function licensesPage(res: Response, me: WebSession, org: string | undefined, tried?: Tried, done?: Html): Promise<void> {
    const v = await viewLicenses(env, me.userId, org), t = inLang(res)
    if ('choose' in v) return choose(res, t(...LICENSES), v.choose, (id) => `/do/licenses/${id}`)
    const action = `/do/licenses/${v.place.id}`, was = (n: string) => tried?.was(n) ?? '', live = v.licenses.filter((l) => l['status'] !== 'revoked'), ended = v.licenses.filter((l) => l['status'] === 'revoked')
    const one = (l: Obj): Html => facts([[t('名称', 'Name'), html`<strong>${describe(l['label'], 'license', tagOf(res))}</strong>`], [t('允许', 'Allows'), CAN.some(([k]) => l[k]) ? ofOurs(CAN.filter(([k]) => l[k]).map(([, zh, en]) => t(zh, en)), tagOf(res)) : t('什么都不允许', 'nothing')], [t('用途', 'Used for'), ((l['purposes'] as string[]).every((p) => COMMON.includes(p)) ? ofOurs : inARow)((l['purposes'] as string[]).map((p) => purposeName(res, p)), tagOf(res))],
      [t('有效期至', 'Valid until'), l['valid_until'] ? html`${when(new Date(l['valid_until']), tagOf(res))}${new Date(l['valid_until']) <= v.now && html` <strong>${t('（已过期）', '(over)')}</strong>`}` : t('长期有效', 'No end date')], [t('使用它的版本数量', 'Number of versions under it'), l['versions']]])
    const adding = !!tried && was('do') === 'create', none = !live.length && !ended.length
    send(res, t(...LICENSES), notice(res, tried, html`${note(done)}${inOrg(res, v.place)}<p>${t('许可说明一份内容可以怎样使用。没有写明允许的，都不允许。', 'A license says how something may be used. Whatever it does not allow is refused.')} ${t('在这里可以修改、撤销或新建许可。', 'Here you change, revoke or add one.')}</p>
      ${live.map((l) => { const back = was('license') === l['license_id']; return html`${one(l)}<details${back && html` open`}><summary>${t('修改或撤销…', 'Change or revoke…')}</summary><form method="post" action="${action}">${csrf(me)}<input type="hidden" name="do" value="update"><input type="hidden" name="license" value="${l['license_id']}"><input type="hidden" name="epoch" value="${l['epoch']}">${terms(res, l, tried, back)}
        <div class="actions"><button name="step" value="change">${next(res)}</button><button class="plain" name="step" value="revoke" formnovalidate>${t('撤销这份许可…', 'Revoke this license…')}</button></div></form></details>` })}
      <details${(adding || none) && html` open`}><summary>${t('新建一份许可…', 'New license…')}</summary><form method="post" action="${action}">${csrf(me)}<input type="hidden" name="do" value="create">${terms(res, null, tried, adding)}<div class="actions"><button name="step" value="change">${next(res)}</button></div></form></details>
      ${!!ended.length && more(t(z`已撤销的许可（${ended.length}）`, e`Revoked licenses (${ended.length})`), html`${ended.map(one)}`)}`))
  }
  r.get(['/do/licenses', '/do/licenses/:org'], signedIn(async (req, res, me) => licensesPage(res, me, req.params['org'] as string | undefined)))
  r.post('/do/licenses/:org', ...posted(async (req, res, me) => {
    const org = String(req.params['org']), step = field(req, 'step'), action = `/do/licenses/${org}`, t = inLang(res)
    await orAgain(req, res, (tried) => licensesPage(res, me, org, tried), async () => {
      if (step === 'edit') return licensesPage(res, me, org, { was: (n) => field(req, n) })
      if (!['change', 'revoke', 'confirm'].includes(step)) return fail('INVALID', '请选择要做什么。')
      // The number and the start of a new one are set once, on the way to the second page, so that both pages mean the same.
      const act = step === 'revoke' ? 'revoke' : field(req, 'do'), fresh = act === 'create', id = field(req, 'license') || (fresh ? newId('license') : ''), from = field(req, 'from') || env.now().toISOString()
      let input: Obj = { action: act, license_id: id, ...(fresh ? { valid_from: from } : { expected_epoch: Number(field(req, 'epoch')) }) }
      if (act !== 'revoke') {
        const v = await viewLicenses(env, me.userId, org), old = 'licenses' in v ? v.licenses.find((l) => l['license_id'] === id) : undefined, until = field(req, 'until'), other = field(req, 'other').trim()
        const purposes = [...new Set([...kept(req, (n) => n.startsWith('purpose:')).filter(([, x]) => x === 'yes').map(([n]) => n.slice(8)), ...(other ? [other] : [])])]
        if (!purposes.length) return fail('INVALID', '请至少选择一种用途。', { field: 'purposes' })
        input = { ...input, label: field(req, 'label').trim(), purposes: old && purposes.length === old['purposes'].length && purposes.every((p) => old['purposes'].includes(p)) ? old['purposes'] : purposes, ...Object.fromEntries(CAN.map(([k]) => [k, field(req, k) === 'yes'])), ...(until === dayOf(old?.['valid_until']) ? {} : { valid_until: until ? endOf(until) : null }) }
      }
      if (step !== 'confirm') return lookOver(req, res, me, { org, name: 'manage_license', input, action, yes: act === 'revoke' ? ['确认撤销', 'Yes, revoke'] : fresh ? ['确认新建', 'Yes, create it'] : ['确认修改', 'Yes, change it'], title: act === 'revoke' ? ['请核对：撤销许可', 'Please check: revoke a license'] : fresh ? ['请核对：新建许可', 'Please check: add a license'] : ['请核对：修改许可', 'Please check: change a license'], removes: act === 'revoke', keep: (n) => ['label', 'other', 'until', 'epoch', ...CAN.map(([k]) => k)].includes(n) || n.startsWith('purpose:'), set: { do: act, license: id, ...(fresh ? { from } : {}) } })
      await takeStep(env, me.userId, org, 'manage_license', input, taking(req))
      return licensesPage(res, me, org, undefined, html`${act === 'revoke' ? t('已撤销。', 'Revoked.') : fresh ? t('新的许可可以使用了。', 'The new license can be used now.') : t('已修改，立即生效。', 'Changed. It is in force now.')}`)
    })
  }))

  // ── Who may open something restricted ─────────────────────────────────────────────────────
  type Lists = Awaited<ReturnType<typeof viewRestricted>>
  const index = (res: Response, title: Two, intro: Two, none: Two, all: Lists, page: string): void => {
    const t = inLang(res)
    send(res, t(...title), html`<p>${t(...intro)}</p>${all.map((o) => html`<section><h2>${o.place.name}</h2>${closingNote(o.place.closing, tagOf(res))}${o.items.length ? o.items.map((x) => go(res, `/do/${page}/${x.id}/${o.place.id}`, x.title, x.note ? t(z`现在推荐：${x.note}`, e`Recommended now: ${x.note}`) : page === 'recommend' ? t('现在没有推荐', 'Nothing recommended now') : '')) : html`<p>${t(...none)}</p>`}${o.more && html`<p class="muted">${t('这里只列出前 100 项。', 'Only the first 100 are listed here.')}</p>`}</section>`)}`)
  }
  r.get('/do/access', signedIn(async (_req, res, me) => index(res, ACCESS, ['请选择一项内容。只列出限定了读者、由你决定的内容。', 'Choose something. Listed is what only some people may open and you decide on.'], ['没有这样的内容。', 'There is nothing of that kind.'], await viewRestricted(env, me.userId), 'access')))
  async function accessPage(res: Response, me: WebSession, id: string, org: string | undefined, tried?: Tried, done?: { title: Text; says: Html }): Promise<void> {
    const v = await viewAccess(env, me.userId, id, org), t = inLang(res)
    if ('choose' in v) return choose(res, t(...ACCESS), v.choose, (o) => `/do/access/${id}/${o}`)
    const action = `/do/access/${id}/${v.place.id}`, was = (n: string) => tried?.was(n) ?? '', which = (n: number | null): Html => (n ? t(z`只限第 ${n} 版`, e`Only version ${n}`) : html`${t('所有版本，包括以后的', 'All versions, also later ones')}`), bad = (name: string) => wrong(res, tried, name), callable = v.versions.every((x) => x.scope === 'callable'), open = v.versions.some((x) => x.scope === 'org')
    /** Once something was done, the page says that, and the rest is folded. */
    const under = (title: Text, body: Html): Html => (done ? more(title, body) : html`<h2>${title}</h2>${body}`)
    send(res, done?.title ?? t(...ACCESS), notice(res, tried, html`${done?.says}${facts([[t('组织', 'Organization'), named(res, v.place)], [t('内容', 'Content'), strong(v.title ?? html`${t('你没有权限查看标题', 'You may not see the title')}`, tagOf(res))], ...(v.title ? [] : [[t('编号', 'ID'), v.id] as [string, string]])])}
      ${open && html`<p class="note">${t('这项内容有对全组织开放的版本，那些版本不用授权就能打开。', 'Some versions of this are open to the whole organization. Those need no permission.')}</p>`}
      ${under(t('现在可以打开的人', 'Who may open it now'), html`<p>${t('写它的人总能看到自己写的版本，这里不列出。', 'Whoever wrote a version can always see it and is not listed here.')}</p>${v.grants.length ? v.grants.map((g) => html`${facts([[t('成员', 'Member'), strong(g['member'], tagOf(res))], [t('可以', 'May'), ofOurs((g['actions'] as string[]).map((a) => ours(res, ACTIONS[a]!)), tagOf(res))], [t('版本', 'Versions'), which(g['revision'])], [t('用途', 'What for'), g['purpose']], [t('有效期至', 'Valid until'), g['valid_until'] ? when(new Date(g['valid_until']), tagOf(res)) : t('长期有效', 'No end date')]])}
        ${more(t('收回…', 'Take it back…'), html`<form method="post" action="${action}">${csrf(me)}${once()}<input type="hidden" name="grant" value="${g['grant_id']}"><p>${t('立即生效。已经读过或下载的无法收回。', 'It works at once. What was already read or downloaded cannot be taken back.')}</p><div class="actions"><button class="plain" name="step" value="revoke">${t('确定收回', 'Yes, take it back')}</button></div></form>`)}`) : html`<p>${t('还没有授权给任何人。', 'Nobody has been given access yet.')}</p>`}`)}
      ${under(done ? t('再给一个人…', 'Give somebody else access…') : t('让一位成员打开', 'Let a member open it'), html`<form method="post" action="${action}">${csrf(me)}${select('member', t('成员', 'Member'), was('member'), v.members.map((m) => [m.id, m.id === me.userId ? t(z`${m.alias}（我自己）`, e`${m.alias} (me)`) : m.alias]), t('请选择', 'Choose'), bad('member'))}
        ${callable && html`<p class="note">${t('这个方法只供调用，正文不能给人阅读或下载。只能请人检查。', 'This method may only be called. Its text cannot be read or downloaded. You can only ask somebody to check it.')}</p>`}${group(t('可以做什么', 'What they may do'), html`${Object.entries(ACTIONS).filter(([a]) => !callable || a === 'review').map(([a, name]) => { const does = ours(res, name); return tick(`action:${a}`, a === 'review' ? t(z`${does}：还没有批准的版本也能看到`, e`${does}: also sees versions that are not approved yet`) : does, was(`action:${a}`)) })}`, bad('actions'))}
        ${select('revision', t('哪些版本', 'Which versions'), was('revision'), v.versions.map((x) => [String(x.revision), standing(res, which(x.revision), x.status)]), v.all ? which(null) : t('请选择', 'Choose'), bad('revision'))}
        ${line('purpose', t('用来做什么', 'What for'), was('purpose'), { max: 200, required: true, wrong: bad('purpose') })}${date('until', t('最后一天（可以不写）', 'Last day (optional)'), was('until'), bad('until'))}
        <div class="actions"><button${done && html` class="plain"`} name="step" value="grant">${next(res)}</button></div></form>`)}`))
  }
  r.get(['/do/access/:asset', '/do/access/:asset/:org'], signedIn(async (req, res, me) => accessPage(res, me, String(req.params['asset']), req.params['org'] as string | undefined)))
  r.post('/do/access/:asset/:org', ...posted(async (req, res, me) => {
    const org = String(req.params['org']), id = String(req.params['asset']), step = field(req, 'step'), action = `/do/access/${id}/${org}`, t = inLang(res)
    await orAgain(req, res, (tried) => accessPage(res, me, id, org, tried), async () => {
      if (step === 'edit') return accessPage(res, me, id, org, { was: (n) => field(req, n) })
      if (step === 'revoke') { await takeStep(env, me.userId, org, 'revoke_access', { grant_id: field(req, 'grant') }, taking(req)); return accessPage(res, me, id, org, undefined, { title: headline(t('已收回。', 'Taken back.')), says: nothingMore(tagOf(res)) }) }
      if (step !== 'grant' && step !== 'confirm') return fail('INVALID', '请选择要做什么。')
      const actions = Object.keys(ACTIONS).filter((a) => field(req, `action:${a}`) === 'yes'), revision = Number(field(req, 'revision')), until = field(req, 'until'), user_id = field(req, 'member')
      if (!user_id) return fail('INVALID', '请选择一位成员。', { field: 'member' })
      if (!actions.length) return fail('INVALID', '请选择对方可以做什么。', { field: 'actions' })
      const input: Obj = { asset_id: id, user_id, actions, purpose: field(req, 'purpose').trim(), ...(revision ? { revision } : {}), ...(until ? { valid_until: endOf(until) } : {}) }
      if (step === 'grant') return lookOver(req, res, me, { org, name: 'grant_access', input, action, yes: ['确认授权', 'Yes, give access'], keep: (n) => ['member', 'revision', 'purpose', 'until'].includes(n) || n.startsWith('action:') })
      await takeStep(env, me.userId, org, 'grant_access', input, taking(req))
      // The newest version that this lets them open: one still waiting for its approval only if they are to review it.
      const v = await viewAccess(env, me.userId, id, org), at = revision || ('choose' in v ? undefined : v.versions.find((x) => x.scope !== 'org' && (actions.includes('review') || ['verified', 'retired'].includes(x.status)))?.revision)
      return accessPage(res, me, id, org, undefined, { title: t('已授权', 'Access given'), says: html`<p>${t('对方现在可以打开了。我们不会发送通知，请自己告诉对方。', 'They can open it now. We send no message, so tell them yourself.')}</p>${at && html`<p>${t('把这个地址发给对方：', 'Send them this address: ')}</p>${copyable(res, html`${env.appOrigin}/do/version/${id}@${at}/${org}`, 'person')}<p class="muted">${t('在这个页面上就能看。智能体只能通过 A2A Companion 读取。', 'It opens on this page. An agent can read it only through the A2A Companion.')}</p>`}` })
    })
  }))

  // ── Which version is recommended ──────────────────────────────────────────────────────────
  r.get('/do/recommend', signedIn(async (_req, res, me) => index(res, RECOMMEND, ['请选择一项能力。智能体会优先使用推荐的版本。', 'Choose a capability. Agents use the recommended version first.'], ['组织还没有登记能力。', 'The organization has no capabilities yet.'], await viewCapabilities(env, me.userId), 'recommend')))
  async function recommendPage(res: Response, me: WebSession, id: string, org: string | undefined, tried?: Tried, done?: Html): Promise<void> {
    const v = await viewRecommended(env, me.userId, id, org), t = inLang(res)
    if ('choose' in v) return choose(res, t(...RECOMMEND), v.choose, (o) => `/do/recommend/${id}/${o}`)
    const action = `/do/recommend/${id}/${v.place.id}`, was = (n: string) => tried?.was(n) ?? '', version = (n: number) => t(z`第 ${n} 版`, e`Version ${n}`), mayAsk = v.keeper && !!v.environments.length, approved = v.versions.find((x) => x.status === 'verified')
    const reason = (back: boolean) => words('reason', t('为什么（会留在记录里）', 'Why (kept in the record)'), back ? was('reason') : '', 1000, wrong(res, tried, 'reason', back))
    const one = (d: Recommended): Html => {
      const back = was('do') === 'change' && was('task') === d.task && was('env') === d.env, older = v.versions.filter((x) => x.revision < d.revision && x.status === 'verified'), can = Object.keys(CHANGES).filter((k) => k === 'quarantine' ? d.state !== 'quarantined' : v.keeper && (k === 'rollback' ? !!older.length : k === 'retire' ? d.state !== 'retired' : d.state === 'active'))
      return html`${facts([[t('任务', 'Task'), d.task], [t('环境', 'Environment'), ours(res, d.where)], [t('版本', 'Version'), html`<strong>${version(d.revision)}</strong>`], ...(d.form ? [[t('交付方式', 'Form'), d.form] as [string, string]] : []), [t('状态', 'Status'), t(...STATE[d.state])], ...(d.due ? [[t('要重新检查的日期', 'To be checked again on'), when(d.due, tagOf(res))] as [string, string]] : [])])}
        ${!!can.length && html`<details${back && html` open`}><summary>${t('暂停、退回或隔离…', 'Pause, go back or quarantine…')}</summary><form method="post" action="${action}">${csrf(me)}<input type="hidden" name="do" value="change"><input type="hidden" name="task" value="${d.task}"><input type="hidden" name="env" value="${d.env}"><input type="hidden" name="generation" value="${d.generation}">
          ${group(t('要做什么', 'What to do'), html`${can.map((k) => option('change', k, t(...CHANGES[k]!.name), back ? was('change') : '', t(...CHANGES[k]!.note)))}`, wrong(res, tried, 'change', back))}${can.includes('rollback') && select('to', t('退回到（只在退回时填写）', 'Go back to (only for going back)'), back ? was('to') : '', older.map((x) => [String(x.revision), version(x.revision)]), t('请选择', 'Choose'), wrong(res, tried, 'to', back))}
          ${reason(back)}<div class="actions"><button${mayAsk && !back && html` class="plain"`} name="step" value="change">${next(res)}</button></div></form></details>`}`
    }
    const back = was('do') === 'promote', bad = (name: string) => wrong(res, tried, name, back)
    send(res, t(...RECOMMEND), notice(res, tried, html`${note(done)}${facts([[t('组织', 'Organization'), named(res, v.place)], [t('能力', 'Capability'), strong(v.title, tagOf(res))]])}
      <h2>${t('现在的推荐', 'Recommended now')}</h2>${v.now.length ? v.now.map(one) : html`<p>${t('还没有推荐任何版本。', 'No version is recommended yet.')}</p>`}
      <h2>${t('推荐一个版本', 'Recommend a version')}</h2>${!v.keeper ? html`<p>${v.now.some((d) => d.state !== 'quarantined') ? t('由指定的维护人或所有者选择推荐哪个版本。出了严重问题时，你也可以在上面隔离。', 'Its own maintainer or an owner chooses what is recommended. If there is a serious problem, you can quarantine it above.') : t('由指定的维护人或所有者选择推荐哪个版本。', 'Its own maintainer or an owner chooses what is recommended.')}</p>` : !v.environments.length ? html`<p>${t('要先登记在什么环境里使用。请对你的智能体说：“把你现在的模型和客户端环境登记到组织”，然后再打开这一页。', 'First record where it is used. Tell your agent: “Record your current model and client environment with the organization”, then open this page again.')}</p>` : html`<form method="post" action="${action}">${csrf(me)}<input type="hidden" name="do" value="promote">
        ${select('to', t('版本', 'Version'), back ? was('to') : String(approved?.revision ?? ''), v.versions.filter((x) => ['candidate', 'verified'].includes(x.status)).map((x) => [String(x.revision), standing(res, version(x.revision), x.status)]), approved ? undefined : t('请选择', 'Choose'), bad('to'))}${select('task', t('任务', 'Task'), back ? was('task') : '', v.tasks.map((x) => [x, x]), undefined, bad('task'))}${select('env', t('环境', 'Environment'), back ? was('env') : '', v.environments.map((x) => [x.id, ours(res, x.name)]), undefined, bad('env'))}
        ${!!v.forms.length && select('form', t('交付方式（可以不选）', 'Form (optional)'), back ? was('form') : '', v.forms.map((f) => [f.ref, apart([version(f.revision), f.name], tagOf(res))]), t('不指定', 'Not specified'), bad('form'))}${date('until', t('什么时候要重新检查（可以不写）', 'When to check it again (optional)'), back ? was('until') : '', bad('until'))}
        ${reason(back)}<div class="actions"><button${was('do') === 'change' && html` class="plain"`} name="step" value="promote">${next(res)}</button></div></form>`}`))
  }
  r.get(['/do/recommend/:capability', '/do/recommend/:capability/:org'], signedIn(async (req, res, me) => recommendPage(res, me, String(req.params['capability']), req.params['org'] as string | undefined)))
  r.post('/do/recommend/:capability/:org', ...posted(async (req, res, me) => {
    const org = String(req.params['org']), id = String(req.params['capability']), step = field(req, 'step'), action = `/do/recommend/${id}/${org}`, t = inLang(res)
    await orAgain(req, res, (tried) => recommendPage(res, me, id, org, tried), async () => {
      if (step === 'edit') return recommendPage(res, me, id, org, { was: (n) => field(req, n) })
      if (!['promote', 'change', 'confirm'].includes(step)) return fail('INVALID', '请选择要做什么。')
      const promote = field(req, 'do') === 'promote', change = promote ? 'promote' : field(req, 'change'), at = { capability_id: id, task_scope: field(req, 'task'), env_id: field(req, 'env'), reason: field(req, 'reason').trim() }, to = Number(field(req, 'to')), until = field(req, 'until')
      if (!promote && !Object.hasOwn(CHANGES, change)) return fail('INVALID', '请选择要做什么。', { field: 'change' })
      if (promote && !to) return fail('INVALID', '请写明目标版本。', { field: 'to' })
      if (change === 'rollback' && !to) return fail('INVALID', '请选择退回到哪个版本。', { field: 'to' })
      // For a new recommendation the person chose task and environment just now, so what stands there is looked up on the way to the second page.
      const v = step === 'promote' ? await viewRecommended(env, me.userId, id, org) : null, generation = v ? String('now' in v ? v.now.find((d) => d.task === at.task_scope && d.env === at.env_id)?.generation ?? 0 : 0) : field(req, 'generation')
      const name: Step = change === 'quarantine' ? 'quarantine_default' : 'set_default', input: Obj = change === 'quarantine' ? at : { ...at, action: change, expected_generation: Number(generation), ...(['promote', 'rollback'].includes(change) ? { to_revision: to } : {}), ...(promote && field(req, 'form') ? { delivery: field(req, 'form') } : {}), ...(promote && until ? { revalidate_at: endOf(until) } : {}) }
      if (step !== 'confirm') return lookOver(req, res, me, { org, name, input, action, yes: promote ? ['确认推荐', 'Yes, recommend it'] : ['确认执行', 'Yes, do it'], removes: change === 'quarantine' || change === 'retire', keep: (n) => ['do', 'change', 'to', 'task', 'env', 'form', 'until', 'reason'].includes(n), set: { generation } })
      const out = await takeStep(env, me.userId, org, name, input, taking(req))
      return recommendPage(res, me, id, org, undefined, html`${promote ? t('现在推荐这个版本。', 'This version is recommended now.') : out['rolled_back'] === false ? t('旧版本现在也不能用，所以只暂停了推荐。', 'The earlier version cannot be used now either, so the recommendation is only paused.') : change === 'rollback' ? t('已退回旧版本。', 'Back to the earlier version.') : t('已停止推荐，立即生效。', 'It is no longer recommended, from now on.')}`)
    })
  }))
  return r
}
