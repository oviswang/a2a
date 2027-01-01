/** What is said when a version stops. It needs no other part of the service, so any part can start from it. */
/** Of these nobody but a maintainer learns more than that it was stopped, and no correction takes their place at once. */
export const UNTOLD = ['leaked_content', 'rights_problem']
/** What is said of one that lost against another, where whoever decided wrote nothing. Said when it is read, so that everybody gets it in their own language. */
const KEPT_OTHER = '两份说法不一样，维护人留下了另一份。'
/** What is said of a shared table or long text whose owner erased what stood in it. Kept with the stop in these words of ours, so everybody reads it in their own language. */
export const ERASED = '这一份的内容，所有者已经彻底删除，找不回来。'
/** SQL: what was said of the stop `z`, in words. */
export const SAID_WHY = `CASE WHEN z.reason='conflict' THEN coalesce(z.why,'${KEPT_OTHER}') ELSE z.why END`
export const WHY = { type: 'string', minLength: 2, maxLength: 200, description: 'What is wrong or has changed, in one sentence to colleagues, seen by the person first. No names.' }

/** Whether finished work made with it may need another look. Said by whoever stops it. */
export type Past = 'look_again' | 'not_affected'
export const PAST = { enum: ['look_again', 'not_affected'], description: 'Finished work: not_affected if it was right until now, as an old price. If unclear, ask once.' }
/** SQL: the same for a stop `z`. Where nothing was said, wrong content or a critical failure does concern it, and so does what its author took back with a word about what was wrong. Null: nobody said so. */
export const PAST_WORK = `coalesce(z.past_work, CASE WHEN z.reason IN ('wrong_content','critical_failure') OR z.reason='taken_back' AND z.why IS NOT NULL THEN 'look_again' END)`
/** As the person reads it before their yes. */
export const PAST_WORDS: Record<Past, string> = { look_again: '登记过使用它的同事，可以回头看看以前的工作要不要重做。只有他们自己看得到是哪些工作。', not_affected: '以前的工作不用回头看。' }
/** What is told of a stop for this reason. After a leak or for its rights nothing is. */
export const pastOf = (reason: string, said?: Past): Past | null => (UNTOLD.includes(reason) ? null : said ?? (['wrong_content', 'critical_failure'].includes(reason) ? 'look_again' : null))
