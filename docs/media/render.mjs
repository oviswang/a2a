/* Draws the pictures of the two READMEs. Needed only after changing a text or the mark.
 *   node docs/media/render.mjs
 * Uses Playwright, which is not a dependency of this repository, and the fonts Inter and Noto Sans CJK SC. */
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'

const { chromium } = createRequire(import.meta.url)('playwright')
const mark = `data:image/webp;base64,${(await readFile(new URL('../../site/media/folded.webp', import.meta.url))).toString('base64')}`
const TEXTS = {
  en: {
    field: 'Organizational Intelligence Infrastructure', headline: 'Bring your AI agent to work.', promise: 'When one person learns, the whole organization can grow.',
    steps: [
      ['Share', 'You choose what is worth keeping, read exactly what will be sent, and confirm it.'],
      ['Verify', 'A colleague who did not write it tries it on new work, and says why it passes or fails.'],
      ['Reuse', 'The next person asks their own agent. It finds the version that fits, with its limits.'],
      ['Improve', 'Results and mistakes come back as evidence. A better version replaces the old one.'],
    ],
  },
  zh: {
    field: '组织智能基础设施', headline: '带上你的智能体来上班。', promise: '一个人进步，整个组织都有机会进步。',
    steps: [
      ['分享', '选出值得留下的内容，看过将要发出的全文，由本人确认。'],
      ['复验', '没有参与的同事用新的任务验证，写明通过或不通过的理由。'],
      ['复用', '下一个人问自己的智能体，就能找到合适的版本和适用条件。'],
      ['改进', '结果和失误作为证据回到组织，更好的版本接替旧版本。'],
    ],
  },
}
const base = `* { box-sizing: border-box; margin: 0 }
body { background: #101110; color: #fff; font-family: Inter, 'Noto Sans CJK SC', sans-serif; -webkit-font-smoothing: antialiased; overflow: hidden; position: relative }
:lang(zh) { font-family: Inter, 'Noto Sans CJK SC', sans-serif }`
const banner = (t, lang) => `<!doctype html><html lang="${lang}"><style>${base}
body > :not(i) { position: relative }
body { width: 1280px; height: 600px; display: flex; flex-direction: column; align-items: center; text-align: center; background: radial-gradient(60% 75% at 50% 35%, #262a23, #101110) }
i { position: absolute; top: 0; width: 330px; height: 600px; opacity: .5 }
i:first-of-type { left: 0; background: linear-gradient(125deg, #34382f, #1a1c19 62%); clip-path: polygon(0 0, 22% 0, 78% 74%, 0 100%) }
i:last-of-type { right: 0; background: linear-gradient(235deg, #34382f, #1a1c19 62%); clip-path: polygon(100% 100%, 78% 100%, 20% 24%, 100% 0) }
.mark { width: 800px; height: 330px; background: url(${mark}) center 45% / 830px auto no-repeat; margin-top: 18px; mask: linear-gradient(#000 86%, transparent) }
.field { font-size: 27px; letter-spacing: .035em; color: #adb0aa; margin-top: 2px }
h1 { font-size: 66px; line-height: 1.2; font-weight: 740; letter-spacing: -.035em; margin-top: 12px } h1 b { color: #cafa70; font-weight: inherit }
p { font-size: 28px; color: #cafa70; margin-top: 18px }
</style><i></i><i></i><div class="mark"></div><div class="field">${t.field}</div><h1>${t.headline.slice(0, -1)}<b>${t.headline.slice(-1)}</b></h1><p>${t.promise}</p>`
const loop = (t, lang) => `<!doctype html><html lang="${lang}"><style>${base}
body { width: 1280px; height: 640px; display: grid; grid-template: repeat(2, minmax(0, 1fr)) / 1fr 1fr; gap: 3px; background: #101110 }
section { padding: 34px 50px; position: relative }
section:nth-child(1) { background: #242622 } section:nth-child(2) { background: #30332d } section:nth-child(3) { background: #cafa70; color: #101110 } section:nth-child(4) { background: #3d4139 }
small { font: 500 24px 'SFMono-Regular', Consolas, 'Liberation Mono', monospace; opacity: .65 }
h2 { font-size: 56px; letter-spacing: -.03em; line-height: 1.2; margin: 12px 0 14px }
p { font-size: 30px; line-height: 1.45; color: #d6d8d2; text-wrap: pretty } section:nth-child(3) p { color: #23261c }
svg { position: absolute; left: 50%; top: 50%; translate: -50% -50%; width: 104px; z-index: 1 }
</style>${[0, 1, 3, 2].map(i => `<section><small>${i + 1}</small><h2>${t.steps[i][0]}</h2><p>${t.steps[i][1]}</p></section>`).join('')}
<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="50" fill="#101110"/><g fill="none" stroke="#cafa70" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"><path d="M27 43a24 24 0 0 1 44-6M73 57a24 24 0 0 1-44 6"/><path d="M72 22v16H56M28 78V62h16"/></g></svg>`

const browser = await chromium.launch()
for (const [lang, t] of Object.entries(TEXTS)) for (const [name, draw, height] of [['banner', banner, 600], ['loop', loop, 640]]) {
  const page = await browser.newPage({ viewport: { width: 1280, height }, deviceScaleFactor: 1.5 })
  await page.setContent(draw(t, lang)); await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: new URL(`${name}-${lang}.jpg`, import.meta.url).pathname, type: 'jpeg', quality: 90 })
  await page.close()
}
await browser.close()
