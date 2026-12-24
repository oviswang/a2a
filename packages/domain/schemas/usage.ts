import { arr, count, day, nullable, obj, type OpDoc } from './types.ts'

export const usageSchemas: Record<string, OpDoc> = {
  get_org_usage: {
    output: obj({ requests: arr(obj({ day, count })), stored_bytes: nullable(count), measured_on: nullable(day), storage_limit_bytes: nullable(count) }),
    example: { input: {}, data: { requests: [{ day: '2026-12-24', count: 120 }], stored_bytes: 52_428_800, measured_on: '2026-12-24', storage_limit_bytes: null } },
  },
}
