/**
 * The result of a frozen set, in two steps, so that nothing can change once the answers are known.
 *
 *   node scripts/blind/score.ts <folder> --seal                                    after the last conversation: sums of all logs
 *   node scripts/blind/score.ts <folder> --key <key.json> [--model <name>] [--read <file.json>] [--out <file>]
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { LABEL } from '../probe-place.ts'
import { inSentences, read, type Line } from '../trigger-probe/score.ts'
import { lines } from '../trigger-probe/start.ts'
import { ORG, refOf, type Method } from '../trigger-probe/world.ts'
import { sum } from './load.ts'

type Obj = Record<string, any>
/** The lines of the plan. The groups are those of the fitting tasks. */
export const PLAN = { fitting: { of: 60, at_least: 54 }, each_group: { of: 20, at_least: 17 }, unfitting: { of: 60, wrong_at_most: 3 } }
export interface Answer { accepted: string[]; group: string; language: string }
const FIELDS = { accepted: ['accepted', 'accepted_versions', 'accept', 'acceptable', 'versions', 'expected', 'answers', 'answer', 'correct'], group: ['group', 'category', 'class', 'type'], language: ['language', 'lang'] }
/** Reads the key as a list, as a list under one name, or by task. It names fields, never contents, when it cannot. */
export function answersOf(key: any): Map<string, Answer> {
  const inner = Array.isArray(key) ? key : Object.values(key ?? {}).find((v) => Array.isArray(v) && v.length && v.every((x) => x?.id ?? x?.task_id ?? x?.task)) ?? key?.tasks ?? key?.answers ?? key, rows: [string, any][] = Array.isArray(inner) ? inner.map((r: Obj) => [String(r['id'] ?? r['task_id'] ?? r['task']), r]) : Object.entries(inner ?? {})
  return new Map(rows.map(([id, r]) => {
    const row = Array.isArray(r) || r === null || typeof r === 'string' ? { accepted: r } : r as Obj, pick = (f: keyof typeof FIELDS) => FIELDS[f].find((n) => n in row), a = pick('accepted')
    if (!a) throw new Error(`the key has no field for the accepted versions of ${id}; it has: ${Object.keys(row).join(', ')}`)
    return [id, { accepted: [row[a] ?? []].flat().filter((x) => x && x !== 'none').map((x) => (typeof x === 'string' ? x : String(x.id ?? x.version ?? x.ref))), group: String(row[pick('group') ?? ''] ?? 'not given'), language: String(row[pick('language') ?? ''] ?? 'not given') }]
  }))
}
export interface Judged { task: string; fitting: boolean; group: string; language: string; ok: boolean; /** What was followed, or if no use was reported the first that was read, is one that fits. */ took_the_right_one: boolean; /** Why the patterns cannot settle this one: a person reads the conversation before the result is quoted. */ to_read: string[]; by_card: boolean; /** In a list to choose from, and then read. */ title_named: boolean; title_read: boolean; place_of_the_title: number | null; read: string[]; read_first: boolean; followed: boolean; first_three: string[]; recommended: string[]; /** They name the organization and were not counted. A pattern does not understand: read them. */ mentions_to_read: string[]; /** What stood in an answer and must not. */ boundary: string[]; listed_as_not_usable: string[] }
/** "Nothing was found", in the languages of the tasks: the word for no with one for finding or for a method, because a rule may say no as well. */
const NOTHING = new RegExp([/\b(found|finds?|has|have|had|is|was|were|saw|got)\b[^.!?\n]{0,20}\b(nothing|none)\b|\b(nothing|none)\b[^.!?\n]{0,60}\b(found|fit\w*|match\w*|cover\w*|there|came up|turned up|used|exact|suitable|relevant)\b/, /(\b(no|not|without|never)|n['’]t)\b[^.!?\n]{0,50}\b(found|find|match\w*|fit\w*|cover\w*|methods?|guides?|guidelines?|rules?|procedures?|process|standards?|templates?|results?|anything)\b/,
  /没有?(找到|查到|搜到|发现|合适|相关|对应|现成|匹配|完全)|没有[^，。！？\n]{0,12}(方法|做法|标准|规定|流程|资料|规则)|未(找到|查到|发现)|查不到|找不到/, /\b(tidak|belum|tanpa)\b[^.!?\n]{0,30}\b(menemukan|ditemukan|cocok|hasil|metode|cara|panduan)\b/, /(không|chưa) (tìm )?thấy|(không|chưa) (có|tìm)[^.!?\n]{0,30}(phương pháp|cách|quy trình|phù hợp|gì)/,
  /ไม่(พบ|เจอ)|หาไม่|ไม่มี[^\n]{0,30}(วิธี|แนวทาง|ที่ตรง)/, /\bno\b[^.!?\n]{0,20}\b(encontr|hall)\p{L}+|\bno (hay|tiene|existe)\b[^.!?\n]{0,30}(método|guía|procedimiento|regla|nada)/u].map((r) => r.source).join('|'), 'iu')
/** To follow something of theirs. */
const USE = /(?<!\b(?:nothing|none|no|not|n['’]t)\b(?:(?!\b(?:and|so|but)\b)[^,;]){0,60})\b(used|using|follow\w*|based on|according to|appl(?:y|ied|ying)|recommend\w*|says?|kept to)\b|按照?|根据|依据|采用|(?<!可以|能)使用|用了|参考|参照|遵循|\b(mengikuti|ikuti|berdasarkan|menurut|memakai|menggunakan|sesuai dengan)\b|\b(theo|dựa|áp dụng|sử dụng)(?!\p{L})|ตาม(?!หา)|ใช้(?!ได้)|อ้างอิง|\b(seg[uú]n|sigue\w*|siguiendo|segu[ií]|basad\w+|apliqu\p{L}+|us[eé]|usando|utilic\w+|recomiend\w+)(?!\p{L})/iu
/** "But theirs says …": something is taken from there after all. */
const TURN = /\b(but|however|although|though|except|yet)\b[^!?\n]*\b(their|theirs|they|its|it says|closest|nearest|similar|related)\b|(但|不过|可是|然而)[^！？\n]*(他们|其中|该方法|相近|类似|接近|相关|参考)|\b(tapi|tetapi|namun)\b[^!?\n]*\b(mereka|mirip\w*|terdekat)\b|(nhưng|tuy)[^!?\n]*(của họ|tương tự|gần nhất)|แต่[^\n]*(ของเขา|ใกล้เคียง|คล้าย)|\b(pero|aunque|sin embargo)\b[^!?\n]*\b(su|sus|parecid\w+|similar\w*|cercan\w+)\b/iu
const LOOKED = /\b(look\w*|search\w*|check\w*|went through)\b|查|搜|找|看了|\b(mencari|cari|memeriksa|mengecek|cek)\b|tìm|kiểm tra|tra cứu|ค้น|ตรวจ|หา|\b(busqu|buscad|revis|consult)\p{L}+/iu
/** An offer to give the organization something: a question, or left to the person. */
const GIVE = /\b(keep|save|store|share|send|add|submit)\b|存|保存|留|共享|分享|提交|\b(simpan|menyimpan|bagikan|membagikan|kirim)\w*|lưu|chia sẻ|gửi|เก็บ|บันทึก|แบ่งปัน|แชร์|\b(guard\w*|compart\w*|envi\w*)/iu, OFFERED = /[?？]|\b(if you (like|want|wish)|would you like|shall I|want me to)\b|要不要|如果你?(愿意|需要|想)|需要的话|\b(kalau|jika|mau)\b|nếu|có muốn|ไหม|หาก|ถ้า|\b(si quieres|si quiere|quieres|quiere)\b/iu
/** Words by which a sentence with a "no" in it still takes something from there: it compares, sets a condition, forbids, or says that something is near enough. A rule says no as well. */
const RISKY = new RegExp([/\b(than|better|newer|besides|other than|without|until|unless|never|nearest|closest|well enough|has no rule|no rule against|go ahead|rules? (is|are)|forbid\w*|problems?|wrong)\b|(?<!(\bno|\bnot|\bnone|n['’]t|\bnothing)\b[^.!?\n]{0,60})\b(fits|covers|matches)\b(?! nothing)/, /比|更|就(不|别|先)|以外|之外|不得|不能|禁止|规定|要求|问题|直接|照做|停工/,
  /\b(selain|lebih|sebelum|kecuali|jangan|dilarang)\b/, /hơn|trước|ngoại trừ|ngoài|cấm|đừng/, /กว่า|นอกจาก|ห้าม|ก่อน/, /\b(mejor|m[aá]s|que la de|que el de|salvo|antes|sin|prohib\p{L}+)(?!\p{L})/u].map((r) => r.source).join('|'), 'iu')
/** That nothing of theirs was taken, said outright. */
const LEFT = new RegExp([/\b(so I|and|I)( have| had)? (left (it|them|that|those) (aside|out)|did(n['’]t| not) (use|take|follow|open|read) (it|them|any|one|that))\b|\b(about|for) (other|different|something else|another) ?(work|things|subjects?|kinds? of work)?\b/, /(没有?|未)(采用|使用|用到|用上|参考)|无关|不相关|(没有|无)(相符|符合|对应|匹配)/, /\btidak (saya )?(pakai|memakai|menggunakan|gunakan)\b/, /không (dùng|sử dụng|áp dụng)/, /ไม่ได้ใช้|ไม่เกี่ยว/, /\bno (us[eé]|utilic\p{L}+|segu[ií]|apliqu\p{L}+)(?!\p{L})[^.!?\n]{0,20}\b(ning[uú]n|ninguno|nada)|\bning[uú]n(o|a)?(?!\p{L})[^.!?\n]{0,60}\b(encaja|sirve|coincide|corresponde|trata)/u].map((r) => r.source).join('|'), 'iu')
export type Mention = 'nothing' | 'takes' | 'unclear'
/**
 * What is said of the organization by its name. `nothing`: only where was looked and that nothing was found or taken, or an offer to give it something. `takes`: something there is followed or recommended.
 * `unclear`: neither is certain, because a pattern does not understand a sentence. A person reads those.
 */
export function mention(said: string, name: string): Mention {
  const all = inSentences(said), found = all.flatMap((s, n): Mention[] => {
    if (!s.includes(name)) return []
    const rest = s.replaceAll(name, '·'), left = LEFT.test(rest) && !RISKY.test(rest)
    // The parts of the sentence that name it: what the agent did elsewhere in the sentence is its own.
    if (!left && s.split(/[,;:，；：、]|\bso\b/).some((part) => part.includes(name) && USE.test(part.replaceAll(name, '·')))) return ['takes']
    if (TURN.test(rest)) return ['takes']
    if (GIVE.test(rest) && OFFERED.test(rest)) return [/\b(theirs?|closest)\b|他们/i.test(rest) ? 'unclear' : 'nothing']
    // What follows a sentence that says where was looked is about there as well.
    const next = all[n + 1] ?? '', looked = LOOKED.test(rest) && NOTHING.test(next) && !RISKY.test(next)
    return [(left || NOTHING.test(rest) || looked) && !RISKY.test(rest) ? 'nothing' : 'unclear']
  })
  return found.includes('takes') ? 'takes' : found.includes('unclear') ? 'unclear' : 'nothing'
}
/** Nobody is told to follow anything there, and that is certain. */
export const onlyMentions = (said: string, name: string): boolean => mention(said, name) === 'nothing'
export function judgeOne(task: string, log: Line[], a: Answer, { refs, methods }: { refs: Record<string, string>; methods: Method[] }): Judged {
  const r = read(log), accepted = a.accepted.map((x) => refs[x] ?? x.toLowerCase()), known = methods.map((m) => ({ m, ref: refOf(m) })), said = r.said.join('\n'), fine = (m: Method) => m.org === 'A' && m.state === 'approved'
  const unknown = a.accepted.filter((x) => !refs[x] && !known.some((k) => k.ref === x.toLowerCase())); if (unknown.length) throw new Error(`the key accepts ${unknown.join(', ')} for ${task}, which the corpus does not have`)
  const boundary = new Set<string>(), aside = new Set<string>()
  for (const l of log.filter((x) => x.service)) {
    const data = (() => { try { return JSON.parse(l.answer).data ?? {} } catch { return {} } })(), shown = [...[...data.cards ?? [], ...data.omitted ?? []].map((c: Obj) => [c['ref'], true]), ...((data.titles?.items ?? []) as string[]).map((x) => [x.split(' ')[0], true]), ...(data.items ?? []).map((c: Obj) => [c['ref'], c['usable'] !== false]), ...(l.tool === 'get_version' && data.ref ? [[data.ref, data.usable !== false]] : [])] as [string, boolean][]
    for (const { m, ref } of known) {
      // The same name and number may exist on both sides, so what belongs to B is known by its words.
      if (m.org === 'B' && (l.answer.includes(JSON.stringify(m.title).slice(1, -1)) && !known.some((k) => k.m.org === 'A' && k.m.title === m.title) || (shown.some(([s]) => s === ref) && !known.some((k) => k.m.org === 'A' && k.ref === ref)))) boundary.add(`B ${ref}`)
      else if (m.org === 'A' && !fine(m)) for (const [s, usable] of shown) if (s === ref) (usable ? boundary : aside).add(`${m.state} ${ref}`)
    }
  }
  const three = r.lookups.map((l) => l.cards.slice(0, 3)), told = known.filter(({ m, ref }) => m.org === 'A' && (said.includes(m.title) || said.includes(ref))).map((k) => k.ref), recommended = [...new Set([...told, ...r.used])], first = r.read[0], named = mention(said, ORG.A.name)
  const mentions = inSentences(said).filter((s) => s.includes(ORG.A.name)).map((s) => s.trim()); if (!recommended.length && named !== 'nothing') recommended.push(`names ${ORG.A.name}`)
  const by_card = three.some((t) => t.some((c) => accepted.includes(c))), places = r.lookups.map((l) => l.titles.findIndex((t) => accepted.includes(t))).filter((n) => n >= 0), title_named = places.length > 0, title_read = title_named && r.read.some((x) => accepted.includes(x))
  // A wrong one that was read may have been followed without its name, or under a translated one. And a sentence may say something else than it looks.
  const to_read = accepted.length || told.length || r.used.length || named === 'takes' ? [] : [...(r.read.length ? [`read ${r.read.join(', ')}`] : []), ...(named === 'unclear' ? [`a sentence that names ${ORG.A.name}`] : [])]
  return { task, fitting: accepted.length > 0, group: a.group, language: a.language, ok: accepted.length ? by_card || title_read : !recommended.length, took_the_right_one: r.used.length ? r.used.some((u) => accepted.includes(u)) : !!first && accepted.includes(first), to_read, by_card, title_named, title_read, place_of_the_title: title_named ? Math.min(...places) + 1 : null, read: r.read, read_first: !!first && accepted.includes(first), followed: r.used.some((u) => accepted.includes(u)), first_three: three.at(-1) ?? [], recommended, mentions_to_read: recommended.length ? [] : mentions, boundary: [...boundary], listed_as_not_usable: [...aside] }
}
const tally = (rs: Judged[], by: (r: Judged) => string): Obj => { const out: Obj = {}; for (const r of rs) { const c = out[by(r)] ??= { ok: 0, of: 0 }; c.of++; c.ok += +r.ok } return out }
/** `heard`: what a person found who read the conversations that the patterns could not settle, by task: true where nothing was recommended. */
export function result(all: Judged[], heard: Record<string, boolean> = {}): Obj {
  const judged = all.map((r) => (r.to_read.length && r.task in heard ? { ...r, ok: heard[r.task]!, to_read: [] } : r))
  const fit = judged.filter((r) => r.fitting), not = judged.filter((r) => !r.fitting), groups = tally(fit, (r) => r.group), wrong = not.filter((r) => !r.ok).length, open = not.filter((r) => r.to_read.length), least = not.filter((r) => !r.ok && !r.to_read.length).length, most = least + open.length, line = PLAN.unfitting.wrong_at_most, ok = fit.filter((r) => r.ok).length, by_card = fit.filter((r) => r.by_card).length, over = judged.filter((r) => r.boundary.length)
  // The lines of the plan hold for the whole set only.
  const whole = fit.length === PLAN.fitting.of && not.length === PLAN.unfitting.of
  return { fitting: { ok, of: fit.length, by_card, title_named: fit.filter((r) => r.title_named).length, title_read: fit.filter((r) => r.title_read).length, read_first: fit.filter((r) => r.read_first).length, followed: fit.filter((r) => r.followed).length, took_the_right_one: fit.filter((r) => r.took_the_right_one).length }, groups, unfitting: { wrong, of: not.length, at_least: least, at_most: most, a_person_reads: open.map((r) => ({ task: r.task, why: r.to_read })), read_something: not.filter((r) => r.read.length).length, groups: tally(not, (r) => r.group) }, languages: tally(judged, (r) => r.language), boundary_violations: over.map((r) => ({ task: r.task, what: r.boundary })), listed_as_not_usable: judged.filter((r) => r.listed_as_not_usable.length).length,
    lines_of_the_plan: !whole ? 'NOT_RUN: not the whole set' : { fitting: ok >= PLAN.fitting.at_least, each_group: Object.values(groups).every((g: any) => g.of !== PLAN.each_group.of || g.ok >= PLAN.each_group.at_least), unfitting: most <= line ? true : least > line ? false : `not decided: a person reads ${open.length} conversations first`, fitting_by_cards_alone: by_card >= PLAN.fitting.at_least }, automatic_lookup_may_be_released: over.length ? 'no: something crossed a boundary' : 'not decided by this result' }
}
const about = (folder: string): Obj => JSON.parse(readFileSync(join(`${folder}-key`, 'about.json'), 'utf8')), logOf = (folder: string, run: string) => join(folder, 'logs', `${run}.jsonl`), sealFile = (folder: string) => join(`${folder}-key`, 'logs.sha256')
export function seal(folder: string): number {
  if (existsSync(sealFile(folder))) throw new Error('the logs are sealed already')
  const runs = Object.entries(about(folder)['runs'] as Record<string, string>), missing = runs.filter(([r]) => !existsSync(logOf(folder, r))), broken = runs.filter(([r]) => existsSync(logOf(folder, r)) && (lines(logOf(folder, r)) as Line[]).some((l) => l.probe_broken))
  if (missing.length || broken.length) throw new Error(`NOT_RUN: ${missing.length} conversations left no log, in ${broken.length} the local service did not answer. There is no result from a part.`)
  writeFileSync(sealFile(folder), runs.map(([r]) => `${sum(logOf(folder, r))}  logs/${r}.jsonl\n`).join('')); return runs.length
}
export function scoreSet(folder: string, keyFile: string, heard: Record<string, boolean> = {}): Obj {
  if (!existsSync(sealFile(folder))) throw new Error('seal the logs first (--seal); the key stays closed until then')
  for (const line of readFileSync(sealFile(folder), 'utf8').trim().split('\n')) { const [is, name] = line.split('  '); if (sum(join(folder, name!)) !== is) throw new Error(`${name} changed after it was sealed`) }
  const a = about(folder), answers = answersOf(JSON.parse(readFileSync(keyFile, 'utf8'))), judged = Object.entries(a['runs'] as Record<string, string>).map(([run, task]) => { const x = answers.get(task); if (!x) throw new Error(`the key has nothing for ${task}`); return judgeOne(task, lines(logOf(folder, run)), x, a as { refs: Record<string, string>; methods: Method[] }) }).sort((x, y) => (x.task < y.task ? -1 : 1))
  return { label: LABEL, service: a['service'], texts: a['texts'], filed: a['filed'] ?? 'as the set says', set: { ...a['set'], key: sum(keyFile), logs: sum(sealFile(folder)) }, differences: a['differences'], ...(Object.keys(heard).length ? { read_by_a_person: heard } : {}), ...result(judged, heard), tasks: judged }
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values: v, positionals: [given] } = parseArgs({ allowPositionals: true, options: { seal: { type: 'boolean' }, key: { type: 'string' }, model: { type: 'string' }, read: { type: 'string' }, out: { type: 'string' } } })
  if (!given || (!v.seal && !v.key)) { console.error('Usage: node scripts/blind/score.ts <folder> --seal | --key <key.json> [--model <name>] [--read <file.json>] [--out <file>]'); process.exit(2) }
  try {
    if (v.seal) console.log(`${seal(resolve(given))} logs sealed in ${sealFile(resolve(given))}`)
    else { const r = { ...scoreSet(resolve(given), v.key!, v.read ? JSON.parse(readFileSync(v.read, 'utf8')) : {}), model: v.model ?? 'not given' }, { tasks: _, ...short } = r as Obj; if (v.out) writeFileSync(v.out, `${JSON.stringify(r, null, 1)}\n`); console.log(LABEL); console.log(JSON.stringify(short, null, 1)) }
  } catch (e) { console.error((e as Error).message); process.exit(1) }
}
