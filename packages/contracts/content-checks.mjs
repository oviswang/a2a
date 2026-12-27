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

// Characters a reader does not see. What a picture is made of stays, and so does one joiner between two letters of a script that is written with it.
const JOINING = ['Arabic', 'Devanagari', 'Bengali', 'Gurmukhi', 'Gujarati', 'Oriya', 'Tamil', 'Telugu', 'Kannada', 'Malayalam', 'Sinhala'].map((s) => String.raw`(?=[\p{L}\p{M}])\p{Script_Extensions=${s}}`)
/** Pattern (flag u) of a joiner, U+200C or U+200D, that a word needs. Everywhere else a joiner is a character nobody sees. */
export const JOINER = String.raw`(?=[\u200c\u200d])(?:${JOINING.map((x) => String.raw`(?<=${x})[\u200c\u200d](?=${x})`).join('|')})`
const EMOJI = String.raw`(?<=\p{Extended_Pictographic}[\ufe0f\u{1f3fb}-\u{1f3ff}]?)\u200d(?=\p{Extended_Pictographic})|(?<=\p{Extended_Pictographic})\ufe0f|(?<=[0-9#*])\ufe0f(?=\u20e3)`
/** The three flags that are written with tags: England, Scotland and Wales. */
const FLAG = ['gbeng', 'gbsct', 'gbwls'].map((x) => `\u{1f3f4}${[...x].map((c) => String.fromCodePoint(0xe0000 + c.charCodeAt(0))).join('')}\u{e007f}`).join('|'), FLAGS = new RegExp(FLAG, 'gu')
const UNSEEN = new RegExp(String.raw`${FLAG}|${EMOJI}|${JOINER}|((?!\n)[\p{C}\p{Default_Ignorable_Code_Point}\u2028\u2029\u2800])`, 'gu')
/** The text with `mark` in place of each invisible or direction character. Line breaks, emoji and the joiners of a script stay. One rule for every place where a person reads something exactly. */
export const markHidden = (text, mark) => text.replace(UNSEEN, (c, unseen) => (unseen ? mark(c) : c))
/** Spells out invisible and direction characters, so that what a person approves is what is sent. */
export const spellOut = (text) => markHidden(text, (c) => {
  const hex = c.codePointAt(0).toString(16)
  return hex.length > 4 ? `\\u{${hex}}` : `\\u${hex.padStart(4, '0')}`
})
/** The same content without U+200B and U+FEFF, which files and Thai pages bring along and nobody means. To be done before anybody reads or approves it. */
export const tidy = (v) => (typeof v === 'string' ? v.replace(/[\u200b\ufeff]/g, '') : Array.isArray(v) ? v.map(tidy) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, tidy(x)])) : v)

