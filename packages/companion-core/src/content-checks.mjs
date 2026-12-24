/**
 * Content checks used on both sides: the Companion runs them before anything leaves the
 * machine, and the service runs them again before storing. No dependencies.
 * Findings carry a rule name and field path only, never the matched text.
 */
const PLACEHOLDER = new Set(['', '待补', '待定', '暂无', '无', 'todo', 'tbd', 'n/a', 'null', 'none', '-', '—', '...', '…', 'xxx', 'placeholder'])
export const isPlaceholder = (v) => typeof v !== 'string' || PLACEHOLDER.has(v.trim().toLowerCase().replace(/[。.!！?？]+$/u, (m) => (v.trim() === m ? m : '')))
/** Every leaf must say something. */
export function substantive(v) {
  if (Array.isArray(v)) return v.length > 0 && v.every(substantive)
  if (v && typeof v === 'object') return Object.keys(v).length > 0 && Object.values(v).every(substantive)
  if (typeof v === 'number' || typeof v === 'boolean') return true
  return typeof v === 'string' && !isPlaceholder(v)
}

const RULES = [
  ['private_key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['api_token', /\b(?:(?:sk|pk|rk)[-_]|(?:ghp|gho|ghs|github_pat|xox[abpr]|glpat|AKIA|ASIA|AIza|pchy_sk))[-_A-Za-z0-9]{12,}/],
  ['bearer_token', /\b(?:bearer|authorization)\s*[:=]?\s+[A-Za-z0-9._~+/-]{16,}/i],
  ['jwt', /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/],
  ['credential_assignment', /\b(?:password|passwd|secret|api[_-]?key|access[_-]?token|密码|口令|密钥)\s*[:=：]\s*\S{6,}/i],
  ['connection_string', /\b[a-z][a-z0-9+]{2,20}:\/\/[^\s/:@]+:[^\s@]+@/i],
  ['local_path', /(?:^|[\s"'(：:])(?:\/(?:Users|home|root)\/[^\s"')]+|[A-Za-z]:\\Users\\[^\s"')]+)/],
  ['local_draft', /LOCAL-DRAFT-ONLY/],
  ['chat_transcript', /(?:^|\n)\s*(?:user|assistant|human|用户|助手)\s*[:：][\s\S]*\n\s*(?:user|assistant|human|用户|助手)\s*[:：][\s\S]*\n\s*(?:user|assistant|human|用户|助手)\s*[:：]/i],
  ['transcript_json', /"(?:role|type)"\s*:\s*"(?:user|assistant)"[\s\S]*"(?:role|type)"\s*:\s*"(?:user|assistant)"/],
]
const EXECUTABLE = [
  ['shebang', /(?:^|\n)#!\s*\/\S+/],
  ['script_tag', /<script\b/i],
  ['pipe_to_shell', /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sudo\s+)?(?:ba|z)?sh\b/i],
  ['auto_run', /\b(?:postinstall|preinstall|autorun|on_install|run_on_load)\b\s*["']?\s*[:=]/i],
  ['code_eval', /\b(?:eval|exec|os\.system|subprocess\.\w+|child_process)\s*\(/],
  ['shell_block', /```\s*(?:sh|bash|zsh|shell|powershell|bat|cmd|python|py|js|javascript|ts|ruby|perl|php)\b/i],
  ['binary', /[\u0000-\u0008\u000e-\u001f]|data:[\w/+.-]+;base64,/],
]
/** @returns {{rule: string, path: string}[]} */
export function scan(value, { executable = true } = {}, path = '') {
  if (typeof value === 'string') {
    return [...RULES, ...(executable ? EXECUTABLE : [])].filter(([, re]) => re.test(value)).map(([rule]) => ({ rule, path: path || '/' }))
  }
  if (value && typeof value === 'object') return Object.entries(value).flatMap(([k, v]) => [...scan(k, { executable: false }, `${path}/key`), ...scan(v, { executable }, `${path}/${k}`)])
  return []
}
