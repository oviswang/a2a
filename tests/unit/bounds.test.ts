/** Text and lists that are chosen to be slow, and how much of them is held at once. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { cellRule } from '#domain/business/imports.ts'
import { foreignText } from '#domain/assets/checks.ts'
import { validate } from '#core/execute.ts'
import { allOps } from '#domain/registry.ts'
import { grantsTools, isPlaceholder, scan, spellOut } from '#contracts/content-checks.mjs'
import { hasContact, scoreOnly, validateCandidate, validateDraft, KINDS } from '#contracts/kinds.ts'
import { cost, parts, tooSlow } from '../growth.ts'

const SIZE = 64 * 1024
const PUMPS = ['a', 'A', '0', ' ', '\n', '\t', '-', '_', '.', '@', '/', ':', '"', '`', '\\', '=', '元', '百', '👩', '👩\u200d', '\ufe0f', 'LY-', 'A-', 'AB_-', 'a-', 'a.', 'a@', 'a@a.', 'a/', 'a/a@', 'a a', 'user:', 'user:\n', '\nuser', '"role":', 'curl ', 'eyJaaaaaaaa.', 'password', 'password:', 'password="', 'token ', 'sk-', 'bearer ',
  '-----BEGIN ', '-----BEGIN A', '://', 'a://', 'ab://a:', 'org:', 'org:a', 'org_', 'org_0', '```', '```sh', 'import(', 'C:\\Users\\', '"/home/', 'MII', 'MIIaaa', '---\n', '--', 'x\n', 'data:', 'data:a/a', 'eval ', '19', 'postinstall ', '-ONLY', 'A-ONLY', '。', '?!', ')', '.x']
const HEADS = ['', 'a', '"', 'x/', 'a@', 'org:', '---\n', 'password=', 'user:\nuser:\n']

test('work that grows faster than its input is told from work on a slow machine', () => {
  const codes = parts((part) => Array.from({ length: 8192 * part }, (_, i) => i % 97)), sum = (list: number[], from: number) => { let n = 0; for (let i = from; i < list.length; i++) n = (n + list[i]!) | 0; return n }
  const pairs = (part: number) => { const list = codes(part); let n = 0; for (let i = 0; i < list.length; i++) n ^= sum(list, i); return n }
  const rounds = (part: number) => { const list = codes(part); let n = 0; for (let r = 0; r < 4096; r++) n ^= sum(list, 0); return n }
  // The limits are taken from this machine: it needs 3 times as long as allowed, whatever its speed.
  const slow = cost(() => pairs(1)), fair = cost(() => rounds(1))
  assert.match(tooSlow(pairs, slow / 3) ?? 'let through', /times as long as a sixteenth/); assert.equal(tooSlow(rounds, fair / 3), null)
  assert.equal(tooSlow(pairs, slow * 10), null, 'within the limit nobody asks how it grows'); assert.match(tooSlow(rounds, fair / 30) ?? 'let through', /times as long as a sixteenth/, 'ten times the limit is never the machine')
})

test('every text check answers 64 KB of hostile text quickly', () => {
  const own = new Set(['org_1', 'studio'])
  const checks: [string, (s: string) => unknown][] = [['scan', (s) => scan(s)], ['scan of a name', (s) => scan({ [s]: 'x' })], ['spellOut', spellOut], ['isPlaceholder', isPlaceholder], ['grantsTools', grantsTools], ['hasContact', hasContact], ['scoreOnly', scoreOnly], ['foreignText', (s) => foreignText(s, own)], ['cellRule', cellRule]]
  const slow: string[] = []
  for (const [name, check] of checks) for (const pump of PUMPS) for (const head of HEADS) {
    const s = parts((part) => `${head}${pump.repeat(Math.ceil(SIZE * part / pump.length))}z`), said = tooSlow((part) => check(s(part)), 100)
    if (said) slow.push(`${name} ${JSON.stringify(head + pump)}: ${said}`)
    if (slow.length > 3) assert.fail(slow.join('\n'))
  }
  assert.deepEqual(slow, [])
})

test('the bounded checks still find what they are for', () => {
  const own = new Set(['org_1', 'studio', 'a-b-c'])
  for (const s of ['org:rival', '见 org：rival', `org_${'0'.repeat(24)}`, 'rival/skill@1', 'x RIVAL-ONLY', 'A-B-ONLY', `${'A-'.repeat(500)}B-ONLY`, `${'A'.repeat(300)}-ONLY`, 'x-RIVAL-ONLY']) assert.ok(foreignText(s, own), s)
  for (const s of ['org:studio', 'studio/skill@1', 'STUDIO-ONLY', 'A-B-C-ONLY', 'READ-ONLY', 'APPEND-ONLY', 'read-only', 'https://x.test/a/skill@1', '']) assert.ok(!foreignText(s, own), s)
  for (const s of ['a@b.co', 'x.y+z@mail.example.com', '13800138000', '写信给 a.b@c.de 。']) assert.ok(hasContact(s), s)
  for (const s of ['a@b', '@b.co', 'a @ b.co', '113800138000']) assert.ok(!hasContact(s), s)
  assert.deepEqual(['=1+1', ' -2', 'https://a.test', 'x www.a.test', 'www.a.test', '{"a":1}', 'a\nb', 'x'.repeat(201), 'x'.repeat(200), 'plain'].map(cellRule), ['formula', 'formula', 'url', undefined, 'url', 'nested', 'nested', 'too_long', undefined, undefined])
})

/** Every list in a schema whose members must differ, and a value that holds `n` members there. */
function* lists(s: any, wrap: (v: unknown) => unknown = (v) => v, at = ''): Generator<{ at: string; schema: any; put: (v: unknown) => unknown }> {
  if (!s || typeof s !== 'object') return
  if (s.items) { if (s.uniqueItems) yield { at, schema: s, put: wrap }; yield* lists(s.items, (v) => wrap([v]), `${at}[]`) }
  for (const [k, v] of Object.entries(s.properties ?? {})) yield* lists(v, (x) => wrap({ [k]: x }), `${at}.${k}`)
  for (const c of ['oneOf', 'anyOf', 'allOf']) for (const b of s[c] ?? []) yield* lists(b, wrap, at)
}
test('a list that is longer than allowed is refused by its length, in every operation that has one', () => {
  let seen = 0
  for (const op of allOps) for (const l of lists(op.input)) {
    seen++
    const input = parts((part) => l.put(Array.from({ length: Math.ceil(9490 * part) }, (_, i) => ({ i }))))
    assert.equal(tooSlow((part) => validate(op.input, input(part)), 100), null, `${op.name}${l.at}`); const problems = validate(op.input, input(1)); assert.ok(problems.length > 0 && problems.length <= 20, `${op.name}${l.at}: ${problems.length} problems`)
    assert.ok(problems.some((p) => p.includes('maxItems')), `${op.name}${l.at}: ${problems[0]}`)
  }
  assert.ok(seen >= 40, String(seen))
})

