/* What every page of the site shares: copying, dialogs, the language menu and the directory of agents. */
const $ = id => document.getElementById(id)

let toastTimer
function notify(text) {
  $('toast').textContent = text
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { $('toast').textContent = '' }, 2300)
}

/* Safari before 15.4 has no dialogs of its own: there styles.css lays the element over the page, and we do what a browser does. */
let opener
function openBox(box) {
  if (box.showModal) return box.showModal()
  opener = document.activeElement
  box.classList.add('own')
  box.setAttribute('role', 'dialog')
  box.setAttribute('aria-modal', 'true')
  box.setAttribute('open', '')
  box.querySelector('button').focus()
}
function closeBox(box) {
  if (box.close) return box.close()
  box.removeAttribute('open')
  opener?.focus()
}
document.addEventListener('submit', e => {
  const box = e.target.closest('dialog')
  if (!box || box.close) return
  e.preventDefault()
  closeBox(box)
})
document.addEventListener('keydown', e => {
  const box = e.key === 'Escape' && document.querySelector('dialog.own[open]')
  if (box) closeBox(box)
})

async function copy(source) {
  const text = source.textContent
  // A toast would sit underneath an open modal dialog.
  const box = source.closest('dialog')
  if (box) closeBox(box)
  try {
    await navigator.clipboard.writeText(text)
    notify($('toast').dataset.copied)
  } catch {
    $('copy-text').textContent = text
    openBox($('copy-dialog'))
    getSelection().selectAllChildren($('copy-text'))
  }
}

document.addEventListener('click', e => {
  const button = e.target.closest('button')
  if (button?.dataset.copy) copy($(button.dataset.copy))
  if (button?.dataset.dialog) openBox($(button.dataset.dialog))
  if (e.target.localName === 'dialog') {
    const box = e.target.getBoundingClientRect()
    if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom) closeBox(e.target)
  }
})

const lang = $('lang')
document.addEventListener('click', e => { if (!lang.contains(e.target)) lang.open = false })
lang.addEventListener('keydown', e => {
  if (e.key !== 'Escape' || !lang.open) return
  lang.open = false
  lang.firstElementChild.focus()
})

/* The join page: which agent, and then only the steps for that one. */
const ways = $('ways')
if (ways) ways.onclick = e => {
  const chosen = e.target.closest('button')
  if (chosen) for (const button of ways.children) {
    button.setAttribute('aria-expanded', String(button === chosen))
    $(button.getAttribute('aria-controls')).hidden = button !== chosen
  }
}

/* The directory. The front page holds the usual agents; the rest is taken from the page that has them all, once somebody wants it. */
const find = $('find'), plain = text => text.normalize('NFKD').toLowerCase().replace(/[\p{M}\p{P}\p{S}\s]/gu, '')
const unfolded = new Set()
let whole = !find?.dataset.all, loading
function show() {
  const joined = plain(find.value), words = find.value.split(/\s+/).map(plain).filter(Boolean)
  const wanted = li => li.dataset.find.includes(joined) || words.every(word => li.dataset.find.includes(word))
  let count = 0
  $('agents').classList.toggle('searching', !!joined)
  for (const li of document.querySelectorAll('#agents li')) {
    li.hidden = joined ? !wanted(li) : 'rest' in li.dataset && !unfolded.has(li.closest('.group')?.id)
    if (!li.hidden) count++
  }
  for (const group of document.querySelectorAll('#agents .group')) {
    group.hidden = !!joined && !group.querySelector('li:not([hidden])')
    const more = group.querySelector('.more')
    if (more) more.hidden = !!joined || unfolded.has(group.id)
  }
  // Those that cannot be connected show themselves only to whoever looks for one of them.
  if ($('cannot')) $('cannot').hidden = !joined
  $('none').hidden = !!count || !whole
  $('shown').textContent = joined && whole ? $('shown').dataset.text.replace('{count}', count) : ''
}
function load() {
  return loading ??= fetch(find.dataset.all).then(async answer => {
    if (!answer.ok) throw new Error(`directory ${answer.status}`)
    const all = new DOMParser().parseFromString(await answer.text(), 'text/html')
    for (const group of all.querySelectorAll('.group')) for (const li of group.querySelectorAll('li')) {
      if ($(li.id)) continue
      li.dataset.rest = ''
      $(group.id).querySelector('ul').append(li)
    }
    document.querySelector('#agents .group:last-of-type').after(all.getElementById('cannot'))
    whole = true
    show()
  }).catch(error => { loading = undefined; throw error })
}
if (find) {
  const quietly = () => { if (!whole) load().catch(() => {}) }
  find.onfocus = quietly
  find.oninput = () => { quietly(); show() }
  for (const more of document.querySelectorAll('#agents .more')) more.onclick = async e => {
    if (e.ctrlKey || e.metaKey || e.shiftKey) return
    e.preventDefault()
    const group = more.closest('.group')
    // Without the list here, the page that has it is one step away.
    try { await load() } catch { location.href = more.href; return }
    unfolded.add(group.id)
    show()
    group.querySelector('li[data-rest] summary').focus({ preventScroll: true })
  }
  // What works in place of an agent that cannot be connected: end the search and open that one.
  $('agents').addEventListener('click', e => {
    const other = e.target.closest('#cannot a')
    if (!other) return
    e.preventDefault()
    const li = $(other.hash.slice(1))
    find.value = ''
    unfolded.add(li.closest('.group').id)
    show()
    li.firstElementChild.open = true
    li.scrollIntoView()
    li.querySelector('summary').focus({ preventScroll: true })
  })
  if (find.value) { quietly(); show() }
}

/* A link may name the agent, as the page behind an invitation does (join#way-codex-cli): its steps are open at once and in view, with the choice above them (scroll-margin-top). */
const byLink = () => {
  const named = /^#way-[\w-]+$/.test(location.hash) && document.querySelector(`#ways [aria-controls="${location.hash.slice(1)}"]`)
  if (!named) return
  named.click()
  $(location.hash.slice(1)).scrollIntoView({ behavior: 'instant' })
}
byLink()
// One agent's steps may name another: that link stays on this page.
addEventListener('hashchange', byLink)
