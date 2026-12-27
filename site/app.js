const $ = id => document.getElementById(id)
const calm = matchMedia('(prefers-reduced-motion: reduce)')

// The retired game left data under these prefixes in returning visitors' browsers.
for (const name of ['localStorage', 'sessionStorage']) {
  try {
    const store = window[name]
    for (const key of Object.keys(store)) if (/^(globefly_|a2a_)/.test(key)) store.removeItem(key)
  } catch {}
}

/* Tabs: one tab stop per list, arrows move and select. */
function tabs(list, onSelect) {
  const all = [...list.children]
  const select = (index, focus) => {
    all.forEach((tab, i) => {
      const on = i === index
      tab.setAttribute('aria-selected', String(on))
      tab.tabIndex = on ? 0 : -1
      $(tab.getAttribute('aria-controls')).hidden = !on
    })
    if (focus) all[index].focus()
    onSelect?.(index)
  }
  all.forEach((tab, i) => { tab.onclick = () => select(i) })
  list.onkeydown = e => {
    const at = all.indexOf(document.activeElement), last = all.length - 1
    const to = { ArrowRight: at + 1, ArrowDown: at + 1, ArrowLeft: at - 1, ArrowUp: at - 1, Home: 0, End: last }[e.key]
    if (at < 0 || to === undefined || e.ctrlKey || e.metaKey || e.altKey) return
    e.preventDefault()
    select(to < 0 ? last : to > last ? 0 : to, true)
  }
  return select
}

/* The strip of folded paper on the asset card. The shape is continuous in `at`, so it can refold between kinds. */
const facet = (points, fill) => `<polygon points="${points.map(p => p.map(n => n.toFixed(1)).join()).join(' ')}" fill="${fill}"/>`
const gradients = [['#f9f9f4', '#a4a69f'], ['#f7f7ef', '#c1c3bd'], ['#7d807a', '#e5e7e1'], ['#5b5e59', '#b4b6b3']]
  .map(([from, to], i) => `<linearGradient id="fold${i}" x2=".8" y2="1"><stop stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient>`).join('')
function drawPaper(at, lime) {
  const top = Array.from({ length: 9 }, (_, j) => [30 + 44 * j, 91 + 39 * Math.sin(j * 1.35 + at * .57)])
  const low = top.map(([x, y], j) => [x + (j % 2 ? -22 : 36), y + (j % 2 ? 45 : 75)])
  let facets = ''
  for (let j = 0; j < 8; j++) {
    facets += facet([top[j], low[j], top[j + 1]], j % 2 ? 'url(#fold2)' : 'url(#fold0)')
    facets += facet([low[j], low[j + 1], top[j + 1]], j === lime ? '#cafa70' : j % 2 ? 'url(#fold1)' : 'url(#fold3)')
  }
  $('paper').innerHTML = `<svg viewBox="0 0 435 235"><defs>${gradients}</defs>${facets}</svg>`
}
/* One facet of each figure is green: for every kind one that no other facet hides. */
const GREEN = [3, 1, 5, 3, 1, 5, 3, 7, 5, 1]
let shape = 0, frame
function refold(to) {
  cancelAnimationFrame(frame)
  const from = shape, start = performance.now(), time = calm.matches ? 0 : 420
  const step = now => {
    const f = time ? Math.min(1, Math.max(0, (now - start) / time)) : 1
    shape = from + (to - from) * f * f * (3 - 2 * f)
    drawPaper(shape, GREEN[to])
    if (f < 1) frame = requestAnimationFrame(step)
  }
  step(start)
}

// A phone cannot run a command, so it starts with the agent that needs none.
const choose = tabs($('choices'))
if (matchMedia('(pointer: coarse), (max-width: 480px)').matches) choose([...$('choices').children].findIndex(tab => tab.id === 'tab-client-claude'))
drawPaper(0, GREEN[0])
tabs($('list'), refold)

const stages = [...$('stages').children]
let stage
const goTo = tabs($('stages'), i => {
  stage = i
  const { next, again } = $('next').dataset
  $('next').textContent = i === stages.length - 1 ? again : next.replace('{step}', () => stages[i + 1].textContent)
})
goTo(0)
$('next').onclick = () => goTo((stage + 1) % stages.length)

const setMenu = open => {
  $('nav').classList.toggle('open', open)
  $('menu').setAttribute('aria-expanded', String(open))
}
$('lang').addEventListener('toggle', e => { if (e.target.open) setMenu(false) })
$('menu').onclick = () => setMenu(!$('nav').classList.contains('open'))
$('nav').onclick = () => setMenu(false)
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape' || !$('nav').classList.contains('open')) return
  setMenu(false)
  $('menu').focus()
})
