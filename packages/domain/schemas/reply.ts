import { anyObject, confirmation, count, describe, either, is, obj, oneOf, str, type OpDoc } from './types.ts'

export const replySchemas: Record<string, OpDoc> = {
  send_reply: {
    output: either(confirmation, either(describe(obj({ status: is('yes_in_chat'), digest: str, preview: describe(anyObject, 'Exactly what will be sent. Show it as it is.'), next: str }), 'Nothing was sent yet.'), obj({ status: is('sent'), to: oneOf('question', 'proposal'), id: str, version: count, next: str }))),
    example: { input: { to: 'question', id: 'question_demo0001', version: 1, outcome: 'no_conclusion', text: '还没有现成的方法。先按 A 款的写法，周五再定。' }, data: { status: 'sent', to: 'question', id: 'question_demo0001', version: 2, next: '已经发出，对方会看到是由智能体代为记录的。' } },
  },
  undo_return: {
    output: obj({ submission_id: str, status: is('submitted'), version: count }),
    example: { input: { submission_id: 'submission_demo0001' }, data: { submission_id: 'submission_demo0001', status: 'submitted', version: 3 } },
  },
}
