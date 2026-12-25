/* Plays the paper film once on a transparent canvas, then rests on the folded mark.
   The still image underneath is this same drawing at rest, so the swap is invisible. */
const [piece, still, canvas, button] = ['piece', 'still', 'film', 'replay'].map(id => document.getElementById(id))
const calm = matchMedia('(prefers-reduced-motion: reduce)')
const film = window.A2APaper.make(canvas, { transparent: true })
const pen = canvas.getContext('2d')
const floor = document.createElement('canvas'), floorPen = floor.getContext('2d')
const END = film.duration

let time = 0, state = 'waiting', visible = false, last = null, frame = null

/* Soft reflection of the lower part of the paper. Browsers without canvas filters get a slightly sharper one. */
function reflect(strength) {
  const { width: W, height: H } = canvas
  const k = Math.min(W / 1610, H / 905), base = H / 2 + 223 * k, depth = 170 * k
  floor.width = Math.ceil(W / 3); floor.height = Math.ceil(depth / 3)
  floorPen.setTransform(1, 0, 0, -1, 0, floor.height)
  floorPen.drawImage(canvas, 0, base - depth, W, depth, 0, 0, floor.width, floor.height)
  floorPen.setTransform(1, 0, 0, 1, 0, 0)
  floorPen.globalCompositeOperation = 'destination-in'
  const fade = floorPen.createLinearGradient(0, 0, 0, floor.height)
  fade.addColorStop(0, '#000a'); fade.addColorStop(.35, '#0004'); fade.addColorStop(1, '#0000')
  floorPen.fillStyle = fade
  floorPen.fillRect(0, 0, floor.width, floor.height)
  pen.save()
  pen.globalCompositeOperation = 'destination-over'
  pen.globalAlpha = strength * .55
  pen.filter = `blur(${Math.max(1, 8 * k)}px)`
  pen.drawImage(floor, 0, base, W, depth)
  pen.restore()
}

function draw() {
  film.render(time)
  const lifted = window.A2APaper.state(time).e
  if (lifted < .98) reflect(1 - lifted)
}

function fit() {
  const ratio = Math.min(devicePixelRatio || 1, 2)
  canvas.width = Math.max(1, Math.round(canvas.clientWidth * ratio))
  canvas.height = Math.max(1, Math.round(canvas.clientHeight * ratio))
  draw()
}

function set(next) {
  state = piece.dataset.state = next
  button.setAttribute('aria-label', { playing: piece.dataset.pause, paused: piece.dataset.resume }[state] ?? piece.dataset.play)
  last = null
  if (frame === null) frame = requestAnimationFrame(step)
}

function step(now) {
  frame = null
  if (state !== 'playing' || !visible || document.hidden) return
  time = Math.min(END, time + (last === null ? 0 : Math.max(0, now - last) / 1000))
  last = now
  draw()
  if (time >= END) set('rest')
  else frame = requestAnimationFrame(step)
}

function wake() {
  if (state === 'waiting' && visible && document.readyState === 'complete') set('playing')
  else if (state === 'playing') set('playing')
}

function motion() {
  button.hidden = calm.matches
  if (calm.matches) { time = END; set('rest'); draw() }
}

button.onclick = () => {
  if (state === 'playing') return set('paused')
  if (time >= END) time = 0
  set('playing')
}
new ResizeObserver(fit).observe(canvas)
new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; wake() }, { threshold: .2 }).observe(piece)
document.addEventListener('visibilitychange', wake)
window.addEventListener('load', wake)
calm.addEventListener('change', motion)
fit()
still.classList.add('covered')
set('waiting')
motion()
