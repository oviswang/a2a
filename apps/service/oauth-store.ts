/** oidc-provider persistence in oauth_store. */
import { errors, type Adapter, type AdapterPayload } from 'oidc-provider'
import type { Db } from '#core/db.ts'
import { sha256 } from '#core/util.ts'

// Grant and client ids are references, not credentials. Every other id is a bearer value: keep only its hash.
const PUBLIC_IDS = new Set(['Grant', 'Client'])

export const oauthAdapter = (db: Db) => (model: string): Adapter => {
  const key = (id: string) => (PUBLIC_IDS.has(model) ? id : sha256(id))
  return {
    async upsert(id, payload, expiresIn) {
      const { jti: _jti, ...stored } = payload
      // 512 random bits, so a plain hash is enough. The client sees the secret once, in the answer to its registration.
      if (model === 'Client' && stored.client_secret) stored.client_secret = sha256(stored.client_secret)
      await db.tx({}, (tx) => tx.run(
        `INSERT INTO oauth_store(model,id,payload,grant_id,uid,expires_at) VALUES ($1,$2,$3,$4,$5,now()+make_interval(secs => $6))
         ON CONFLICT (model,id) DO UPDATE SET payload=excluded.payload, grant_id=excluded.grant_id, uid=excluded.uid, expires_at=excluded.expires_at`,
        [model, key(id), JSON.stringify(stored), payload.grantId ?? null, payload.uid ?? null, expiresIn || null]))
    },
    async find(id) {
      if (id.includes('\0')) return undefined           // the database cannot hold one, so nothing by that name exists
      const r = await db.tx({}, (tx) => tx.one(`SELECT payload, extract(epoch FROM consumed_at)::int AS consumed FROM oauth_store WHERE model=$1 AND id=$2 AND (expires_at IS NULL OR expires_at > now())`, [model, key(id)]))
      return r && { ...r['payload'], ...(model === 'Client' ? {} : { jti: id }), ...(r['consumed'] ? { consumed: r['consumed'] } : {}) } as AdapterPayload
    },
    // Tokens here never depend on the provider's own login session, and there is no device flow.
    async findByUid() { return undefined },
    async findByUserCode() { return undefined },
    async consume(id) {
      const won = await db.tx({}, (tx) => tx.run('UPDATE oauth_store SET consumed_at=now() WHERE model=$1 AND id=$2 AND consumed_at IS NULL', [model, key(id)]))
      if (!won) throw new errors.InvalidGrant('already used')      // two exchanges raced; only one may win
    },
    async destroy(id) {
      await db.tx({}, async (tx) => {
        await tx.run('DELETE FROM oauth_store WHERE model=$1 AND id=$2', [model, key(id)])
        if (model !== 'Grant') return
        // The grant is gone (revoked by its client, or a code or refresh token was replayed), so its connection ends too.
        const c = await tx.one('SELECT id, user_id FROM find_connection_by_grant($1)', [id])
        if (!c?.['id']) return
        await tx.setScope({ user: c['user_id'] })
        await tx.run(`UPDATE connections SET status='revoked', epoch=epoch+1, revoked_at=now() WHERE id=$1 AND status='active'`, [c['id']])
      })
    },
    async revokeByGrantId(grantId) { await db.tx({}, (tx) => tx.run('DELETE FROM oauth_store WHERE model=$1 AND grant_id=$2', [model, grantId])) },
  }
}
