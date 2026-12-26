/** People who go through a whole story: a browser of their own for what only they decide, and the client they already have for the rest. Contains no tests. */
import assert from 'node:assert/strict'
import type { Page, TestService } from '#service/testing.ts'
import { ways, type Extra, type Got } from '../ways.ts'

type Obj = Record<string, any>
export type Client = (op: string, input?: Obj, extra?: Extra) => Promise<Got>
export const main = (p: Page): string => /<main>([\s\S]*)<\/main>/.exec(p.text)?.[1] ?? assert.fail(`${p.status} without a page`)
export const ok = (got: Got): Obj => { assert.equal(got.error, null, JSON.stringify(got.body)); return got.body['data'] }
export const no = (got: Got, code: string): Obj => { assert.equal(got.error, code, JSON.stringify(got.body)); return got.body }
const MET = Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`point:${n}`, 'pass']))

/** Everybody works in `org` unless said otherwise, over native MCP as an ordinary client has it. */
export function walk(s: TestService, org: string) {
  const over = ways(s)
  const page = async (user: string, path: string): Promise<Page> => { const b = s.browser(user); await b.signedIn(await b.open('/login'), user); return b.open(path) }
  /** One button, with what the person writes or ticks. */
  async function press(user: string, on: Page, name: string, value: string, fields: Obj = {}): Promise<Page> {
    const form = [...main(on).matchAll(/<form([^>]*)>([\s\S]*?)<\/form>/g)].find((f) => f[2]!.includes(`name="${name}" value="${value}"`)) ?? assert.fail(main(on))
    const kept = [...form[2]!.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)].map((m): [string, string] => [m[1]!, m[2]!])
    const done = await s.browser(user).open(new URL(/action="([^"]+)"/.exec(form[1]!)?.[1] ?? on.url, on.url).href, { method: 'POST', body: new URLSearchParams([...kept.filter(([k]) => !(k in fields)), ...Object.entries(fields), [name, value]]) })
    assert.equal(done.status, 200, main(done)); return done
  }
  const client = async (user: string, clientName: string, autoLookup = false, singleOrg = org): Promise<Client> => { const { accessToken } = await s.authorize({ user, clientName, singleOrg, autoLookup }); return (op, input = {}, extra = {}) => over.plain(accessToken, op, input, extra) }
  /** Prepared, read and approved on the page by the person, then done. Without the approval nothing happens. */
  async function agreed(by: Client, user: string, op: string, input: Obj, then = op): Promise<Obj> {
    const p = ok(await by(op, input)); assert.equal(p['status'], 'confirmation_required'); assert.deepEqual(p['preview'].not_ready ?? [], [])
    const done = () => (then === op ? by(op, {}, { intent: p['intent_id'] }) : by(then, { intent_id: p['intent_id'] })); no(await done(), 'CONFIRMATION_REQUIRED'); await s.approvePage(user, p['confirm_url']); return ok(await done())
  }
  const send_in = async (by: Client, user: string, op: string, input: Obj): Promise<string> => (await agreed(by, user, op, input, 'commit_share'))['submission_id']
  /** Accepted, checked on another sample and approved, by somebody who wrote none of it. Returns the version. */
  async function takes(user: string, submission: string, sample: string): Promise<string> {
    const accepted = await press(user, await page(user, `/do/proposal/${submission}`), 'decision', 'accept', { reason: '步骤和例外都写清楚了' }), ref = /\/do\/version\/([^/]+)\//.exec(accepted.url)?.[1] ?? assert.fail(accepted.url)
    assert.match(main(await press(user, accepted, 'step', 'both', { ...MET, verdict: 'pass', blind: 'yes', holdout: 'yes', sample, reasons: '重叠都找到了，左右并排的双语没有误报。' })), /已登记检查并批准/); return ref
  }
  return { page, press, client, agreed, send_in, takes, MET }
}