test('what one call may contain, and what is said about it, stays small', () => {
  const op = allOps.find((o) => o.name === 'search_assets')!
  const many = Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`${'k'.repeat(500)}${i}`, 1])), said = validate(op.input, many)
  assert.ok(JSON.stringify(said).length < 2_000_000)
  assert.deepEqual(validate(op.input, { query: 'a'.repeat(1_000_000) }), ['/query maxLength'])
  assert.deepEqual(validate(op.input, { query: '字幕', nope: 1 }), ['/ additionalProperties:nope'])
  const lists = parts((part) => Array.from({ length: 5000 * part }, (_, i) => ({ i })))
  for (const kind of KINDS) for (const key of ['ordered_steps', 'exceptions', 'reasons', 'limits', 'options', 'rejected', 'allowed_uses', 'evidence_refs', 'required_checks']) {
    assert.equal(tooSlow((part) => { const list = lists(part); validateDraft(kind, {}, { [key]: list }); assert.ok(validateCandidate(kind, {}, { [key]: list, required_checks: list }).length <= 60) }, 250), null, `${kind} ${key}`)
  }
  assert.deepEqual(validateDraft('decision', { choice: 'a', alternative: 'b', revisit: 'c' }, { options: lists(1) }), [{ field: 'details.options', rule: 'maxItems' }])
})

test('a schema that somebody describes a method with is checked quickly, whatever stands in it', () => {
  const types = parts((part) => Array.from({ length: 4000 * part }, (_, i) => ({ i }))), body = (input_schema: unknown) => validateCandidate('skill', { inputs: 'a', steps: 'b', outputs: 'c' }, { template_rev: '1', input_schema, output_schema: { type: 'object' } })
  for (const schema of [(part: number) => ({ type: types(part) }), (part: number) => ({ type: 'object', properties: { a: { type: types(part) } } })]) { assert.equal(tooSlow((part) => body(schema(part)), 100), null); assert.deepEqual(body(schema(1)), [{ field: 'details.input_schema', rule: 'not_reproducible' }]) }
  assert.deepEqual(body({ type: ['object', 'null'], properties: { type: { type: 'string' } } }), [])
})
