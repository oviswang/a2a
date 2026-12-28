// The one script of the service. It puts the text of one element on the clipboard and says so. It reads text only, writes no HTML and sends nothing, so it may also run
// where a member wrote something. The buttons are hidden until it runs: without it a press on the text marks all of it, and the sentence below says so.
for (const b of document.querySelectorAll('button[data-copy]')) {
  const text = document.getElementById(b.dataset.copy), next = document.getElementById(b.dataset.copy + '-next')
  if (b.hidden) { b.hidden = false; if (next) next.textContent = '' }
  b.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(text.textContent); b.textContent = b.dataset.done; b.className = 'plain'
      if (next) next.textContent = next.dataset.done
    } catch { getSelection().selectAllChildren(text); if (next && next.dataset.marked) next.textContent = next.dataset.marked }
  })
}
