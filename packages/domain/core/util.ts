import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json }

/** Canonical JSON: keys sorted, undefined dropped. Digests are taken over this. */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return '[' + v.map((x) => canonical(x ?? null)).join(',') + ']'
  if (v instanceof Date) return JSON.stringify(v.toISOString())
  if (v && typeof v === 'object') {
    return '{' + Object.entries(v).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, x]) => JSON.stringify(k) + ':' + canonical(x)).join(',') + '}'
  }
  return JSON.stringify(v) ?? 'null'
}
export const sha256 = (s: string | Uint8Array): string => createHash('sha256').update(s).digest('hex')
export const digestOf = (v: unknown): string => sha256(canonical(v))
export const newId = (prefix: string): string => `${prefix}_${randomBytes(12).toString('hex')}`
export const newSecret = (): string => randomBytes(32).toString('base64url')
export const safeEqual = (a: string, b: string): boolean => {
  const x = Buffer.from(a), y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}
/** "skill@2" → { id: 'skill', revision: 2 }. Floating references are rejected. */
export function parseRef(ref: string): { id: string; revision: number } | null {
  const m = /^([a-z0-9][a-z0-9._-]{0,79})@([1-9]\d{0,8})$/.exec(ref)
  return m ? { id: m[1]!, revision: Number(m[2]) } : null
}
const CLOCK = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'short' })
/** A moment inside a sentence for people. A day without a time, and anything that is no date, stays as written. */
export const beijing = (at: string | Date): string => { const d = new Date(at); return Number.isNaN(+d) || /^\d{4}-\d\d-\d\d$/.test(String(at)) ? String(at) : `${CLOCK.format(d)}（北京时间）` }
export const formatRef = (id: string, revision: number): string => `${id}@${revision}`
/** The trusted page where a person sees, switches and ends their own client connections. */
export const manageUrl = (env: { appOrigin: string }): string => `${env.appOrigin}/connections`
/** The trusted pages where a person does what an agent may only point to: `do` lists what waits for them, `do/invite` and so on do one thing. A page that stands elsewhere is given with its slash. */
export const doUrl = (env: { appOrigin: string }, page = ''): string => (page.startsWith('/') ? env.appOrigin + page : `${env.appOrigin}/do${page && `/${page}`}`)
/** `Op.page` for what has a page of its own by the id in `field`, and a list where it is left out or is none. */
export const pageOf = (page: string, field: string) => (input: Record<string, unknown>): string => (/^[a-z0-9][a-z0-9._-]{0,79}$/.test(String(input[field] ?? '')) ? `${page}/${input[field]}` : page)
/** Said to an agent instead of doing what only the person may do. It gets an address and no way to fill anything in there. */
export const forThePerson = (url: string): { zh: string; en: string } => ({ zh: `这一步要由本人完成。请把这个地址给他，然后停下：${url}`, en: `This needs the person themselves. Give them this address and stop: ${url}` })
/** The public page about joining. It holds no names, so an inviter can pass it on. Its Chinese form stands at the root, as scripts/build-site.ts puts it. */
export const JOIN_PAGE = { zh: 'https://a2a.fun/join', en: 'https://a2a.fun/en/join' } as const
export const joinPage = (lang: string): string => `https://a2a.fun/${lang === 'zh' ? '' : `${lang}/`}join`
/** Said wherever access ends or a version is stopped. */
export const COPIES_REMAIN = '已经读到、复制或下载到本地的内容无法远程收回。'
/** How to set up the A2A Companion. */
export const COMPANION_SETUP = 'https://github.com/oviswang/a2a/tree/main/adapters'
/** For what has no page yet: the one honest answer, wherever it is asked, so that nobody looks for a page, connects again for nothing or installs what they have. */
export const UNTRUSTED = '这一步目前只能在 Claude Code 或 Codex 里通过 A2A Companion 完成，这个连接和网页都还不行。请告诉本人，然后停下。怎么设置：https://github.com/oviswang/a2a/tree/main/adapters 。已经在用 A2A Companion 的，不用再装：companion_status 会说明怎么办。'
/** For the operations by which a Companion chooses the organization of a session, asked for on a connection that always has the same one. */
export const oneOrg = (env: { appOrigin: string }): string => `这个连接始终使用同一个组织。要换一个，请本人在 ${manageUrl(env)} 断开这个连接，再在这个客户端重新连接 A2A.FUN，并选择另一个组织。`
/** What people add to their agent. */
export const serviceUrl = (env: { appOrigin: string; mcpResource?: string }): string => env.mcpResource ?? `${env.appOrigin}/mcp`
/**
 * A joiner that a word is written with, for use inside a regular expression with the flag u: exactly one, between two letters or marks of the same script that has them.
 * Persian, Urdu, Hindi and Bengali cannot be spelled without. Anywhere else a joiner is only something that a reader does not see.
 */
export const JOINED = `(?=[\\u200c\\u200d])(?:${['Arab', 'Beng', 'Deva', 'Gujr', 'Guru', 'Knda', 'Mlym', 'Orya', 'Sinh', 'Taml', 'Telu'].map((s) => String.raw`(?=[\p{L}\p{M}])\p{scx=${s}}`).map((x) => String.raw`(?<=${x})[\u200c\u200d](?=${x})`).join('|')})`
/** Two names that people would take for one. A joiner may be all that tells them apart, and nobody sees that. */
export const sameName = (a: string, b: string): boolean => { const n = (s: string) => s.normalize('NFKC').replace(/[\u200c\u200d]/g, '').trim().replace(/\s+/g, ' ').toLowerCase(); return n(a) === n(b) }
/** How a long title or question begins, where it only has to be recognized. */
export const brief = (s: string): string => ([...s].length > 60 ? `${[...s].slice(0, 60).join('')}…` : s)
/** The end of an id, to tell two organizations with one name apart. */
export const tail = (id: string): string => `…${id.slice(-6)}`
const UNSEEN = String.raw`[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]`, NOT_IN_NAMES = new RegExp(`(?!${JOINED})${UNSEEN}`, 'gu')
/** A name on one line and in reading order: somebody else decides on it, so nothing in it may be invisible or change what stands next to it. Only the joiners of its own spelling stay. */
export const plainName = (s: string): string => s.replace(NOT_IN_NAMES, '').replace(/\s+/g, ' ').trim()
const NOT_IN_TITLES = new RegExp(`(?!${JOINED}|(?<=[\\p{ExtPict}\\p{EMod}\\uFE0F])\\u200D(?=\\p{ExtPict}))${UNSEEN}`, 'gu')
/** What a member called something, on one line, without anything a reader does not see. The joiners that words in Arabic and Indian scripts and drawn signs are written with stay, one at a time. */
export const plainTitle = (s: string): string => s.replace(/\s+/g, ' ').replace(NOT_IN_TITLES, '').replace(/ +/g, ' ').trim() || '…'
/**
 * Installed Companions send nothing that says so but the name they registered under (packages/companion-core/src/oauth.mjs). Any client may
 * take it: that brings a longer list and another order of choices on the consent page, and no rights.
 */
export const COMPANION_NAME = /^A2A Companion(?: \([^()]+\))?$/
export const isCompanion = (mode: string, clientName: string | null | undefined): boolean => mode === 'session' || COMPANION_NAME.test(clientName ?? '')
