/**
 * What the person allowed, one permission at a time, and one-time approvals of exact content.
 * A model can ask for these; only a dialog the client shows, or the person's own terminal, can answer.
 */
import { randomBytes } from 'node:crypto'

export const PERMISSIONS = {
  manual_mcp: '连接 A2A.FUN，并在你开口时查找',
  read_recommendations: '按任务类别接收组织推荐',
  project_discovery: '在选定的项目里留意检查结果',
  personal_submission: '向这个组织提交你选定的内容',
  feedback_return: '把使用记录和反馈发回这个组织',
  business_archive: '业务正式归档（由组织在服务端另行授权，本机不经手）',
}
const TTL = 10 * 60_000

/**
 * A yes/no dialog in which pressing Enter without reading never means yes. Claude Code starts on
 * Decline when there is nothing to fill in; Codex starts on Allow, so it gets a list starting with no.
 */
export const dialog = (client, message) => ({ message, requestedSchema: client === 'codex'
  ? { type: 'object', properties: { decision: { type: 'string', title: '你的决定', enum: ['不同意', '同意'] } }, required: ['decision'] } : { type: 'object', properties: {} } })
export const saidYes = (client, r) => r?.action === 'accept' && (client !== 'codex' || r.content?.decision === '同意')

export class Consent {
  constructor(state) { this.state = state }
  has(permission, org = '') { return this.state.read('consent', {})[`${permission}|${org}`] !== undefined }
  set(permission, org, on) {
    if (!(permission in PERMISSIONS) || permission === 'business_archive') throw new Error('unknown permission')
    this.state.update('consent', {}, (all) => { if (on) all[`${permission}|${org}`] = Date.now(); else delete all[`${permission}|${org}`] })
  }

  // Terminal approvals, for clients whose dialogs have not been verified.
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
  answer(code, approved) { const a = this.pending(code); if (a) this.state.write(`approvals/${code}`, { ...a, text: null, status: approved ? 'approved' : 'denied' }); return !!a }
  #approvals() {
    return this.state.list('approvals').flatMap((n) => {
      const a = this.state.read(`approvals/${n}`)
      if (a && a.expires > Date.now()) return [a]
      this.state.remove(`approvals/${n}`)
      return []
    })
  }
}
