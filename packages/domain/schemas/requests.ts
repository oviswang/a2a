/** Results of ops/requests.ts. */
import { anyObject, arr, confirmable, confirmation, describe, either, int, is, obj, oneOf, str, time, versionRef, type OpDoc } from './types.ts'

const R = 'request_demo0001', TEXT = '样片的旁白，你周五能录好吗？', answer = oneOf('agreed', 'declined', 'answered', 'other_person')
const before = describe(obj({ how: str }, { method: describe(obj({ ref: versionRef, title: str, why: arr(str), limits: arr(str) }), 'May settle it already.'), tell_first: describe(arr(str), 'What to tell before a method can be named: call again with it, as how says.'), asked_before: describe(arr(obj({ request_id: str, status: oneOf('waiting', 'overdue', 'gone', 'agreed', 'declined', 'answered', 'other_person'), asked_at: describe(time, 'An answer was for that time only.') })), 'What this person asked the same colleague in the last 30 days, or in the same words before.') }), 'Only if there is something. Do as how says.')

export const requestSchemas: Record<string, OpDoc> = {
  ask_colleague: {
    output: either({ ...confirmation, properties: { ...confirmation['properties'] as object, before_sending: before } },
      describe(obj({ status: is('yes_in_chat'), digest: str, preview: describe(anyObject, 'Exactly what will be sent, and who sees it. Show it as it is.'), next: str }, { before_sending: before }), 'Nothing was sent yet.'),
      describe(obj({ status: is('not_sent'), reason: is('switched_off'), draft: obj({ to: str, text: str }, { answer_by: str }), next: str }, { before_sending: before }), 'Nothing was sent or kept. The person passes the draft on themselves.'),
      obj({ status: is('sent'), request_id: str, next: str })),
    example: { input: { to: 'Lin', text: TEXT, answer_by: '2026-12-26' }, data: { status: 'sent', request_id: R, next: `已经发给对方。有了结果会出现在 list_waiting 里。随时可以查看或撤回：https://a2a.example/do/request/${R}` } },
  },
  answer_request: {
    output: confirmable(obj({ request_id: str, status: answer, version: describe(int, 'For changing the answer later') })),
    example: { input: { request_id: R, version: 1, outcome: 'agreed' }, data: { request_id: R, status: 'agreed', version: 2 } },
  },
}
