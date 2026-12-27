/** Local checks. Findings name a rule and a field, never the matched text. */
import { scan } from './content-checks.mjs'
import { tell } from './lang.mjs'

export const canonical = (v) => Array.isArray(v) ? `[${v.map((x) => canonical(x ?? null)).join(',')}]`
  : v && typeof v === 'object' ? `{${Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`
  : JSON.stringify(v) ?? 'null'

// Fields of a client's own event objects. They never belong in something a person chose to share.
const RAW_EVENT = new Set(['transcript_path', 'tool_response', 'tool_input', 'last_assistant_message', 'cwd', 'environ', 'session_id'])
const rawFields = (v, at = '') => v && typeof v === 'object' ? Object.entries(v).flatMap(([k, x]) => [...(!Array.isArray(v) && RAW_EVENT.has(k) ? [{ rule: 'raw_event_field', path: `${at}/${k}` }] : []), ...rawFields(x, `${at}/${k}`)]) : []
export const checkOutgoing = (args) => [...scan(args), ...rawFields(args)]

const LABEL = {
  private_key: ['私钥', 'a private key'], api_token: ['访问令牌', 'an access token'], bearer_token: ['访问令牌', 'an access token'], jwt: ['登录凭据', 'a sign-in token'], credential_assignment: ['口令或密钥', 'a password or key'], connection_string: ['数据库连接串', 'a database address'],
  local_path: ['本机路径', 'a path on this computer'], hidden_text: ['看不见的文字', 'invisible characters'], local_draft: ['标记为只留本地的草稿', 'a draft marked to stay here'], chat_transcript: ['整段聊天记录', 'a whole conversation'], transcript_json: ['整段聊天记录', 'a whole conversation'], raw_event_field: ['客户端原始事件', 'raw events of the client'], binary: ['二进制内容', 'binary data'],
}
export const describeFindings = (f) => [...new Set(f.map((x) => tell(...LABEL[x.rule] ?? ['可执行内容', 'something that can be run'])))].join(tell('、', ', '))

/** Turns one correction the person selected into the lines that changed. Uses only what was passed in. */
export function correctionDiff({ before, after }) {
  const lines = (s) => s.split(/\r?\n|(?<=[。！？!?；;])/u).map((x) => x.trim()).filter(Boolean)
  const a = lines(before), b = lines(after)
  return { removed: a.filter((x) => !b.includes(x)), added: b.filter((x) => !a.includes(x)) }
}
