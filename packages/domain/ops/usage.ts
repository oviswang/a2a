import { defineOp, type Op } from '#core/types.ts'

export const usageOps: Op[] = [defineOp({
  name: 'get_org_usage', title: '查看组织用量', scope: 'org', allow: ['owner'], write: false,
  input: { type: 'object', additionalProperties: false, properties: {} },
  description: 'Owners only. Use when an owner asks how much the current organization uses. Returns requests per day (UTC) for the last 30 days, the bytes it stores and the storage limit, or null if none is set. Requests are written about once a minute and storage is measured about once an hour, so both lag a little. Business connector events are not in the request count. It names no person and says nothing about how well anyone works.',
  handler: async (ctx) => {
    const rows = await ctx.tx.rows(`SELECT bucket, to_char(window_start AT TIME ZONE 'UTC','YYYY-MM-DD') AS day, used FROM org_usage WHERE org_id=$1 AND window_start>$2::timestamptz-interval '30 days' ORDER BY window_start DESC`, [ctx.org.id, ctx.now])
    const stored = rows.find((r) => r['bucket'] === 'stored_bytes')
    return {
      requests: rows.filter((r) => r['bucket'] === 'requests').map((r) => ({ day: r['day'], count: r['used'] })),
      stored_bytes: stored?.['used'] ?? null, measured_on: stored?.['day'] ?? null, storage_limit_bytes: ctx.env.storageLimit || null,
    }
  },
})]
