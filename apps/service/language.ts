/** Which language a page is shown in, and the link to the other one. Nothing but the pages depends on it. */
import type { Request, RequestHandler, Response } from 'express'
import { html, type Html } from './html.ts'
import { readCookie, safeNext } from './login.ts'
import type { ServiceConfig } from './config.ts'
import type { Lang } from './words.ts'

/** What the browser prefers. Stating nothing gives Chinese, unless that is refused; stating only languages we do not have gives English. */
export function preferred(header: string | undefined): Lang {
  const all = (header ?? '').split(',').map((part) => {
    const [tag = '', ...more] = part.split(';').map((s) => s.trim().toLowerCase()), q = more.find((s) => s.startsWith('q='))
    return { tag, q: q === undefined ? 1 : parseFloat(q.slice(2)) }
  }), stated = all.filter((l) => l.tag && l.tag !== '*' && l.q > 0).sort((a, b) => b.q - a.q)
  const first = stated.find((l) => /^(zh|cmn|yue|en)(-|$)/.test(l.tag))
  if (!stated.length) return all.some((l) => l.tag === 'zh' && l.q === 0) ? 'en' : 'zh'          // q=0 refuses a language
  return first && !first.tag.startsWith('en') ? 'zh' : 'en'
}

export function languages(config: ServiceConfig): { choose: RequestHandler; remember: RequestHandler } {
  const secure = config.appOrigin.startsWith('https:'), name = `${secure ? '__Host-' : ''}a2a_lang`
  return {
    choose: (req, res, next) => {
      const chosen = readCookie(req, name)
      res.locals['lang'] = chosen === 'zh' || chosen === 'en' ? chosen : preferred(req.get('accept-language'))
      next()
    },
    /** Changes nothing but the cookie, so following a link is enough. */
    remember: (req, res, next) => {
      const lang = req.params['lang']
      if (lang !== 'zh' && lang !== 'en') return next()
      res.cookie(name, lang, { httpOnly: true, secure, sameSite: 'lax', path: '/', maxAge: 365 * 86_400_000 })
      res.redirect(303, back(req.query['next']))
    },
  }
}
const back = (v: unknown): string => (v === '/' ? v : safeNext(v))

/** `res.locals` is missing only where the authorization library hands us a bare response. */
export const langOf = (res: object): Lang => ((res as Partial<Response>).locals?.['lang'] === 'en' ? 'en' : 'zh')
/** Picks one of two texts that stand next to each other in the source. */
export const inLang = (res: object) => (zh: string, en: string): string => (langOf(res) === 'en' ? en : zh)

/**
 * Only for a page that opening its address shows again. From an address we do not return to, such as one that does not
 * exist, it leads to the start page. `next` is where a sign-in page goes on to, which brings the person back to it.
 */
export function otherLanguage(req: Pick<Request, 'method' | 'path'>, lang: Lang, next = req.path): Html | undefined {
  if (req.method !== 'GET') return undefined
  const other = lang === 'en' ? 'zh' : 'en', to = back(next) === next ? next : '/'
  return html`<a class="lang" lang="${other === 'zh' ? 'zh-CN' : 'en'}" href="/language/${other}?next=${encodeURIComponent(to)}">${other === 'zh' ? '中文' : 'English'}</a>`
}
