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

let toastTimer
function notify(text) {
  $('toast').textContent = text
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { $('toast').textContent = '' }, 2300)
}

async function copy(source) {
  const text = source.textContent
  // A toast would sit underneath an open modal dialog.
  source.closest('dialog')?.close()
  try {
    await navigator.clipboard.writeText(text)
    notify($('toast').dataset.copied)
  } catch {
    $('copy-text').textContent = text
    $('copy-dialog').showModal()
    getSelection().selectAllChildren($('copy-text'))
  }
}

document.addEventListener('click', e => {
  const button = e.target.closest('button')
  if (button?.dataset.copy) copy($(button.dataset.copy))
  if (button?.dataset.dialog) $(button.dataset.dialog).showModal()
  if (e.target.localName === 'dialog') {
    const box = e.target.getBoundingClientRect()
    if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom) e.target.close()
  }
})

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
let shape = 0, frame
function refold(to) {
  cancelAnimationFrame(frame)
  const from = shape, start = performance.now(), time = calm.matches ? 0 : 420
  const step = now => {
    const f = time ? Math.min(1, Math.max(0, (now - start) / time)) : 1
    shape = from + (to - from) * f * f * (3 - 2 * f)
    drawPaper(shape, to % 8)
    if (f < 1) frame = requestAnimationFrame(step)
  }
  step(start)
}

const items = [...document.querySelectorAll('#agents li')].map(li => [li, li.querySelector('summary b').textContent + ' ' + li.querySelector('a span').textContent])
const plain = text => text.toLowerCase().replace(/[\s._-]/g, '')
$('find').oninput = e => {
  const wanted = plain(e.target.value)
  for (const [li, name] of items) li.hidden = !plain(name).includes(wanted)
  for (const group of document.querySelectorAll('#agents .group')) {
    group.hidden = !group.querySelector('li:not([hidden])')
    if (wanted) group.open = true
  }
  $('none').hidden = !!document.querySelector('#agents li:not([hidden])')
}

tabs($('choices'))
drawPaper(0, 0)
tabs($('list'), refold)

const stages = [...$('stages').children]
let stage
const goTo = tabs($('stages'), i => {
  stage = i
  const { next, again } = $('next').dataset
  $('next').textContent = i === stages.length - 1 ? again : next.replace('{step}', () => stages[i + 1].firstChild.textContent)
})
goTo(0)
$('next').onclick = () => goTo((stage + 1) % stages.length)

const lang = $('lang')
const setMenu = open => {
  $('nav').classList.toggle('open', open)
  $('menu').setAttribute('aria-expanded', String(open))
}
lang.addEventListener('toggle', () => { if (lang.open) setMenu(false) })
$('menu').onclick = () => setMenu(!$('nav').classList.contains('open'))
$('nav').onclick = () => setMenu(false)
document.addEventListener('click', e => { if (!lang.contains(e.target)) lang.open = false })
lang.addEventListener('keydown', e => {
  if (e.key !== 'Escape' || !lang.open) return
  lang.open = false
  lang.firstElementChild.focus()
})
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape' || !$('nav').classList.contains('open')) return
  setMenu(false)
  $('menu').focus()
})
