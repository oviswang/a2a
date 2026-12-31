import { arr, bool, count, describe, nullable, obj, oneOf, str, type OpDoc } from './types.ts'

const item = obj({ kind: str, ref: describe(str, 'Of a proposal, version, question or report, as other operations take it.'), group: describe(oneOf('decide', 'act', 'waiting'), 'decide: a decision that is on record as theirs. act: something to do or to help with. waiting: theirs, with somebody else now, or put aside by themselves until they can tell.'),
  duty: describe(oneOf('yours', 'can_help', 'unclear'), 'can_help: several people may do it. Say that they could help, not that they have to. unclear: it is not settled who decides, say so.'), title: describe(str, 'As its author wrote it.'), why: str, url: describe(str, 'Where the person can do it.') }, { wrong: describe(str, 'Of a stopped method: what was wrong, as a colleague wrote it.'), instead: describe(obj({ ref: str, title: str }), 'What to use now.'), own_uses: describe(obj({ total: count, located: describe(count, 'With a delivery'), to_look: count }), 'Of a stopped method: their recorded uses. my_affected_uses names each.'), still_open: describe(bool, 'Told before, and still theirs to decide. Say so in a few words.') })
/** Something the person's own agent may do for them again and again. Given once. */
export const offer = describe(obj({ ask: describe(str, 'What to ask the person.'), task: describe(str, 'What the recurring task is to do.'), how: str }), 'Given once only: do as how says.')
export const inboxSchemas: Record<string, OpDoc> = {
  list_waiting: {
    output: obj({ org: str, view: oneOf('all', 'decisions'), complete: describe(bool, 'false: not everything could be looked at. Then never say that there is nothing else.'), total: describe(nullable(count), 'null while not complete.'),
      counts: nullable(obj({ decide: count, act: count, waiting: count })), items: arr(item), has_more: bool, note: str },
    { confirmations: describe(obj({ count, url: str }), 'How many previews wait for their yes on the page. Not part of total.'), quiet: describe(bool, 'Only with scheduled. true: nothing is new, so end without any message. With just_told, do first as its how says.'), rest: describe(str, 'Only with scheduled, while has_more: how to get the rest.'), just_told: describe(obj({ count, cursor: str, how: str }, { earlier: describe(arr(obj({ count, cursor: str })), 'The answers before that one, not fetched again since. Each has its own cursor.') }), 'Only with scheduled: what this agent was told less than ten minutes ago, should that answer have been lost.'), offer }),
    example: { input: { view: 'decisions' }, data: { org: '示例工作室', view: 'decisions', complete: true, total: 1, counts: { decide: 1, act: 0, waiting: 0 },
      items: [{ kind: 'proposal', ref: 'sub_demo', group: 'decide', duty: 'yours', title: '字幕时间检查', why: '提交的人请你检查', url: 'https://a2a.example/do/proposal/sub_demo' }], has_more: false, note: '限定内容请在网页查看。' } },
  },
}
