import test from 'node:test'
import assert from 'node:assert/strict'
import { AppError } from '#core/errors.ts'
import { ABOUT, fieldOf } from '#service/pages/refused.ts'
import { refusals } from '../../scripts/texts.ts'

test('a page finds the field that a refusal is about, however the operation names it', () => {
  const at = (details?: Record<string, unknown>, message = 'x') => fieldOf(new AppError('INVALID', message, details ? { details } : {}))
  assert.equal(at({ field: 'user_id' }), 'member'); assert.equal(at({ findings: [{ path: 'reason' }] }), 'reason'); assert.equal(at({ problems: ['/reasons minLength'] }), 'reasons'); assert.equal(at({ problems: ['/ required:text'] }), 'text'); assert.equal(at({ problems: [{ field: 'valid_until' }] }), 'until')
  assert.equal(at({ findings: [{ path: 'purpose.0' }] }), 'label'); assert.equal(at({ findings: [{ path: 'purpose.2' }] }), 'other'); assert.equal(at({ findings: [{ path: 'purpose' }] }), 'purpose')
  assert.equal(at({}, Object.keys(ABOUT)[0]), ABOUT[Object.keys(ABOUT)[0]!]); for (const d of [undefined, {}, { findings: [] }, { problems: [{}] }]) assert.equal(at(d), undefined)
})
test('every refusal that the pages know by its words is still one', () => { const known = refusals(); assert.deepEqual(Object.keys(ABOUT).filter((m) => !known.has(m)), []) })
