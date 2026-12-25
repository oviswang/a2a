/** Private bucket on any S3-compatible service (Cloudflare R2, Amazon S3). Signature Version 4 over plain fetch. */
import { createHash, createHmac } from 'node:crypto'
import type { ObjectStore } from '#core/types.ts'
import { sha256 } from '#core/util.ts'

export interface S3Config { endpoint: string; bucket: string; region: string; accessKeyId: string; secretAccessKey: string }
const hmac = (key: string | Uint8Array, s: string): Buffer => createHmac('sha256', key).update(s).digest()

/** Headers for one request. Every header passed in is signed. Paths here hold only [A-Za-z0-9._~/-], so they need no escaping. */
export function signV4(c: S3Config, method: string, url: URL, headers: Record<string, string>, payloadHash: string, at: Date, service = 's3'): Record<string, string> {
  const stamp = at.toISOString().replace(/[-:]|\.\d{3}/g, ''), day = stamp.slice(0, 8), scope = `${day}/${c.region}/${service}/aws4_request`
  const all: Record<string, string> = { ...headers, host: url.host, 'x-amz-date': stamp }
  const names = Object.keys(all).sort(), signed = names.join(';')
  const request = [method, url.pathname, '', ...names.map((n) => `${n}:${all[n]!.trim()}`), '', signed, payloadHash].join('\n')
  const key = hmac(hmac(hmac(hmac(`AWS4${c.secretAccessKey}`, day), c.region), service), 'aws4_request')
  const signature = createHmac('sha256', key).update(['AWS4-HMAC-SHA256', stamp, scope, sha256(request)].join('\n')).digest('hex')
  const { host: _host, ...send } = all                       // fetch sets Host itself
  return { ...send, authorization: `AWS4-HMAC-SHA256 Credential=${c.accessKeyId}/${scope}, SignedHeaders=${signed}, Signature=${signature}` }
}

export function s3Objects(c: S3Config): ObjectStore {
  const call = async (method: string, org: string, key: string, body?: Uint8Array): Promise<Response> => {
    // Hashed names: keys cannot escape their org's prefix, and the bucket listing names nobody.
    const url = new URL(`/${c.bucket}/${sha256(org)}/${sha256(key)}`, c.endpoint)
    const hash = createHash('sha256').update(body ?? '').digest('hex')
    const res = await fetch(url, { method, headers: signV4(c, method, url, { 'x-amz-content-sha256': hash }, hash, new Date()), ...(body ? { body: body as Uint8Array<ArrayBuffer> } : {}), redirect: 'error', signal: AbortSignal.timeout(60_000) })
    if (res.ok || (res.status === 404 && method !== 'PUT')) return res
    await res.body?.cancel()
    throw Object.assign(new Error('object store refused the request'), { code: `OBJECT_STORE_${res.status}` })
  }
  return {
    async put(org, key, body) { await (await call('PUT', org, key, body)).body?.cancel() },
    async get(org, key) { const r = await call('GET', org, key); if (r.status === 404) { await r.body?.cancel(); return null } return new Uint8Array(await r.arrayBuffer()) },
    async delete(org, key) { await (await call('DELETE', org, key)).body?.cancel() },
  }
}
