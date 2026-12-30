/**
 * How does it go when an organization has many more methods? The right ones stay as they are; made-up methods of other trades are put around them.
 * One in twenty is filed under the same task category as a right one, as other departments would do.
 *
 *   node scripts/value-trial/crowd.ts --set <folder> --size 1000 --to <empty folder>            a set for run.ts
 *   node scripts/value-trial/crowd.ts --set <folder> --size 1000 --look <out of run.ts>         asks the service again what the agents asked in that round. No model.
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { asFile, lines, organization, type Asset } from './run.ts'

type Obj = Record<string, any>
const TRADES = ['花店', '健身房', '宠物医院', '驾校', '自行车行', '民宿', '面包房', '口腔诊所', '洗衣店', '琴行', '农场', '钓具店', '影楼', '货运站', '图书馆', '游泳馆', '养老院', '茶园', '修表铺', '菜市场', '滑雪场', '养蜂场', '印章店', '搬家公司', '酒庄']
const SCENES = ['开业第一周', '换季', '节假日', '停电', '新人第一天', '老客户回访', '会员到期', '设备保养', '库存不足', '退换', '夜班', '下雨天', '团体预约', '月底对账', '供应商涨价', '临时闭店', '消防检查', '搬迁', '儿童到店', '外宾到店']
const WORK: [string, string][] = [['告示怎么写', 'shop_notice'], ['电话怎么接', 'phone_reply'], ['清单怎么核对', 'stock_check'], ['排班怎么定', 'shift_plan'], ['短信怎么写', 'customer_sms'], ['照片怎么拍', 'photo_shoot'], ['标签怎么贴', 'label_print'], ['费用怎么算', 'fee_estimate'], ['交接怎么做', 'shift_handover'], ['投诉怎么回', 'complaint_reply'], ['海报怎么改', 'poster_edit'], ['合同怎么看', 'contract_read'], ['培训怎么讲', 'staff_training'], ['问卷怎么发', 'survey_send'], ['表格怎么填', 'form_fill'], ['日报怎么写', 'daily_report'], ['活动怎么报名', 'event_signup'], ['快递怎么寄', 'parcel_send'], ['钥匙怎么管', 'key_custody'], ['广播怎么说', 'announcement']]
/** The first `size` of a fixed list, so that a larger crowd holds the smaller one. */
export function crowd(assets: Asset[], size: number): Asset[] {
  const kinds = [...new Set(assets.flatMap((a) => a.task_kinds))], all = TRADES.length * SCENES.length * WORK.length, more = size - assets.length; if (more < 0 || more > all) throw new Error(`From ${assets.length} to ${all + assets.length}`)
  return [...assets, ...Array.from({ length: more }, (_, i): Asset => {
    const n = (i * 7919) % all, trade = TRADES[n % 25]!, scene = SCENES[Math.floor(n / 25) % 20]!, [work, kind] = WORK[Math.floor(n / 500)]!, a = 2 + (n % 7), b = 10 + (n % 41)
    return { id: `crowd-${n}`, revision: 1, kind: 'skill', title: `${trade}：${scene}，${work}`, task_kinds: [i % 20 === 7 ? kinds[Math.floor(i / 20) % kinds.length]! : kind], languages: ['*'], markets: ['*'], state: 'approved', text: `适用：只用于${trade}，遇到${scene}的时候。\n要求：\n1. 提前 ${a} 天准备，由当班的人负责。\n2. 数量超过 ${b} 的，先问店长。\n3. 做完记在${trade}的本子上，写日期和名字。\n例外：${scene}不满半天的，不用做第 1 条。\n怎样算合格：第二个人照着做，结果一样。` }
  })]
}
const middle = (l: number[], q: number) => (l.length ? [...l].sort((a, b) => a - b)[Math.min(l.length - 1, Math.floor(l.length * q))]! : null)

