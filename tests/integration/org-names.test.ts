/** The name of a new organization: words of every script, nothing that a reader does not see. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { rejects, world } from '../harness.ts'

test('a joiner that a word is spelled with stays in the name; anywhere else it is refused, like every other invisible character', async () => {
  const w = await world(), lin = await w.connect('lin')
  for (const name of ['شرکت نمونه\u200cها', 'क्\u200dष स्टूडियो', 'র\u200d্যাপিড স্টুডিও']) {
    const r = await lin.confirmed('create_org', { name }); assert.equal(r.name, name); assert.equal((await w.sql('SELECT name FROM orgs WHERE id=$1', [r.org_id]))[0].name, name)
    await w.sql(`UPDATE orgs SET created_by='user_mei' WHERE id=$1`, [r.org_id])
  }
  for (const name of ['Stu\u200ddio', '工\u200c作室', '\u200cنمونه', 'نمونه\u200c', 'نمونه\u200c\u200cها', 'Studio 👩\u200d💻', '\u200d', 'Stu\u200bdio', 'Studio\u202e']) await rejects(lin.call('create_org', { name }), 'INVALID')
})
