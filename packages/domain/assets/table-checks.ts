/**
 * What may not stand in a table or long text that everybody here reads, and what has to be said before it is kept. A table puts the name of a thing and the thing itself into two cells,
 * where the checks of single texts see neither, so each cell is read with the one before it and with its heading. A finding names row, column and rule, never what stands there.
 */
import { scan } from '#contracts/content-checks.mjs'
import { readTable, type Table } from './table.ts'

export interface Found { rule: string; /** 0 is the row of headings. In a long text the line, from 1. */ row: number; column?: number }
type What = 'password' | 'login' | 'id_number' | 'bank_account' | 'pay' | 'home_address'

/** In the languages of the service. The first of each pair are found inside longer words as well, the others only as words of their own. */
const WORDS: Record<What, [RegExp, RegExp]> = {
  password: [/密码|密碼|口令|密钥|密鑰|门禁码|門禁碼|开门码|門鎖碼|门锁码|报警码|解锁码|パスワード|暗証番号|暗証コード|アクセスコード|解錠番号|ドアコード|비밀번호|패스워드|암호|출입 ?코드|รหัสผ่าน|รหัสเข้า|รหัสประตู|พาสเวิร์ด|passw(?:or|ör)[dt]|kennwort|passcode|passphrase/,
    /pwd|pin(?: ?code| no\.?| number)?|(?:door|access|alarm|gate|entry|security|safe|lock|keypad) code|api key|secret key|contraseñas?|clave (?:secreta|de acceso|(?:del? )?wi-?fi)|c[óo]digo de (?:acceso|acesso|entrada|seguridad|segurança|alarma|alarme)|mots? de passe|mdp|code (?:secret|d['’]acc[èe]s|d['’]entr[ée]e|porte|alarme)|senhas?|palavra-passe|(?:zugangs|tür|alarm|sicherheits)-?code|parola(?: d['’]ordine)?|codice (?:segreto|di accesso|porta|allarme)|hasł[oa]|kod (?:dostępu|do drzwi|alarmu|akses|pintu)|şifre(?:si)?|parolası|(?:giriş|erişim|kapı|alarm) kodu|парол[ья]|код (?:доступа|двери|от двери|домофона|сигнализации)|كلم(?:ة|ه) (?:ال)?(?:مرور|سر)|الرقم السري|رمز (?:ال)?(?:مرور|دخول|باب)|پاس ?ورڈ|رمز داخلہ|पासवर्ड|पासकोड|(?:एक्सेस|दरवाज़े का) कोड|পাসওয়ার্ড|গোপন নম্বর|অ্যাক্সেস কোড|kata sandi|sandi|kode (?:akses|pintu|alarm)|kata laluan|mật khẩu|mã (?:truy cập|cửa|pin)/],
  login: [/登录|登陆|登錄|登入|账号密码|帳號密碼|ログイン|로그인|เข้าสู่ระบบ/,
    /log-?in(?: details| data)?|log in|sign-?in|credentials|acceso|iniciar sesión|identifiants?|connexion|acesso|anmeldung|zugangsdaten|accesso|credenziali|logowanie|dane logowania|giriş(?: bilgileri)?|логин|вход|تسجيل الدخول|لاگ ان|लॉगिन|লগইন|^masuk$|log masuk|đăng nhập/],
  id_number: [/身份证|身分證|护照号|護照號|マイナンバー|パスポート番号|在留カード番号|주민등록번호|여권 ?번호|เลขบัตรประชาชน|เลขประจำตัวประชาชน|เลขหนังสือเดินทาง|personalausweis|reisepassnummer/,
    /nric(?: no\.?| number)?|fin no\.?|ssn|social security (?:no\.?|number)|national id(?: no\.?| number)?|id card (?:no\.?|number)|identity (?:card )?(?:no\.?|number)|passport (?:no\.?|number)|n[úu]mero de (?:dni|pasaporte|passaporte|identidad|identidade)|cpf|(?:carte d['’]identité|num[ée]ro de passeport)|ausweisnummer|(?:carta d['’]identità|numero (?:di|del) passaporto)|codice fiscale|pesel|nr dowodu|numer (?:dowodu|paszportu)|tc kimlik(?: no)?|kimlik (?:no|numarası)|pasaport (?:no|numarası)|(?:номер )?паспорта?|снилс|رقم (?:الهوية|جواز السفر|البطاقة)|شناختی کارڈ(?: نمبر)?|پاسپورٹ نمبر|आधार(?: (?:नंबर|संख्या))?|पासपोर्ट (?:नंबर|संख्या)|এনআইডি(?: নম্বর)?|জাতীয় পরিচয়পত্র(?: নম্বর)?|পাসপোর্ট নম্বর|nik|no\.? ktp|nomor (?:ktp|paspor)|no\.? (?:kad pengenalan|pasport|ic)|cccd|cmnd|số (?:cccd|cmnd|căn cước|hộ chiếu)/],
  bank_account: [/银行账号|银行帐号|银行账户|银行卡号|銀行帳號|銀行帳戶|銀行卡號|开户账号|口座番号|銀行口座|계좌 ?번호|은행 ?계좌|เลขที่บัญชี|เลขบัญชี|bankverbindung|kontonummer/,
    /bank (?:account|acct|a\/c)(?: no\.?| number)?|iban|(?:cuenta|n[úu]mero de cuenta) bancaria|cuenta bancaria|clabe|compte bancaire|^rib$|conta banc[áa]ria|bankkonto|conto (?:bancario|corrente)|(?:numer|nr) konta|konto bankowe|banka hesab[ıi]|hesap (?:no|numarası)|(?:номер )?банковск(?:ого|ий) сч[её]та?|расч[её]тный сч[её]т|(?:رقم )?الحساب (?:البنكي|المصرفي)|بینک اکاؤنٹ(?: نمبر)?|बैंक (?:खाता|अकाउंट)(?: (?:नंबर|संख्या))?|ব্যাংক (?:হিসাব|অ্যাকাউন্ট)(?: নম্বর)?|(?:no\.? |nomor )?rekening(?: bank)?|(?:no\.? |nombor )?akaun bank|(?:số )?tài khoản ngân hàng|số tài khoản/],
  pay: [/工资|薪资|薪酬|薪水|月薪|年薪|底薪|时薪|实发金额|給与|給料|月給|時給|年収|급여|월급|연봉|เงินเดือน|ค่าจ้าง/,
    /^pay$|(?:base|monthly|annual|hourly|gross|net|take-home) pay|salar(?:y|ies)|wages?|salarios?|sueldos?|n[óo]mina|salaires?|paie|sal[áa]rios?|lohn|(?:brutto|netto|grund|monats|jahres)?gehalt|시급|stipendi[oi]?|retribuzione|wynagrodzeni[ea]|pensja|płaca|maaş(?:ı|lar)?|зарплат[аы]|оклад|(?:ال)?رات?ب|الأجر|تنخواہ|वेतन|तनख्वाह|বেতন|gaji|upah|(?:tiền )?lương/],
  home_address: [/家庭住址|家庭地址|家庭住所|住家地址|自宅住所|집 ?주소|자택 ?주소|ที่อยู่บ้าน|privatadresse|wohnadresse|heimadresse/,
    /住址|現住所|(?:home|private|residential) address|(?:domicilio|direcci[óo]n) (?:particular|personal|de casa)|adresse (?:personnelle|priv[ée]e|du domicile)|endere[çc]o (?:residencial|pessoal|de casa)|indirizzo (?:di casa|privato|di residenza)|adres (?:domowy|zamieszkania|prywatny)|ev adresi|домашний адрес|عنوان (?:المنزل|السكن)|گھر کا پتہ|घर का पता|বাড়ির ঠিকানা|বাসার ঠিকানা|alamat rumah|địa chỉ nhà(?: riêng)?/],
}
const both = (r: RegExp): string => `${r.source}|${r.source.normalize('NFD')}`
const NAMED = Object.entries(WORDS).map(([what, [inside, alone]]) => [what as What, new RegExp(`${both(inside)}|(?<![\\p{L}\\p{M}\\p{N}])(?:${both(alone)})(?![\\p{L}\\p{M}])`, 'iu')] as const)
/** About such a thing, and not one: its rules, its length, how to change it, whether there is one, and goods that have one. */
const ABOUT = new RegExp(`${/规则|規則|政策|要求|长度|長度|位数|重置|重设|修改|更改|更换|找回|忘记|是否|负责|保管|有效|类型|方式|流程|制度|日期|ルール|規定|変更|再設定|有無|長さ|担当|규칙|정책|변경|재설정|길이|여부|นโยบาย|เปลี่ยน|รีเซ็ต|ความยาว/.source}|(?<![\\p{L}\\p{M}])(?:${/polic|rules?|length|reset|chang|forgot|lost|requir|needed|holder|owner|expir|format|type|date|day|grade|band|screen|page|url|pol[íi]tic|regla|regra|longitud|cambi|olvid|restablec|requ|politique|r[èe]gle|longueur|oubli|r[ée]initialis|alter|esquec|comprimento|richtlinie|regel|l[äa]nge|änder|vergess|zurücksetz|lunghezza|dimentic|reimpost|zasad|zmian|długo|kural|değişti|sıfırla|uzunlu|политик|правил|смен|сброс|длин|سياسة|تغيير|طول|پالیسی|تبدیل|नीति|बदल|রিসেট|পরিবর্তন|নীতি|aturan|kebijakan|ganti|ubah|panjang|dasar|tukar|quy định|đổi|độ dài/.source})`, 'iu')
/** Goods that are only called after it, whatever stands beside them: a number of a lock is none of its codes. */
const GOODS_OF_IT = /密码[锁箱本器]|密碼[鎖箱本器]|(?<!\p{L})(?:code|password|passcode|pin|keypad) (?:\p{L}+ )?(?:locks?|safes?|box(?:es)?|notebooks?)(?!\p{L})|zahlenschloss|codeschloss|(?:serrure|coffre) à code|cerradura (?:de|con) (?:contraseña|código)|кодов\p{L}+ зам\p{L}+/giu
/** What a short name of something, as a heading or the cell before the value, names. `about`: only how to change it, its rules and the like. In small letters dni are days, in Polish. */
function named(said: string): { what: What; about: boolean } | undefined {
  const s = said.replace(GOODS_OF_IT, ' ')
  const what = s.length > 48 || /[。！？；;]|[!?] |\p{L}{4}\. /u.test(s) ? undefined : /\bDNI\b/.test(s) ? 'id_number' : NAMED.find(([, re]) => re.test(s))?.[0]; return what && { what, about: ABOUT.test(s) }
}
/** As it is, and before that without a remark in brackets: "password (changed monthly)" is one all the same. */
const forms = (cell: string): string[] => { const tidy = (s: string): string => s.replace(/^[#>*\s-]+/, '').replace(/(?<![*:：\s])[*:：\s]+$/, '').replace(/[\s_]+/g, ' '), s = cell.normalize('NFKC'), last = Math.max(...[...')]】〕'].map((b) => s.lastIndexOf(b))) + 1; return [...new Set([tidy(s.slice(0, last).replace(/[([【〔][^)\]】〕]*[)\]】〕]/g, ' ') + s.slice(last)), tidy(s)])].filter(Boolean) }
const names = (cell: string): What | undefined => forms(cell).map(named).find((x) => x && !x.about)?.what
/** Each run of letters is tried from its first one only, here and below: otherwise a long one without an @ takes the square of its length. */
const ADDRESS = /(?:https?:\/\/|www\.)[!-~]+|(?<![\w.+-])(?:[\w.+-]+@[\w-]+(?:\.[\w-]+)+)+/g, NO_VALUE = /^(?:\d{1,4}[-/.年]\d{1,2}(?:[-/.月]\d{1,4}日?)?|\d{1,2}[:.]\d\d(?:[-–~]\d{1,2}[:.]\d\d)?|[<[{(].*)$/
/** Looks like the thing itself: no sentence about it, no day, no time, no address of a page. Without `what` only what can hardly be anything else, so no number of a form or a standard either. */
function value(cell: string, what?: 'password' | 'login'): boolean {
  const words = cell.normalize('NFKC').replace(ADDRESS, ' ').split(/[\s/|,;、，；：]+|(?<=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}])(?=[!-~])/u).filter(Boolean), short = words.length <= 3 && (cell.match(/[^\x00-\x7f]/gu)?.length ?? 0) <= 6
  return words.some((w) => {
    const x = /^[!-~]+/.exec(w)?.[0] ?? ''; if (!x || NO_VALUE.test(x) || x.length !== w.length && x.length < 6) return false
    const digit = /\d/.test(x), letter = /[A-Za-z]/.test(x), strange = /[^A-Za-z0-9_.,()'"-]/.test(x.replace(/^\+/, ''))
    if (!what && !strange && !/[a-z]/.test(x)) return false
    return x.length >= 6 && digit && letter || x.length >= 6 && strange && (digit || letter) || short && what === 'password' && digit && x.replace(/\D/g, '').length >= 3
  })
}
/** Goods are often numbered sk-100234-black. A key has one long part without an order in it, or says what it is for. */
const GOODS = /\b(?:sk|pk|rk)[-_][-_A-Za-z0-9]{12,}/g, mixed = (s: string): number => s.match(/\d(?=[A-Za-z])|[A-Za-z](?=\d)|[a-z](?=[A-Z])/g)?.length ?? 0
export const plainGoods = (s: string): string => s.replace(GOODS, (x) => { const parts = x.split(/[-_]/).slice(1); return /^(?:live|test|proj|prod|ant|or|svcacct|admin)$/i.test(parts[0]!) || parts.some((p) => p.length >= 16 || p.length >= 12 && mixed(p) >= 3) ? x : 'goods' })
const rulesOf = (s: string, key = ''): string[] => scan(plainGoods(s), {}, '', key).map((p) => p.rule)
/** A size or a price beside goods, which only have a password in their name: 密码键盘,30*40cm. */
const ofGoods = (name: string, x: string): boolean => /[*$&=+]/.test(x) && MEASURE.test(x.trim()) && !calls(name)
/** In India a PIN code says where a house stands: six digits, the first no 0. Not that of a door. */
const postal = (name: string, x: string): boolean => /^[1-9]\d{2} ?\d{3}$/.test(x.trim()) && /(?<!(?:door|access|alarm|gate|entry|security|safe|lock|keypad) )\bpin ?code[\s:：.#-]*(?:is)?\s*$/i.test(name)
/** With its name before it or above it. Where the name is one and says no more, a word or a few digits are enough. Where it is about one, or only the checks of single texts know it, it has to look like a password. `head`: both are headings, unless the table has none, so that a word beside it is the next heading. */
const pair = (name: string, cell: string, head = false): string | undefined => (cell.trim() && !postal(name, cell) && !ofGoods(name, cell) && forms(name).some((s) => {
  const n = named(s), known = (): boolean => !head && rulesOf(cell, s).includes('credential_assignment')
  return n && !n.about && (n.what === 'password' || n.what === 'login') ? value(cell, n.what) || known() : value(cell) && (n?.what === 'password' || known())
}) ? 'credential_assignment' : undefined)
/** Hardly anything else: letters, a digit and a sign between them or behind, and neither a size nor a price nor codes side by side: 35*25*50cm, HK$120, A4*100, B1&B2. */
const strange = (x: string): boolean => x.length >= 6 && /[A-Za-z]/.test(x) && /\d/.test(x) && /[!$%&*@^~+=]/.test(x) && !MEASURE.test(x)
const AMOUNT = '[A-Za-z]{0,3}\\$?\\d+(?:[.,]\\d+)*[A-Za-z]{0,3}', MEASURE = new RegExp(`^${AMOUNT}(?:[*&=+~%^/-]+${AMOUNT})*[%+]?$`)
/** The cell ends with the name of a password, whatever stands in brackets. So goods that have one in their name, as 密码键盘 or PIN code stickers, say nothing of the cells beside them. */
const ENDS = new RegExp(`(?:${both(WORDS.password[0])}|(?<![\\p{L}\\p{M}\\p{N}])(?:${both(WORDS.password[1])}))(?: ?wi-?fi)?$`, 'iu'), calls = (cell: string): boolean => names(cell) === 'password' && forms(cell).some((s) => ENDS.test(s))
const IS = /is|ist|est|es|è|é|为|為|是|は|:|=/, WITHIN = new RegExp(`(?:${both(WORDS.password[0])}|(?<![\\p{L}\\p{M}\\p{N}])(?:${both(WORDS.password[1])})(?![\\p{L}\\p{M}]))(?: *\\([^)]*\\))?[\\s"'“”*_]*(?:(${IS.source})[\\s"'“”*_]*)?(?<![A-Za-z0-9])([!-~]{4,})`, 'giu')
/**
 * A name and a password right behind it, in one cell or line. Within a sentence it has to look like nothing else, or the sentence says that this is it. Where the two are all there is, a word with digits or a number is enough, as in two cells;
 * but no code in capitals or with hyphens, no "12characters", no name of a program and no pin of a plug. What a handbook calls a bad password is nobody's.
 */
const EXAMPLE = /(?:\b(?:bad|weak|poor|strong|schlecht\p{L}*|schwach\p{L}*)|弱|强|強|不好的|太简单的|弱い|強い)\s*$/iu
const within = (said: string): boolean => { const line = said.normalize('NFKC').replace(ADDRESS, ' ').trim(); return [...line.matchAll(WITHIN)].some((m) => {
  const x = m[2]!.replace(/[.,;)"'\]]+$/, ''), before = line.slice(0, m.index), whole = before.length <= 24 && m.index + m[0].length === line.length, word = /^(?!\d{1,2}[a-z]+$|(?:office|windows|iphone|android|sha)\d)(?=(?:.*\d){2})[A-Za-z0-9]{8,}$/i.test(x) && /[a-z]/.test(x)
  if (EXAMPLE.test(before) || postal(line.slice(0, m.index + m[0].length - m[2]!.length), x)) return false
  return strange(x) || word && (!!m[1] || whole) || whole && /^\d{4,8}#?$/.test(x) && !/^pins?\b/i.test(m[0]) && !ABOUT.test(before)
}) }
/** What may not stand in the title or in what it is for: everybody sees both before anything is read. */
export const namesPassword = (title: string, about: string): boolean => [title, about, `${title} ${about}`].some(within)
/**
 * What a spreadsheet program would work out, and could send somewhere, when a colleague opens the file. =12, +65 6123 and -5 are none. A list often begins with one of these signs, with a remark in brackets behind the name:
 * so after + - @ it has to be a function that fetches or adds up, or one with a text in quotation marks, in whatever letters, but not image(s), and what is called with a | is a program, which ends with the name of a cell.
 */
const FORMULA = /^\s*(?:=.*(?<![\w.])[A-Za-z][\w.]*\(|[+@-].*\b(?:SUM|IMAGE|HYPERLINK|WEBSERVICE|IMPORT(?:XML|DATA|HTML|FEED|RANGE))\((?!s\))|[+@-][A-Z]{2,}\(\s*"|[=+@-][^|]*\|(?<=[A-Za-z]\w*\|).*![\w'"$])/is
/** The whole as it will be, and each cell. */
export function checkTable(t: Pick<Table, 'head' | 'rows'>, body: string): Found[] {
  const out: Found[] = [], seen = new Map<string, string[]>(), add = (rule: string, row: number, column?: number): void => { if (!out.some((f) => f.rule === rule && f.row === row && f.column === column)) out.push({ rule, row, ...(column ? { column } : {}) }) }
  const heads = t.head.map(names), pins = /^pins?(?: ?(?:no\.?|number|#))?$/i.test(t.head[0]!.trim())      // those of a plug, by which its rows are named
  for (const [r, cells] of [t.head, ...t.rows].entries()) {
    let before = '', called = false      // whether the row names a password before this cell
    for (const [c, x] of cells.entries()) {
      if (!x) continue
      const own = seen.get(x) ?? [...rulesOf(x), ...(within(x) ? ['credential_assignment'] : [])]; seen.set(x, own); for (const rule of own) add(rule, r, c + 1)
      if (FORMULA.test(x)) add('formula', r, c + 1)
      const beside = pair(before, x, !r) ?? (r && (c || !pins) ? pair(t.head[c]!, x) : undefined) ?? (called && x.normalize('NFKC').split(/[^!-~]+/).some(strange) && !/[!-~]@[!-~]+\./.test(x) ? 'credential_assignment' : undefined); if (beside) add(beside, r, c + 1)
      const over = heads[c]; if (r && over && over !== 'password' && over !== 'login') add(over, 0, c + 1)
      before = x; called ||= calls(x)
    }
  }
  if (!out.length) for (const rule of rulesOf(body)) add(rule, 0)
  return out
}
const isRow = (l: string): boolean => /^\s*\|.*\|\s*$/.test(l)
export function checkText(body: string): Found[] {
  const lines = body.split('\n'), out: Found[] = [], add = (row: number): void => { if (!out.some((f) => f.row === row)) out.push({ rule: 'credential_assignment', row }) }
  for (let i = 0; i < lines.length; i++) {
    if (isRow(lines[i]!)) { const from = i; while (i + 1 < lines.length && isRow(lines[i + 1]!)) i++; const t = readTable(lines.slice(from, i + 1).join('\n')); if ('head' in t) out.push(...checkTable(t, '').filter((f) => f.rule !== 'formula').map((f) => ({ rule: f.rule, row: from + 1 + (f.row ? f.row + 1 : 0) }))); continue }
    const next = lines.slice(i + 1, i + 3).findIndex((l) => l.trim()), at = i + 1 + next, strip = (s: string): string => s.replace(/^[#>*\s-]+/, ''), cut = /^(.{1,48}?)[:：=]\s*(.+)$/.exec(strip(lines[i]!))
    if (cut && pair(cut[1]!, cut[2]!) || within(lines[i]!)) add(i + 1); else if (next >= 0 && pair(lines[i]!, strip(lines[at]!))) add(at + 1)
  }
  for (const rule of rulesOf(body)) if (!out.some((f) => f.rule === rule)) { const n = lines.findIndex((l) => rulesOf(l).includes(rule)); out.push({ rule, row: n + 1 }) }
  return out
}

// ── Phone numbers and mail addresses: told, never refused ───────────────────────────────────────
const MAIL = /(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}/u
const RUN = /(?<![\p{L}\p{N}.,_/-])(?:\+|\()?\d[\d ().\-\u00a0\u2010-\u2013]{4,22}\d(?![\p{L}\p{N}_/])/gu, DAY = /\d{4}[-./]\d{1,2}[-./]\d{1,2}|\d{1,2}[-./]\d{1,2}[-./]\d{4}|\d{1,2}:\d\d/g
const PHONE_HEAD = /电话|電話|手机|手機|联系方式|聯絡|전화|연락처|휴대폰|โทร|เบอร์|(?<!\p{L})(?:tel|phone|mobile|cell|whatsapp|t[ée]l[ée](?:fono|phone|fone)|telefon|telefone|telefono|celular|handy|cep|телефон|тел|هاتف|جوال|فون|موبائل|फ़?ोन|फोन|मोबाइल|ফোন|মোবাইল|telepon|hp|điện thoại|sđt)(?!\p{L}{3})/iu
const OTHER_HEAD = /条码|條碼|条形码|订单|訂單|单号|單號|编号|編號|货号|貨號|型号|发票|運單|运单|税号|バーコード|注文番号|伝票|품번|주문|바코드|송장|บาร์โค้ด|(?<!\p{L})(?:bar-?codes?|ean|upc|gtin|sku|isbn|order|invoice|tracking|serial|part|item|article|model|lot|batch|ref(?:erence)?|tax|vat|code)(?!\p{L})/iu
const gtin = (d: string): boolean => [8, 12, 13, 14].includes(d.length) && [...d].reverse().reduce((n, c, i) => n + Number(c) * (i % 2 ? 3 : 1), 0) % 10 === 0
/** A number by which somebody can be called, as it is written in the places where the members work, whatever stands between its digits. */
function phone(cell: string, named: boolean): boolean {
  return (cell.normalize('NFKC').replace(DAY, ' ; ').match(RUN) ?? []).some((run) => {
    const d = run.replace(/\D/g, ''), n = d.length
    if (run.startsWith('+') || /^00[1-9]/.test(d) && /\D/.test(run)) return n >= 8 && n <= 15
    if (/^0\d{0,3}\.\d/.test(run) && !/\.\d+\./.test(run)) return false      // a number with a fraction
    return /^0[1-9]/.test(d) && n >= 9 && n <= 13 || /^(?:86)?1[3-9]\d{9}$/.test(d) || /^[689]\d{3} \d{4}$/.test(run.trim()) || /^\(?[2-9]\d\d\)?[ .-]{1,2}\d{3}[ .-]\d{4}$/.test(run.trim()) || named && n >= 7 && n <= 15
  })
}
/** In how many rows somebody can be reached. A column is judged as a whole, so that barcodes and order numbers are none. */
export function contactsIn(t: Pick<Table, 'head' | 'rows'>): number {
  const columns = t.head.map((h, c) => {
    const named = PHONE_HEAD.test(h), cells = t.rows.map((r) => r[c]!), digits = cells.filter((x) => /^\d{8,14}$/.test(x)), other = !named && (OTHER_HEAD.test(h) || digits.length > 0 && digits.filter(gtin).length * 2 >= digits.length)
    return cells.map((x) => MAIL.test(x) || !other && phone(x, named))
  })
  return t.rows.filter((_, r) => columns.some((c) => c[r])).length
}
export const contactsInText = (body: string): number => body.split('\n').filter((l) => MAIL.test(l) || phone(l, PHONE_HEAD.test(l))).length
