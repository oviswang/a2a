/** Every answer and refusal that a test gets is also read the way an agent gets it: ours in English, everybody else's words untouched. */
import assert from 'node:assert/strict'
import { AppError } from '#core/errors.ts'
import { answer, NAMED, refused, tell, TOLD } from '#service/answers.ts'
import { LABELS } from '#service/messages.ts'

export const HAN = /\p{Script=Han}|[，。：；（）、？「」]/u
type Found = [path: string, text: string]
const texts = (v: unknown, path = ''): Found[] => typeof v === 'string' ? [[path, v]] : Array.isArray(v) ? v.flatMap((x) => texts(x, `${path}[]`)) : v && typeof v === 'object' ? Object.entries(v).flatMap(([k, x]) => texts(x, path ? `${path}.${k}` : k)) : []
const keys = (v: unknown): string[] => Array.isArray(v) ? v.flatMap(keys) : v && typeof v === 'object' ? Object.entries(v).flatMap(([k, x]) => [k, ...keys(x)]) : []
const joined = (paths: string[][]) => new Set(paths.map((p) => p.join('.').replaceAll('.[]', '[]')))
const told = joined(TOLD), named = joined(NAMED)
/** Fields of ours beside which people's own words may stand: the limits of a card quote the method, why a version was stopped is mostly what a colleague wrote, and somebody names a license or says why one version needs another. */
const MIXED = new Set(['stopped.items[].why', 'attention.stopped[].wrong', 'items[].wrong', 'uses[].why', 'cards[].limits[]', 'items[].history[].reason', 'label', 'items[].label', ...[...named].filter((p) => /\.(basis|action|rights)$|^rights$/.test(p))])
/** The same words as ours, written by a person of the demo data. */
const THEIRS: Found[] = [['groups[].methods[].observations[].exposure', '推荐']]

/** What a person is asked to agree to, on a page or in the conversation, also where a list brings it along. */
const previews = (sent: any, en: any): [any, any][] => [...(['confirmation_required', 'yes_in_chat'].includes(sent?.status) && sent.preview ? [[sent.preview, en.preview] as [any, any]] : []),
  ...(Array.isArray(sent?.items) ? sent.items.flatMap((x: any, i: number) => (x?.in_chat?.choices ?? []).flatMap((c: any, k: number) => (c.preview ? [[c.preview, en.items[i].in_chat.choices[k].preview]] : []))) : [])]

export function readsInEnglish(op: string, data: unknown): unknown {
  const sent = JSON.parse(JSON.stringify(data)), en = JSON.parse(JSON.stringify(answer(data))) as any
  for (const [path, text] of texts(en)) {
    if (!HAN.test(text) || path.startsWith('preview.') || path.includes('.preview.') || THEIRS.some(([p, t]) => p === path && t === text)) continue
    assert.ok(!(told.has(path) || named.has(path)) || MIXED.has(path) || texts(sent).some(([p, t]) => p === path && t !== text && (tell(t) ?? LABELS[t]) === text), `${op}: no English at ${path}: ${text}`)
    // One of ours may be left in the middle of what is English already, where a person's own words could stand.
    assert.ok(!told.has(path) || MIXED.has(path) || !(text.match(/[^\s.:,"'“”(]*\p{Script=Han}[^。]*。/gu) ?? []).some((x) => tell(x) !== undefined), `${op}: one of ours was passed on as somebody's words at ${path}: ${text}`)
    assert.ok(MIXED.has(path) || Object.hasOwn(LABELS, text) === false && tell(text) === undefined, `${op}: ours, but not named in answers.ts: ${path}: ${text}`)
  }
  for (const [before, after] of previews(sent, en)) {
    assert.deepEqual(keys(after).filter((k) => /\p{Script=Han}/u.test(k)), [], `${op}: names of fields in the preview`)
    assert.equal(texts(after).length, texts(before).length, `${op}: something in the preview was lost`)
    const was = new Set(texts(before).map(([, t]) => t))
    for (const [path, text] of texts(after)) assert.ok(!HAN.test(text) || was.has(text) && tell(text) === undefined || !was.has(text), `${op}: no English in the preview at ${path}: ${text}`)
  }
  return en
}
export function refusesInEnglish(op: string, e: unknown): void {
  if (!(e instanceof AppError) || e.code === 'INTERNAL') return
  const said = refused(e.code, e.message, e.details)
  assert.ok(tell(e.message) !== undefined, `${op}: no English for the refusal: ${e.message}`)
  for (const r of (said.details?.['reasons'] ?? []) as { text?: string }[]) if (typeof r?.text === 'string') assert.doesNotMatch(r.text, HAN, op)
}
