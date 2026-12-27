/**
 * Content checks used on both sides: the Companion runs them before anything leaves the
 * machine, and the service runs them again before storing. No dependencies.
 * Findings carry a rule name and field path only, never the matched text.
 */
const PLACEHOLDER = new Set(['', '待补', '待定', '暂无', '无', 'todo', 'tbd', 'n/a', 'null', 'none', '-', '—', '...', '…', 'xxx', 'placeholder'])
export const isPlaceholder = (v) => typeof v !== 'string' || PLACEHOLDER.has(v.trim().toLowerCase().replace(/(?<![。.!！?？])[。.!！?？]+$/u, (m) => (v.trim() === m ? m : '')))
/** Every leaf must say something. */
export function substantive(v) {
  if (Array.isArray(v)) return v.length > 0 && v.every(substantive)
  if (v && typeof v === 'object') return Object.keys(v).length > 0 && Object.values(v).every(substantive)
  if (typeof v === 'number' || typeof v === 'boolean') return true
  return typeof v === 'string' && !isPlaceholder(v)
}

// Characters a reader does not see. Emoji keep the joiners they are made of.
const EMOJI = String.raw`(?<=\p{Extended_Pictographic}[\ufe0f\u{1f3fb}-\u{1f3ff}]?)\u200d(?=\p{Extended_Pictographic})|(?<=\p{Extended_Pictographic})\ufe0f|\ufe0f(?=\u20e3)`
const UNSEEN = new RegExp(String.raw`${EMOJI}|((?!\n)[\p{C}\p{Default_Ignorable_Code_Point}\u2028\u2029\u2800])`, 'gu')
/** Spells out invisible and direction characters, so that what a person approves is what is sent. Line breaks stay. */
export const spellOut = (text) => text.replace(UNSEEN, (c, unseen) => {
  if (!unseen) return c
  const hex = c.codePointAt(0).toString(16)
  return hex.length > 4 ? `\\u{${hex}}` : `\\u${hex.padStart(4, '0')}`
})

