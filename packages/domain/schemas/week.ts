import { arr, bool, count, describe, nullable, obj, oneOf, str, time, type OpDoc } from './types.ts'

const method = { ref: str, title: describe(str, 'As its author wrote it.'), kind: str }, few = (item: object) => obj({ total: count, first: describe(arr(item as never), 'At most 10, the newest first.') })
export const weekSchemas: Record<string, OpDoc> = {
  weekly_summary: {
    output: obj({ org: str, from: time, until: time, quiet: bool, added: few(obj({ ...method, what: describe(oneOf('new', 'improved'), 'improved: a newer version of a method that was there.'), proven: describe(bool, 'false: nobody has checked it and its use has not proven it yet.') })),
      helped: few(obj({ ...method, proven: bool })), stopped: few(obj(method)), waits: obj({ total: describe(nullable(count), 'null: not everything could be looked at.'), first: arr(obj({ kind: str, ref: str, title: str, why: str, url: str })) }) },
    { unanswered: obj({ total: count, first: arr(obj({ question_id: str, text: str })) }) }),
    example: { input: {}, data: { org: '示例工作室', from: '2026-12-13T08:00:00.000Z', until: '2026-12-20T08:00:00.000Z', quiet: false, added: { total: 1, first: [{ ref: 'skill@1', title: '字幕时间检查', kind: 'skill', what: 'new', proven: false }] },
      helped: { total: 1, first: [{ ref: 'skill@1', title: '字幕时间检查', kind: 'skill', proven: false }] }, stopped: { total: 0, first: [] }, waits: { total: 0, first: [] } } },
  },
}
