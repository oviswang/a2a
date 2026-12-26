/** What the shared checks change in the service: a command that runs a program without asking is told, marks without width are gone, a script keeps its joiners, and what was approved earlier can still be exported. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { esc } from '#service/html.ts'
import type { Tx } from '#core/db.ts'
import { plainName, plainTitle, sameName } from '#core/util.ts'
import { contentProblems } from '#domain/exports/checks.ts'
import { world } from '../harness.ts'
import { share } from './assets-fixtures.ts'

test('a command that runs a program without asking is told before the person confirms, and does not stop them', async () => {
  const w = await world(), lin = await w.session('lin', 'codex', 'studio'), d = share('skill'), look = async (steps: string, title = 'x') => (await lin.call('prepare_share', { ...d, title, payload: { ...d['payload'], steps } })).preview
  const told = await look('1. npx -y some-server'), quiet = await look('1. npx tsc'); assert.match(told.runs_unasked, /npx -y/); assert.deepEqual(told.not_ready, quiet.not_ready); assert.equal('runs_unasked' in quiet, false)
  assert.equal((await look('1. a', '\ufeffตรวจ\u200bคำ')).title, 'ตรวจคำ')
})
test('pages and names keep the joiners of a script and the three flags, and show or drop the others', () => {
  const flag = `\u{1f3f4}${[...'gbsct'].map((c) => String.fromCodePoint(0xe0000 + c.charCodeAt(0))).join('')}\u{e007f}`
  for (const s of ['می\u200cخواهم', 'क्\u200dष', flag, '👩\u200d🍳', '1\ufe0f\u20e3']) { assert.equal(esc(s), s); assert.equal(plainName(s), s); assert.equal(plainTitle(s), s) }
  assert.equal(esc('a\u200db\t\u202e'), 'a‹U+200D›b\t‹U+202E›'); assert.equal(plainName('a\u200db\n\u202ec'), 'abc'); assert.equal(plainTitle('\u202e'), '…')
  assert.equal(sameName('می\u200cخواهم', 'میخواهم'), true)
})
test('what was approved before the new rules can still leave in a package, a secret cannot', async () => {
  const found = await contentProblems(null as unknown as Tx, [{ ref: 'a@1', content: 'x\u202ey !`ls`' }, { ref: 'b@1', content: 'Passwort: Sommer2026!' }])
  assert.deepEqual(found, [{ ref: 'b@1', rules: ['credential_assignment'] }])
})