const KEYWORD = /(password|passwd|pwd|passphrase|secret(?: access)? key|secret|(?:api|private|encryption)[ _-]?key|access[_-]?key|(?:access|refresh|auth|api|bot|session|github|gitlab|npm)[ _-]?token|密码|口令|密钥)([\w-]{0,40})\\{0,2}["'”’]?[ \t]{0,5}(:=|=>|是[:：]|[:=：是为])\s{0,5}\\{0,2}(["'“‘`]?)([!#-&(-+\--:<-_a-~]{6,200})([^\r\n]?)/gi
// secret_ref, passwordPolicy, api_key_expires_at: about a credential, not one.
const ABOUT = /^(?:ref|id|at|policy|digest|hash|len|length|name|count|url|env|file|path|type|expires|expiry|ttl|hint|status|rule|min|max)s?$/i
const STANDS_FOR = /^(?:https?:\/\/|sha\d+[:-]|\d{4}-\d\d-\d\d|\d\d?:\d\d|[a-z]+_[\w.-]+@\d+$|\$\{|\$[A-Z_]+$|\$\(|<|\{|\[|\*+$|process\.env|os\.environ)/
const TALK = /^(?:required|optional|string|boolean|number|missing|expired|invalid|incorrect|rejected|forbidden|hidden|masked|redacted|unknown|example|disabled|enabled|rotated|revoked)$/i
/** A name for a credential followed by something that looks like its value, not like a sentence about it. */
function credential(text) {
  for (const [, word, rest, sign, quote, raw, next] of text.matchAll(KEYWORD)) {
    if (!/^(?:$|s$|[_\d-]|[A-Z])/.test(rest) || ABOUT.test(/(?:[A-Z]?[a-z]+|[A-Z]+)$/.exec(rest)?.[0] ?? '')) continue
    const value = raw.replace(/[.!?:)\]}]+$/, '')
    if (raw.length < 6 || STANDS_FOR.test(raw) || TALK.test(value)) continue
    if (!/^[A-Za-z]?[a-z]*(?:[-/][a-z]+)*$|^[A-Z]+$/.test(value)) return true
    // An ordinary word counts only where it is the whole value, and not after a name written as prose ("the API key: ...").
    if (quote ? /["'”’`\\]/.test(next) : sign === '=' ? !/\s/.test(next) : /^[,;，；]?$/.test(next) && raw === value && !/^secret$|\s/i.test(word + rest)) return true
  }
  return false
}

// Repetitions are bounded: these run on text of any size, on the service too.
const RULES = [
  ['private_key', /-----(?:BEGIN|END) [A-Z ]{0,30}PRIVATE KEY-----/],
  // The body without its first line: a DER key in base64, or two full lines of base64 that are not hex digests.
  ['private_key', /(?<![A-Za-z0-9+/])MII[A-Za-z0-9+/]{3}[A-Za-z0-9+/=\r\n]{54}|(?:^|\n)(?=[A-Fa-f0-9]{0,63}[G-Zg-z+/])[A-Za-z0-9+/]{64,76}(?:\r?\n|\\n)(?=[A-Fa-f0-9]{0,63}[G-Zg-z+/])[A-Za-z0-9+/]{64,76}(?![A-Za-z0-9+/])/],
  ['api_token', /\b(?:(?:sk|pk|rk)[-_]|(?:ghp|gho|ghs|github_pat|xox[abpr]|glpat|AKIA|ASIA|AIza|pchy_sk))[-_A-Za-z0-9]{12,}/],
  ['bearer_token', /\b(?:bearer|authorization)\s{0,5}[:=]?\s{1,5}[A-Za-z0-9._~+/-]{16,}/i],
  ['bearer_token', /\bauthorization\\{0,2}["']?\s{0,5}[:=]\s{0,5}\\{0,2}["']?(?:basic|token)\s{1,5}[A-Za-z0-9._~+/-]{8,}/i],
  ['jwt', /\beyJ[A-Za-z0-9_-]{8,600}\.[A-Za-z0-9_-]{8,8000}\.[A-Za-z0-9_-]{8}/],
  ['credential_assignment', { test: credential }],
  ['connection_string', /\b[a-z][a-z0-9+]{2,20}:\/\/[^\s/:@]{1,200}:[^\s@]{1,200}@/i],
  ['local_path', /(?:^|[\s"'(：:])(?:\/(?:Users|home|root)\/[^\s"')]+|[A-Za-z]:\\Users\\[^\s"')]+)|\bfile:\/\/(?:localhost)?\/[^\s"')]/i],
  ['local_draft', /LOCAL-DRAFT-ONLY/],
  ['hidden_text', /[\u{e0000}-\u{e007f}]|[\ufe00-\ufe0f\u{e0100}-\u{e01ef}]{2}/u],
  ['chat_transcript', /(?:^|\n)[ \t]{0,20}(?:user|assistant|human|用户|助手)\s{0,5}[:：][\s\S]*\n[ \t]{0,20}(?:user|assistant|human|用户|助手)\s{0,5}[:：][\s\S]*\n[ \t]{0,20}(?:user|assistant|human|用户|助手)\s{0,5}[:：]/i],
  ['transcript_json', /"(?:role|type)"\s{0,5}:\s{0,5}"(?:user|assistant)"[\s\S]*"(?:role|type)"\s{0,5}:\s{0,5}"(?:user|assistant)"/],
]
const EXECUTABLE = [
  ['shebang', /(?:^|\n)#!\s{0,5}\/\S+/],
  ['script_tag', /<script\b/i],
  ['pipe_to_shell', /\b(?:curl|wget)\b[^\n|]{0,1000}\|\s{0,5}(?:sudo\s{1,5})?(?:ba|z)?sh\b/i],
  ['auto_run', /\b(?:postinstall|preinstall|autorun|on_install|run_on_load)\b\s{0,5}["']?\s{0,5}[:=]/i],
  ['code_eval', /\b(?:eval|exec|os\.system|subprocess\.\w{1,40}|child_process)\s{0,5}\(|\bnew\s{1,5}Function\s{0,5}\(|\b(?:require|import)\s{0,5}\(\s{0,5}\\{0,2}["'`]/],
  ['shell_block', /```\s{0,5}(?:sh|bash|zsh|shell|powershell|bat|cmd|python|py|js|javascript|ts|ruby|perl|php)\b/i],
  ['shell_block', /```[ \t]{0,5}(?:go|golang|rust|rs|java|kotlin|kt|swift|scala|c|cc|cpp|c\+\+|c#|cs|csharp|lua|r|typescript|jsx|tsx|mjs|cjs|node|ps1|pwsh|fish|dart|groovy|awk|vbs?|applescript)(?=[\s{:]|$)/i],
  ['binary', /[\u0000-\u0008\u000e-\u001f]|data:[\w/+.-]{1,100};base64,/],
]
/** A SKILL.md header that asks for tools in advance. It is only text here, but the person confirming it should know it is there. */
export const grantsTools = (text) => /^\s{0,20}---[ \t]*\r?\n(?:(?!---)[^\n]*\n){0,100}?[ \t]*["']?allowed[-_]tools["']?[ \t]*:/i.test(text)
/** @returns {{rule: string, path: string}[]} */
export function scan(value, { executable = true } = {}, path = '', key = '') {
  if (typeof value === 'string' || typeof value === 'number') {
    const found = [...RULES, ...(executable ? EXECUTABLE : [])].filter(([, re]) => re.test(String(value))).map(([rule]) => rule)
    if (key && credential(`${key}="${value}"`)) found.push('credential_assignment')       // {"password": "..."} says so only with its key
    return [...new Set(found)].map((rule) => ({ rule, path: path || '/' }))
  }
  if (value && typeof value === 'object') return Object.entries(value).flatMap(([k, v]) => [...scan(k, { executable: false }, `${path}/key`), ...scan(v, { executable }, `${path}/${k}`, Array.isArray(value) ? key : k)])
  return []
}
