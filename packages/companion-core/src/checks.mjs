/** Local checks. Findings name a rule and a field, never the matched text. */
import { scan } from './content-checks.mjs'

export const canonical = (v) => Array.isArray(v) ? `[${v.map((x) => canonical(x ?? null)).join(',')}]`
  : v && typeof v === 'object' ? `{${Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`
  : JSON.stringify(v) ?? 'null'

// Fields of a client's own event objects. They never belong in something a person chose to share.
const RAW_EVENT = new Set(['transcript_path', 'tool_response', 'tool_input', 'last_assistant_message', 'cwd', 'environ', 'session_id'])
const rawFields = (v, at = '') => v && typeof v === 'object' ? Object.entries(v).flatMap(([k, x]) => [...(!Array.isArray(v) && RAW_EVENT.has(k) ? [{ rule: 'raw_event_field', path: `${at}/${k}` }] : []), ...rawFields(x, `${at}/${k}`)]) : []
// The shared token rule also matches ids the service itself hands out for skills (skill_ and 24 hex digits).
const withoutIds = (v) => typeof v === 'string' ? v.replace(/\bskill_[0-9a-f]{24}(?![0-9A-Za-z_-])/g, 'skill') : Array.isArray(v) ? v.map(withoutIds) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, withoutIds(x)])) : v
export const checkOutgoing = (args) => [...scan(withoutIds(args)), ...rawFields(args)]

const LABEL = {
  private_key: '私钥', api_token: '访问令牌', bearer_token: '访问令牌', jwt: '登录凭据', credential_assignment: '口令或密钥', connection_string: '数据库连接串',
  local_path: '本机路径', local_draft: '标记为只留本地的草稿', chat_transcript: '整段聊天记录', transcript_json: '整段聊天记录', raw_event_field: '客户端原始事件', binary: '二进制内容',
}
export const describeFindings = (f) => [...new Set(f.map((x) => LABEL[x.rule] ?? '可执行内容'))].join('、')

/** Turns one correction the person selected into the lines that changed. Uses only what was passed in. */
export function correctionDiff({ before, after }) {
  const lines = (s) => s.split(/\r?\n|(?<=[。！？!?；;])/u).map((x) => x.trim()).filter(Boolean)
  const a = lines(before), b = lines(after)
  return { removed: a.filter((x) => !b.includes(x)), added: b.filter((x) => !a.includes(x)) }
}
