/**
 * What the person allowed, one permission at a time, and one-time approvals of exact content.
 * A model can ask for these; only a dialog the client shows, or the person's own terminal, can answer.
 */
import { randomBytes } from 'node:crypto'
import { tell } from './lang.mjs'

export const PERMISSIONS = {
  manual_mcp: () => tell('连接 A2A.FUN，并在你开口时查找', 'connect to A2A.FUN, and look things up when you ask'),
  read_recommendations: () => tell('在你开口时，按任务类别接收组织推荐', 'suggestions by kind of task, when you ask'),
  project_discovery: () => tell('在选定的项目里留意检查结果', 'notice results of checks in the projects you chose'),
  feedback_return: () => tell('把使用记录和反馈发回这个组织', 'send back that you used something'),
  business_archive: () => tell('业务正式归档（由组织在服务端另行授权，本机不经手）', 'formal business archive (authorized by the organization on the service, not handled here)'),
}
const TTL = 10 * 60_000

const DECISION = { zh: ['不同意', '同意'], en: ['No', 'Yes'] }
/**
 * A yes/no dialog in which pressing Enter without reading never means yes. Claude Code starts on
 * Decline when there is nothing to fill in; Codex starts on Allow, so it gets a list starting with no.
 */
export const dialog = (client, message) => ({ message, requestedSchema: client === 'codex'
  ? { type: 'object', properties: { decision: { type: 'string', title: tell('你的决定', 'Your decision'), enum: tell(DECISION.zh, DECISION.en) } }, required: ['decision'] } : { type: 'object', properties: {} } })
export const saidYes = (client, r) => r?.action === 'accept' && (client !== 'codex' || [DECISION.zh[1], DECISION.en[1]].includes(r.content?.decision))

/**
 * Whether a dialog shows all of a text. Claude Code 2.1.358 shows three lines however tall the terminal is and
 * folds the rest with no way to open it, so longer text is read and answered in the person's own terminal. The
 * width is unknown here: 40 columns fits a phone, and anything outside ASCII counts as wide.
 */
export const fitsDialog = (text) => text.split('\n').reduce((n, l) => n + Math.max(1, Math.ceil([...l].reduce((w, c) => w + (c > '\x7f' ? 2 : 1), 0) / 40)), 0) <= 3

export class Consent {
  constructor(state) { this.state = state }
  // One entry per permission, person and org. Entries from before people were told apart have two parts and never match.
  #key(permission, person, org) { return [permission, this.state.alias('person', person), org].join('|') }
  #all() { return this.state.read('consent', {}) }
  has(permission, person, org) { return Object.keys(this.#all()).length > 0 && this.#key(permission, person, org) in this.#all() }
  /** In how many orgs this person allowed it. */
  count(permission, person) { const all = Object.keys(this.#all()); return all.length && all.filter((k) => k.startsWith(this.#key(permission, person, ''))).length }
  allow(permission, person, org) {
    if (!(permission in PERMISSIONS) || permission === 'business_archive') throw new Error('unknown permission')
    this.state.update('consent', {}, (all) => ({ ...Object.fromEntries(Object.entries(all).filter(([k]) => k.split('|').length === 3)), [this.#key(permission, person, org)]: Date.now() }))
  }
  /** null means every person, or every org. @returns {number} how many were withdrawn */
  revoke(person, org) {
    if (!Object.keys(this.#all()).length) return 0
    const who = person && this.state.alias('person', person)
    let n = 0
    this.state.update('consent', {}, (all) => Object.fromEntries(Object.entries(all).filter(([k]) => { const [, p, o] = k.split('|'); return !((!who || p === who) && (!org || o === org) && ++n) })))
    return n
  }

  // Terminal approvals: for text a dialog would fold, and for clients whose dialogs have not been verified.
  request(digest, text) {
    const open = this.#approvals().find((a) => a.digest === digest && a.status === 'pending')
    if (open) return open.code
    const code = randomBytes(5).toString('hex')
    this.state.write(`approvals/${code}`, { code, digest, text, status: 'pending', expires: Date.now() + TTL })
    return code
  }
  /** @returns {'approved' | 'denied' | null} and uses the answer up. */
  take(digest) {
    const a = this.#approvals().find((x) => x.digest === digest && x.status !== 'pending')
    if (a) this.state.remove(`approvals/${a.code}`)
    return a?.status ?? null
  }
  pending(code) { return /^[0-9a-f]{10}$/.test(code ?? '') ? this.#approvals().find((a) => a.code === code && a.status === 'pending') ?? null : null }
  /** Every request still waiting for this person, oldest first. */
  waiting() { return this.#approvals().filter((a) => a.status === 'pending').sort((a, b) => a.expires - b.expires) }
  answer(code, approved) { const a = this.pending(code); if (a) this.state.write(`approvals/${code}`, { ...a, text: null, status: approved ? 'approved' : 'denied' }); return !!a }
  /** A question nobody answered holds the full text, so it leaves the disk once it has expired. */
  sweep() { this.#approvals() }
  #approvals() {
    return this.state.list('approvals').flatMap((n) => {
      const a = this.state.read(`approvals/${n}`)
      if (a && a.expires > Date.now()) return [a]
      this.state.remove(`approvals/${n}`)
      return []
    })
  }
}
