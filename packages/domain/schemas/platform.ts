/** Results of ops/platform.ts. Nowhere a word of a report or of the team. */
import { arr, bool, confirmable, day, describe, is, obj, oneOf, str, type OpDoc } from './types.ts'

const R = 'report_demo0001', page = describe(str, 'Where the person reads the texts and the answers, and can take a report back.'), PAGE = 'https://a2a.example/do/platform'

export const platformSchemas: Record<string, OpDoc> = {
  send_platform_feedback: {
    output: confirmable(obj({ report_id: str, status: is('received'), page })),
    example: { input: { kind: 'problem', text: '用英文问“会议室钥匙用完放哪里”，查不到中文写的“会议室使用后归还钥匙”。换成中文就能查到。还没有再试。', expected: '用英文也能找到这一条。' }, data: { report_id: R, status: 'received', page: PAGE } },
  },
  my_platform_feedback: {
    output: obj({ reports: arr(obj({ report_id: str, day, kind: oneOf('problem', 'idea', 'security'), state: oneOf('received', 'more_needed', 'example_sent', 'planned', 'declined', 'released', 'works', 'still_wrong', 'withdrawn'),
      has_note: describe(bool, 'The team wrote something to the person. It stands on page.'), can_retest: describe(bool, 'A change is live, and retest_platform_feedback takes whether it works now.') })), page }, { more: describe(is(true), 'There are older ones. All of them stand on page.') }),
    example: { input: {}, data: { reports: [{ report_id: R, day: '2026-12-24', kind: 'problem', state: 'released', has_note: false, can_retest: true }], page: PAGE } },
  },
  retest_platform_feedback: {
    output: obj({ report_id: str, state: oneOf('works', 'still_wrong') }),
    example: { input: { report_id: R, result: 'works' }, data: { report_id: R, state: 'works' } },
  },
  withdraw_platform_feedback: {
    output: obj({ report_id: str, status: is('withdrawn') }),
    example: { input: { report_id: R }, data: { report_id: R, status: 'withdrawn' } },
  },
}
