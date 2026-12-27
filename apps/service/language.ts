/** Which language a page is shown in, and the way to the others. Nothing but the pages depends on it. */
import type { Request, RequestHandler, Response } from 'express'
import { html, pick, type Html } from './html.ts'
import { readCookie, safeNext } from './login.ts'
import type { ServiceConfig } from './config.ts'
import { htmlLang, inSource, isTag, NAMES, offered, Said, TAGS, type Tag } from './texts.ts'
import type { Lang } from './words.ts'

/** Older or wider names for languages we have. The first part of a tag decides: pt-BR and pt-PT are one language here, as on the website. */
const ALSO: Record<string, Tag> = { cmn: 'zh', yue: 'zh', wuu: 'zh', in: 'id', zsm: 'ms' }
/** Nobody reads more languages than this. Whoever sends thousands is not to cost us the work of sorting them. */
const MOST_STATED = 20
/** What the browser prefers. Stating nothing gives Chinese, unless that is refused; stating only languages we do not have gives English. */
export function preferred(header: string | undefined, among: ReadonlySet<Tag> = offered): Tag {
  const all = (header ?? '').split(',', MOST_STATED).map((part) => {
    const [tag = '', ...more] = part.split(';').map((s) => s.trim().toLowerCase()), q = more.find((s) => s.startsWith('q=')), first = tag.split('-')[0]!
    return { tag, ours: Object.hasOwn(ALSO, first) ? ALSO[first] : first, q: q === undefined ? 1 : parseFloat(q.slice(2)) }
  }), stated = all.filter((l) => l.tag && l.tag !== '*' && l.q > 0).sort((a, b) => b.q - a.q)
  if (!stated.length) return all.some((l) => l.tag === 'zh' && l.q === 0) ? 'en' : 'zh'          // q=0 refuses a language
  return stated.map((l) => l.ours).find((t): t is Tag => isTag(t) && among.has(t)) ?? 'en'
}

export function languages(config: ServiceConfig): { choose: RequestHandler; remember: RequestHandler } {
  const secure = config.appOrigin.startsWith('https:'), name = `${secure ? '__Host-' : ''}a2a_lang`
  return {
    choose: (req, res, next) => {
      let lang: Tag | undefined
      const read = (): Tag => { const chosen = readCookie(req, name); return !isTag(chosen) ? preferred(req.get('accept-language')) : offered.has(chosen) ? chosen : 'en' }
      // Read when a page is drawn, so an agent's call does without. Somebody may have chosen one that is not finished yet: it is kept, and until then they read English.
      Object.defineProperty(res.locals, 'lang', { get: () => (lang ??= read()), enumerable: true })
      next()
    },
    /** Changes nothing but the cookie, so following a link is enough. Not one on a site of somebody else, which could leave a person with pages they cannot read: that opens the page and nothing is kept. */
    remember: (req, res, next) => {
      const asked = req.params['lang'], lang = asked === 'zh-CN' ? 'zh' : asked
      if (!isTag(lang)) return next()
      if (req.get('sec-fetch-site') !== 'cross-site') res.cookie(name, lang, { httpOnly: true, secure, sameSite: 'lax', path: '/', maxAge: 365 * 86_400_000 })
      res.redirect(303, back(req.query['next']))
    },
  }
}
const back = (v: unknown): string => (v === '/' ? v : safeNext(v))

/** `res.locals` is missing only where the authorization library hands us a bare response. */
export const tagOf = (res: object): Tag => { const lang = (res as Partial<Response>).locals?.['lang']; return isTag(lang) ? lang : 'zh' }
/** For a place that knows Chinese and English only: everybody else gets English. */
export const langOf = (res: object): Lang => (tagOf(res) === 'zh' ? 'zh' : 'en')
export interface InLang { (zh: string, en: string): string; (zh: string | Said, en: string | Said): Html }
/** Picks one of two texts that stand next to each other in the source, or the one that a catalogue has for the English, see `pick`. */
export const inLang = (res: object): InLang => { const tag = tagOf(res); return ((zh: string, en: string) => pick(tag, zh, en)) as InLang }

/**
 * Only for a page that opening its address shows again. From an address we do not return to, such as one that does not
 * exist, it leads to the start page. `next` is where a sign-in page goes on to, which brings the person back to it.
 * Between two languages it is one link, among more a menu that opens without a script. Every name stands in its own language.
 */
export function otherLanguage(req: Pick<Request, 'method' | 'path'>, lang: Tag, next = req.path, among: ReadonlySet<Tag> = offered): Html | undefined {
  if (req.method !== 'GET') return undefined
  const to = encodeURIComponent(back(next) === next ? next : '/')
  const link = (tag: Tag, cls: string, name: string): Html => html`<a${cls && html` class="${cls}"`} lang="${htmlLang(tag)}" href="/language/${tag}?next=${to}">${name}</a>`
  const others = TAGS.filter((t) => among.has(t) && t !== lang)
  if (others.length < 2) return others[0] && link(others[0], 'lang', others[0] === 'zh' ? '中文' : NAMES[others[0]])
  // The English text is the one that was written, so whoever reads a translation can compare in one step.
  return html`${!inSource(lang) && link('en', 'lang', NAMES.en)}<details class="languages"><summary lang="${htmlLang(lang)}">${NAMES[lang]}</summary><ul>${others.map((t) => html`<li>${link(t, '', NAMES[t])}</li>`)}</ul></details>`
}
