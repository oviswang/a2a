// The one script of the service, for the page that shows an order: that page holds nothing a member wrote. Without it a press on the text still marks all of it.
for (const b of document.querySelectorAll('button[data-copy]')) b.addEventListener('click', async () => {
  const text = document.getElementById(b.dataset.copy)
  try {
    await navigator.clipboard.writeText(text.textContent); b.textContent = b.dataset.done; b.className = 'plain'
    const next = document.getElementById(b.dataset.copy + '-next'); if (next) next.textContent = next.dataset.done
  } catch { getSelection().selectAllChildren(text) }
})