if (import.meta.filename === process.argv[1]) {
  const { values: v } = parseArgs({ options: { set: { type: 'string' }, size: { type: 'string' }, to: { type: 'string' }, look: { type: 'string' } } }); if (!v.set || !v.size) { console.error('Give --set and --size'); process.exit(2) }
  const assets = crowd(lines(join(v.set, 'assets.jsonl')), Number(v.size))
  if (v.to) { if (existsSync(join(v.to, 'assets.jsonl'))) throw new Error(`${v.to} holds a set already`); mkdirSync(v.to, { recursive: true }); for (const f of ['tasks.jsonl', 'key.json', 'asks.json', 'ideal']) if (existsSync(join(v.set, f))) cpSync(join(v.set, f), join(v.to, f), { recursive: true }); writeFileSync(join(v.to, 'assets.jsonl'), assets.map((a) => JSON.stringify(a)).join('\n')) }
  if (v.look) {
    const { readFileSync } = await import('node:fs'), key: Obj = JSON.parse(readFileSync(join(v.set, 'key.json'), 'utf8')), rows: Obj[] = [], back = mkdtempSync(join(tmpdir(), 'service-')), names = new Map(assets.map((a) => [`${a.id}@${a.revision}`, asFile(a, assets)[0]!.split('/')[1]!])), texts = new Map(assets.map((a) => [`${a.id}@${a.revision}`, asFile(a, assets)[1]]))
    const org = await organization(back, assets)
    try {
      const token = await org.token('mara')
      for (const r of lines(join(resolve(v.look), 'results.jsonl')) as Obj[]) {
        const right: string[] = key[r['task']]?.assets ?? []; if (!right.length || r['group'] === 'A') continue
        const file = join(v.look, 'runs', (r['attempt'] ?? 1) > 1 ? `${r['run']}-${r['attempt']}` : r['run'], 'transcript.jsonl'); if (!existsSync(file)) continue
        for (const m of lines(file)) for (const c of Array.isArray(m['message']?.content) ? m['message'].content : []) {
          if (c['type'] !== 'tool_use') continue; const tool = String(c['name']).replace('mcp__a2a__', '')
          if (['suggest_assets', 'search_assets'].includes(tool)) {
            const began = performance.now(), res = await fetch(`${org.p.origin}/v1/ops/${tool}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ input: c['input'] }) }), text = await res.text(), ms = performance.now() - began, d: Obj = JSON.parse(text)['data'] ?? {}, titles = (d['titles']?.items ?? []).map((x: any) => String(typeof x === 'string' ? x : x.ref).split(' ')[0]), found = (d['cards'] ?? d['items'] ?? []).map((x: Obj) => x['ref'])
            rows.push({ run: r['run'], task: r['task'], tool, input: c['input'], status: res.status, ms, bytes: text.length, cards: found.length, titles: titles.length, first: right.includes(found[0]), card: right.some((x) => found.includes(x)), title: right.some((x) => titles.includes(x)) })
          } else if (['Glob', 'Grep'].includes(tool) && r['group'] === 'B') {
            // A list of names, or the files that hold a word. Counted, not run by the program itself: it cuts long answers off.
            const p = String(c['input'].pattern ?? ''); let hit: string[]; try { hit = tool === 'Glob' ? [...names.keys()] : [...texts].filter(([k, t]) => new RegExp(p, c['input']['-i'] ? 'iu' : 'u').test(`${names.get(k)}\n${t}`)).map(([k]) => k) } catch { continue }
            rows.push({ run: r['run'], task: r['task'], tool, input: c['input'], hits: hit.length, bytes: Buffer.byteLength(hit.map((k) => names.get(k)).join('\n')), title: right.some((x) => hit.includes(x)) })
          }
        }
      }
    } finally { await org.p.close(); rmSync(back, { recursive: true, force: true }) }
    const task = (tool: string[], f: (r: Obj) => boolean) => { const l = rows.filter((r) => tool.includes(r['tool'])), all = [...new Set(l.map((r) => r['task']))]; return { tasks: all.length, reached: all.filter((t) => l.some((r) => r['task'] === t && f(r))).length } }, of = (tool: string) => { const l = rows.filter((r) => r['tool'] === tool); return { calls: l.length, refused: l.filter((r) => r['status'] && r['status'] !== 200).length, bytes: middle(l.map((r) => r['bytes']), 0.5), ms: middle(l.map((r) => r['ms'] ?? 0), 0.5), ms_p95: middle(l.map((r) => r['ms'] ?? 0), 0.95), titles: middle(l.map((r) => r['titles'] ?? 0), 0.5), hits: middle(l.map((r) => r['hits'] ?? 0), 0.5) } }
    const S = ['suggest_assets'], both = ['suggest_assets', 'search_assets']; console.log(JSON.stringify({ size: Number(v.size), first_card: task(S, (r) => r['first']), any_card: task(S, (r) => r['card']), title: task(S, (r) => r['title']), search: task(['search_assets'], (r) => r['card']), any_way: task(both, (r) => r['card'] || r['title']), grep: task(['Grep'], (r) => r['title']), folder_names_bytes: Buffer.byteLength([...names.values()].join('\n')), folder_bytes: [...texts.values()].reduce((n, t) => n + Buffer.byteLength(t), 0), calls: Object.fromEntries([...new Set(rows.map((r) => r['tool'] as string))].map((t) => [t, of(t)])) }, null, 1))
    writeFileSync(join(process.env['E07_OUT'] ?? '.', `look-${v.size}.jsonl`), rows.map((r) => JSON.stringify(r)).join('\n'))
  }
}
