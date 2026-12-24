import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { sha256 } from '#core/util.ts'
import { s3Objects, signV4, type S3Config } from '#service/objects-s3.ts'

test('signature version 4 matches the example published in the Amazon S3 documentation', () => {
  const empty = sha256(''), url = new URL('https://examplebucket.s3.amazonaws.com/test.txt')
  const h = signV4({ endpoint: '', bucket: '', region: 'us-east-1', accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY' }, 'GET', url, { range: 'bytes=0-9', 'x-amz-content-sha256': empty }, empty, new Date('2013-05-24T00:00:00Z'))
  assert.match(h['authorization']!, /SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41$/)
})

test('bucket store: orgs never share a name, wrong signatures and server errors surface, missing is null', async () => {
  const files = new Map<string, Buffer>(), config: S3Config = { endpoint: '', bucket: 'packages', region: 'auto', accessKeyId: 'id', secretAccessKey: 'right' }
  let broken = false
  const genuine = (r: IncomingMessage, body: Buffer) => {
    const hash = String(r.headers['x-amz-content-sha256']), stamp = String(r.headers['x-amz-date'])
    const at = new Date(stamp.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/, '$1-$2-$3T$4:$5:$6Z'))
    return sha256(body) === hash && signV4(config, r.method!, new URL(r.url!, config.endpoint), { 'x-amz-content-sha256': hash }, hash, at)['authorization'] === r.headers['authorization']
  }
  const server = createServer(async (req, res) => {
    const parts: Buffer[] = []; for await (const p of req) parts.push(p as Buffer)
    const body = Buffer.concat(parts), path = req.url!
    if (broken) return void res.writeHead(503).end()
    if (!genuine(req, body)) return void res.writeHead(403).end()
    if (req.method === 'PUT') { files.set(path, body); return void res.writeHead(200).end() }
    if (req.method === 'DELETE') { files.delete(path); return void res.writeHead(204).end() }
    const f = files.get(path); res.writeHead(f ? 200 : 404).end(f)
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  try {
    config.endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const s = s3Objects({ ...config }), text = async (org: string, key: string) => { const b = await s.get(org, key); return b && Buffer.from(b).toString() }
    await s.put('studio', 'exports/x.zip', Buffer.from('studio bytes')); await s.put('guild', 'exports/x.zip', Buffer.from('guild bytes'))
    assert.deepEqual([await text('studio', 'exports/x.zip'), await text('guild', 'exports/x.zip'), await text('studio', '../guild/exports/x.zip')], ['studio bytes', 'guild bytes', null])
    assert.equal([...files.keys()].some((k) => /studio|guild|x\.zip/.test(k)), false)
    await s.delete('studio', 'exports/x.zip'); await s.delete('studio', 'exports/x.zip')
    assert.deepEqual([await text('studio', 'exports/x.zip'), await text('guild', 'exports/x.zip')], [null, 'guild bytes'])
    await assert.rejects(s3Objects({ ...config, secretAccessKey: 'wrong' }).put('guild', 'exports/x.zip', Buffer.from('forged')), { code: 'OBJECT_STORE_403' })
    assert.equal(await text('guild', 'exports/x.zip'), 'guild bytes')
    broken = true
    await assert.rejects(s.get('guild', 'exports/x.zip'), { code: 'OBJECT_STORE_503' })
  } finally { server.close() }
})