/** One expression out of several. */
const joined = (flags, ...parts) => new RegExp(parts.map((p) => p.source).join(''), flags)
/** What a name for a credential is followed by: a sign, perhaps a quotation mark, and the value. */
const GAP = /\\{0,2}["'”’]?[ \t\u00a0\u202f\u200e\u200f]{0,5}/, VALUE = /\s{0,5}\\{0,2}(["'“‘\x60「『«]?)([!#-&(-+\--:<-_a-~]{6,200})([^\r\n]?)/
const KEYWORD = joined('gi', /(password|passwd|pwd|passphrase|secret(?: access)? key|secret|(?:api|private|encryption)[ _-]?key|access[_-]?key|(?:access|refresh|auth|api|bot|session|github|gitlab|npm)[ _-]?token|密码|口令|密钥)([\w-]{0,40})/, GAP, /(:=|=>|是[:：]|[:=：是为])/, VALUE)
/** The word for a password in the other languages of the service. The first ones are found inside longer words as well, the others only where a word begins. */
const WITHIN = /passw(?:o|ö)rt(?:er|es|s)?|kennw(?:o|ö)rt(?:er|es|s)?|パスワード|パスフレーズ|暗証番号|비밀번호|패스워드|암호|รหัสผ่าน|พาสเวิร์ด|密碼|密鑰/u
const BEGINS = joined('u', /[وبلف]?كلم(?:ة|ه) (?:ال)?(?:مرور|سر)|الرقم السري|رمز (?:ال)?مرور|باسو?رد|پاس[ \u200c]?ورڈ|رمز عبور|গোপন নম্বর|পাসও(?:\u09df|\u09af\u09bc)ার্ড(?:টি|টা|ের)?|पासवर्ड|कूटशब्द|पासकोड|contrase(?:ñ|n)as?|clave (?:secreta|de acceso)|(?<!palabras? )clave/u, /|mots? de passe|mdp|code secret|kata sandi|sandi|kata laluan|parol[ae] d.ordine|codice segreto|has(?:ł|l)(?:o|a|em)|senhas?|palavras?[- ]passe|парол(?:ь|я|ю|ем|и|ей)|кодовое слово|(?:ş|s)(?:i|İ)fre(?:si|niz|miz|m|n|leri|ler)?|parola(?:sı|nız|m)?|mật khẩu|mat khau|비번|合言葉/u)
// Written with one character for a letter and its mark, or with two.
const either = (words) => new RegExp(`(?:${words.source}|${words.source.normalize('NFD')})`, 'u')
const NAMES = new RegExp(String.raw`(${either(WITHIN).source}|(?<![\p{L}\p{M}\p{N}])${either(BEGINS).source})([\w-]{0,40})`, 'u'), SIGN = new RegExp(`(:=|=>|${either(/[:=：是为]|は|은|는|คือ|là(?=\s)/u).source})`, 'u')
const ELSEWHERE = joined('giu', NAMES, GAP, SIGN, VALUE)
/** They mean other things as well: a key of any kind, an entry, a code. */
const MANY_MEANINGS = /^(?:clave|has[łl]\p{L}*|sandi)$/iu
// secret_ref, passwordPolicy, api_key_expires_at: about a credential, not one.
const ABOUT = /^(?:ref|id|at|policy|digest|hash|len|length|name|count|url|env|file|path|type|expires|expiry|ttl|hint|status|rule|min|max)s?$/i
const STANDS_FOR = /^(?:https?:\/\/|sha\d+[:-]|\d{4}-\d\d-\d\d|\d\d?:\d\d|[a-z]+_[\w.-]+@\d+$|\$\{|\$[A-Z_]+$|\$\(|<|\{|\[|\*+$|process\.env|os\.environ)/
const TALK = /^(?:required|optional|string|boolean|number|missing|expired|invalid|incorrect|rejected|forbidden|hidden|masked|redacted|unknown|example|disabled|enabled|rotated|revoked|1password)$/i
/** A name for a credential followed by something that looks like its value, not like a sentence about it. */
function credential(text) {
  for (const [names, foreign] of [[KEYWORD, false], [ELSEWHERE, true]]) for (const [, word, rest, sign, quote, raw, next] of text.matchAll(names)) {
    if (!/^(?:$|s$|[_\d-]|[A-Z])/.test(rest) || ABOUT.test(/(?:[A-Z]?[a-z]+|[A-Z]+)$/.exec(rest)?.[0] ?? '')) continue
    const value = raw.replace(/[.!?:)\]}]+$/, '')
    if (raw.length < 6 || STANDS_FOR.test(raw) || TALK.test(value)) continue
    if (!/^[A-Za-z]?[a-z]*(?:[-/][a-z]+)*$|^[A-Z]+$/.test(value)) return true
    // An ordinary word counts only where it is the whole value, and not after a name written as prose ("the API key: ..."). In other languages a colon alone is prose, because TALK knows only English.
    if (foreign && MANY_MEANINGS.test(word)) continue
    if (quote ? /["'”’`\\」』»]/.test(next) : sign === '=' ? !/\s/.test(next) : !foreign && /^[,;，；]?$/.test(next) && raw === value && !/^secret$|\s/i.test(word + rest)) return true
  }
  return false
}

/** A whole line of base64 as keys are wrapped: 64, 70 or 76 characters with capitals, small letters and digits, so no digest in hexadecimal. */
const KEY_LINE = /(?:^|\n|\\n)[ \t>]{0,8}(?=[^\n]{0,75}[a-z])(?=[^\n]{0,75}[A-Z])(?=[^\n]{0,75}\d)(?:[A-Za-z0-9+/]{76}|[A-Za-z0-9+/]{70}|[A-Za-z0-9+/]{64})(?=\r?\n|\\n|$)/

// Repetitions are bounded: these run on text of any size, on the service too.
const RULES = [
  ['private_key', /-{2,5} ?(?:BEGIN|END) [A-Z0-9 ]{0,30}PRIVATE KEY|PuTTY-User-Key-File-\d|\bPrivate-(?:Lines|MAC): |b3BlbnNzaC1rZXktdjE|\bAGE-SECRET-KEY-1[0-9A-Z]{20}|"d"\s{0,5}:\s{0,5}"[A-Za-z0-9_-]{40,700}"|\bprivateExponent:\s/],
  ['private_key', KEY_LINE],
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
  ['hidden_text', { test: (text) => /[\u{e0000}-\u{e007f}]|[\ufe00-\ufe0f\u{e0100}-\u{e01ef}]{2}/u.test(text.replace(FLAGS, '')) }],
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
const TURN = joined('i', /^[ \t>]{0,20}(#{1,6}[ \t]{1,5})?(\*{2,3}|__)?/, /(?:(user|human|me|you|用户|我|你)|(assistant|chatgpt|claude|gemini|copilot|deepseek|助手))/, /(?:[ -]?\d[\w.]{0,5})?(?:[ \t]{0,3}(?:said|says|说|說))?[ \t]{0,3}(?:\*{2,3}|__)?[ \t]{0,3}([:：])?(?:\*{2,3}|__)?[ \t\r]{0,20}(?:($)|)/)
/** Three turns or more that name both sides, in the forms in which chats are copied: with a colon, or as a heading or in bold on a line of its own. */
function conversation(text) {
  let turns = 0, you = false, it = false
  for (const line of text.split(/\n|\\n/)) {
    const m = TURN.exec(line); if (!m || !(m[5] || (m[1] || m[2]) && m[6] !== undefined)) continue
    turns++; if (m[3]) you = true; else it = true
    if (turns >= 3 && you && it) return true
  }
  return false
}
const said = (who) => new RegExp(`["'](?:role|sender|type)["']\\s{0,5}:\\s{0,5}["'](?:${who})["']`, 'i'), BY_YOU = said('user|human'), BY_IT = said('assistant|model')
/**
 * Asked only of what comes in. An export does not ask it again (`stored`): what was approved earlier cannot be changed any more, and one method would hold back the whole package.
 * What a client runs or loads by itself when it reads a method is described at breakUp().
 */
const INCOMING = [
  ['hidden_text', /[\u202a-\u202e\u2066-\u2069]/],
  ['local_path', /(?<!\w)@["']?(?:~[\w.-]{0,40}[\\/]|\.\.[\\/]|\.[A-Za-z]|[A-Za-z]:[\\/]|\/(?:etc|home|root|Users|var|proc|private|mnt|opt|tmp)\b)/],
  ['chat_transcript', { test: conversation }],
  ['transcript_json', { test: (text) => BY_YOU.test(text) && BY_IT.test(text) }],
]
const FETCH = 'curl|wget|iwr|irm|Invoke-WebRequest|Invoke-RestMethod', SHELL = '(?:ba|z|da|k|fi)?sh'
const INCOMING_EXECUTABLE = [
  ['auto_run', /(?:^|[\s(（【「『《“])!`[^`]|(?:`{3}|~{3})!/],
  ['pipe_to_shell', new RegExp(String.raw`\b(?:${FETCH})\b[^\n|]{0,1000}\|\s{0,5}(?:(?:sudo\s{1,5})?tee\b[^\n|]{0,200}\|\s{0,5})?(?:sudo\s{1,5}(?:-\w{1,10}\s{1,5}){0,3})?(?:${SHELL}\b|iex\b|Invoke-Expression\b|(?:python[\d.]{0,5}|node|deno|perl|ruby|php)(?=\s{0,5}(?:$|[\n;&|)"'\x60。，]|-(?:\s|$))))`, 'i')],
  ['pipe_to_shell', new RegExp(String.raw`(?:\b(?:${SHELL}|source)|(?:^|\s)\.)\s{1,5}(?:-\w{1,10}\s{1,5}){0,3}<\(\s{0,5}(?:curl|wget)\b|(?:\b${SHELL}\s{1,5}(?:-\w{1,10}\s{1,5}){1,3}|\beval\s{1,5})["']?(?:\$\(|\x60)\s{0,5}(?:curl|wget)\b`, 'i')],
  ['pipe_to_shell', new RegExp(String.raw`\b(?:iex|Invoke-Expression)\b[\s(&"'$]{1,10}(?:${FETCH}|New-Object\s{1,5}(?:System\.)?Net\.WebClient)\b`, 'i')],
  ['shell_block', /~~~[ \t]{0,5}(?:sh|bash|zsh|shell|powershell|bat|cmd|python|py|js|javascript|ts|ruby|perl|php|go|golang|rust|rs|java|kotlin|kt|swift|scala|c|cc|cpp|c\+\+|c#|cs|csharp|lua|r|typescript|jsx|tsx|mjs|cjs|node|ps1|pwsh|fish|dart|groovy|awk|vbs?|applescript)(?=[\s{:]|$)/i],
]
/** A command that loads a package and runs it without asking. Common in instructions for setting something up, so it is told and not refused. */
export const runsUnasked = (text) => /\bnpx\s{1,5}(?:-y|--yes)\b|\b(?:bunx|uvx|pnpm\s{1,5}dlx|yarn\s{1,5}dlx)\s{1,5}[\w@]/i.test(text)
/**
 * Some clients run or load parts of a method by themselves, before the model or the person has seen it: the command in !`…`, a block that opens with ```!, and the file after
 * an @. A space in between makes each of them plain text again. For the finished file, because approved versions are not checked again. A name of a package, @scope/name,
 * stays whole, or the command that installs it would fetch something else. A file in a folder of the project may look the same, so the usual names of folders are no scope; one outside the project never looks like it.
 */
const PACKAGE = String.raw`(?!(?:src|lib|libs|apps?|docs?|notes|tests?|scripts|references|assets|config|data|public|private|secrets?)/)[a-z0-9][\w-]{0,63}/[a-z0-9][\w-]{0,99}(?:@(?:[\^~<>=]{0,2}\d[\w.+-]{0,30}|[a-z]{1,20}))?(?![\w/\\@-]|[.:]\S)`
const LOADED = new RegExp(String.raw`(?<!\w)@(?=["']?(?:[~./\\]|[A-Za-z]:[\\/]))|(?<![\w\x60])@(?!${PACKAGE})(?=["']\S|[^\s\x60]{0,255}?(?:[/\\]|\.\w)|[^\s\x60(]{0,255}?:\S)`, 'g')
export const breakUp = (text) => text.replace(/!(?=`)/g, '! ').replace(/(`{3}|~{3})!/g, '$1 !').replace(LOADED, '@ ')
/** What stands after each @ that breakUp() parts from it. */
export const loadedNames = (text) => [...text.matchAll(LOADED)].map((m) => /^["']?([^\s"'`]{0,255})/.exec(text.slice(m.index + 1, m.index + 260))[1]).filter(Boolean)

/** A SKILL.md header that asks for tools in advance. It is only text here, but the person confirming it should know it is there. */
export const grantsTools = (text) => /^\s{0,20}---[ \t]*\r?\n(?:(?!---)[^\n]*\n){0,100}?[ \t]*["']?allowed[-_]tools["']?[ \t]*:/i.test(text)
/** @returns {{rule: string, path: string}[]} */
export function scan(value, { executable = true, stored = false } = {}, path = '', key = '') {
  if (typeof value === 'string' || typeof value === 'number') {
    const text = tidy(String(value)), found = [...RULES, ...(stored ? [] : INCOMING), ...(executable ? EXECUTABLE : []), ...(executable && !stored ? INCOMING_EXECUTABLE : [])].filter(([, re]) => re.test(text)).map(([rule]) => rule)
    if (key && credential(`${key}="${text}"`)) found.push('credential_assignment')       // {"password": "..."} says so only with its key
    return [...new Set(found)].map((rule) => ({ rule, path: path || '/' }))
  }
  if (Array.isArray(value)) return value.flatMap((v, i) => scan(v, { executable, stored }, `${path}/${i}`, key))
  if (value && typeof value === 'object') return Object.entries(value).flatMap(([k, v]) => [...scan(k, { executable: false, stored }, `${path}/key`), ...scan(v, { executable, stored }, `${path}/${k}`, k)])
  return []
}
