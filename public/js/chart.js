// The price chart: candles and volume on a canvas. Drag to go back in time, wheel or pinch to look closer.
import { $, $$, ask, data, on } from './site.js'
import { money, price } from './num.js'

const t = data.token, fig = $('#chart'), cv = $('canvas', fig), g = cv.getContext('2d'), read = $('.chart__read', fig), none = $('.chart__none', fig)
const base = `/api/v1/tokens/${t.chain}/${t.address}/candles`
const young = t.created && Date.now() / 1000 - t.created < 5400
let step = t.api ? (young ? 300 : 3600) : young ? 60 : t.created && Date.now() / 1000 - t.created < 172800 ? 300 : 900
let rows = [], cap = false, wide = 9, back = 0, at = null, W = 0, H = 0, C = {}, ask_ = 0, moved = false
const AXIS = 92, FOOT = 26

if (t.api) $('[data-step="60"]', fig).remove()
function colors() { const s = getComputedStyle(document.documentElement), v = n => s.getPropertyValue(n).trim(); C = { ink: v('--ink'), soft: v('--ink-3'), line: v('--line'), up: v('--lamp'), upText: v('--lamp-text'), down: v('--down'), bg: v('--panel'), glow: v('--lamp-soft'), dark: v('--lamp-ink') } }
function size() {
  const r = cv.parentElement.getBoundingClientRect(), d = Math.min(3, devicePixelRatio || 1)
  const first = !W
  W = r.width; H = r.height
  if (first) fit()
  cv.width = Math.round(W * d); cv.height = Math.round(H * d)
  g.setTransform(d, 0, 0, d, 0, 0)
  draw()
}
const times = () => (cap && t.cap && t.price ? t.cap / t.price : 1)
const showed = () => { const n = Math.max(5, Math.floor((W - AXIS) / wide)), end = rows.length - Math.round(back); return { from: Math.max(0, end - n), to: Math.max(0, end), n } }
const X = (i, v) => W - AXIS - (v.to - i) * wide + wide / 2 - 4
function ticks(lo, hi) { const raw = (hi - lo) / 5, p = 10 ** Math.floor(Math.log10(raw)), s = [1, 2, 2.5, 5, 10].map(x => x * p).find(x => x >= raw) ?? raw, out = []; for (let v = Math.ceil(lo / s) * s; v <= hi; v += s) out.push(v); return out }
function clock(ts, long) { const d = new Date(ts * 1000), z = n => String(n).padStart(2, '0'), day = d.toLocaleString('en-GB', { day: 'numeric', month: 'short' }), hm = z(d.getHours()) + ':' + z(d.getMinutes()); return long ? (step >= 86400 ? day + ' ' + d.getFullYear() : day + ', ' + hm) : step >= 86400 || (d.getHours() === 0 && d.getMinutes() === 0) ? day : hm }

function draw() {
  g.clearRect(0, 0, W, H)
  if (!rows.length || !W) { read.textContent = ''; return }
  const v = showed(), list = rows.slice(v.from, v.to), k = times()
  let lo = Infinity, hi = 0, vol = 0
  for (const r of list) { lo = Math.min(lo, r[3]); hi = Math.max(hi, r[2]); vol = Math.max(vol, r[5]) }
  if (hi === lo) { hi *= 1.05; lo *= 0.95 }
  const h = H - FOOT, top = W < 560 ? 58 : 44, low = h * 0.79, Y = p => low - ((p - lo) / (hi - lo)) * (low - top)
  g.font = '500 13.5px "Overused Grotesk", sans-serif'
  g.textBaseline = 'middle'
  g.lineWidth = 1
  for (const p of ticks(lo * k, hi * k)) { const y = Math.round(Y(p / k)) + 0.5; g.strokeStyle = C.line; g.beginPath(); g.moveTo(0, y); g.lineTo(W - AXIS, y); g.stroke(); if (Math.abs(y - Y(rows[rows.length - 1][4])) < 17) continue; g.fillStyle = C.soft; g.textAlign = 'left'; g.fillText(cap ? money(p) : price(p), W - AXIS + 9, y) }
  // time along the bottom, as many as fit
  const every = Math.max(1, Math.ceil(92 / wide))
  g.textAlign = 'center'; g.fillStyle = C.soft
  for (let i = v.to - 1 - (v.to % every); i >= v.from; i -= every) { const x = X(i, v); if (x > 30 && x < W - AXIS - 24) g.fillText(clock(rows[i][0]), x, H - FOOT / 2) }
  const w = Math.max(1, Math.min(18, wide * 0.68))
  for (let i = v.from; i < v.to; i++) {
    const [, o, a, b, c, q] = rows[i], x = X(i, v), up = c >= o, col = up ? C.up : C.down
    g.fillStyle = col
    if (vol) { g.globalAlpha = 0.32; const vh = (q / vol) * (h * 0.16); g.fillRect(x - w / 2, h - vh, w, vh); g.globalAlpha = 1 }
    g.fillRect(x - 0.5, Y(a), 1, Math.max(1, Y(b) - Y(a)))
    const y1 = Y(Math.max(o, c)), y2 = Y(Math.min(o, c))
    g.fillRect(x - w / 2, y1, w, Math.max(1.2, y2 - y1))
  }
  // the price now
  const last = rows[rows.length - 1][4], y = Y(last)
  if (y > 4 && y < h) { g.setLineDash([3, 4]); g.strokeStyle = C.upText; g.beginPath(); g.moveTo(0, y); g.lineTo(W - AXIS, y); g.stroke(); g.setLineDash([]); g.fillStyle = C.up; g.fillRect(W - AXIS + 2, y - 11, AXIS - 4, 22); g.fillStyle = C.dark; g.textAlign = 'left'; g.fillText(cap ? money(last * k) : price(last), W - AXIS + 9, y + 0.5) }
  let r = list[list.length - 1]
  if (at && at.x < W - AXIS) {
    const i = Math.max(v.from, Math.min(v.to - 1, Math.round(v.to - (W - AXIS - at.x - 4 + wide / 2) / wide)))
    r = rows[i]
    const x = Math.round(X(i, v)) + 0.5
    g.strokeStyle = C.soft; g.setLineDash([2, 3]); g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); if (at.y < low + 6) { g.moveTo(0, at.y); g.lineTo(W - AXIS, at.y) } g.stroke(); g.setLineDash([])
    if (at.y < low + 6) { const p = lo + ((low - at.y) / (low - top)) * (hi - lo); g.fillStyle = C.ink; g.fillRect(W - AXIS + 2, at.y - 11, AXIS - 4, 22); g.fillStyle = C.bg; g.textAlign = 'left'; g.fillText(cap ? money(p * k) : price(p), W - AXIS + 9, at.y + 0.5) }
  }
  const f = n => (cap ? money(n * k) : price(n)), ch = r[1] ? (r[4] / r[1] - 1) * 100 : 0
  read.textContent = `${clock(r[0], true)}   Open ${f(r[1])}  High ${f(r[2])}  Low ${f(r[3])}  Close ${f(r[4])}  ${ch >= 0 ? '+' : ''}${ch.toFixed(1)}%   Volume ${money(r[5])}`
}

let picked = false
function fit() { if (W) wide = Math.max(4, Math.min(14, (W - AXIS) / Math.min(rows.length + 3, 110))) }
/** For a token that stands only in the public lists, this browser asks the list for the chart itself. Every visitor then has a line of their own. */
const got = new Map()
function direct(s) {
  const u = { 300: 'minute?aggregate=5', 900: 'minute?aggregate=15', 3600: 'hour?aggregate=1', 14400: 'hour?aggregate=4', 86400: 'day?aggregate=1' }[s]
  if (!t.list || !u) return null
  const old = got.get(s)
  if (old && Date.now() - old.at < 60000) return old.v
  const v = fetch(`https://api.geckoterminal.com/api/v2/networks/${t.list}/pools/${t.pool}/ohlcv/${u}&limit=800&currency=usd&token=${t.address}`, { referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(9000) })
    .then(r => (r.ok ? r.json() : null)).then(j => (j?.data?.attributes?.ohlcv_list ?? []).filter(r => r.every(Number.isFinite)).sort((a, b) => a[0] - b[0])).catch(() => [])
  got.set(s, { at: Date.now(), v })
  v.then(l => { if (!l.length) got.delete(s) })
  return v
}
async function load(s = step, quiet = false, again = 8) {
  step = s
  const me = ++ask_
  for (const b of $$('[data-step]', fig)) b.classList.toggle('on', +b.dataset.step === step)
  if (!quiet) { none.hidden = false; none.textContent = 'Getting the chart.'; rows = []; draw() }
  try {
    const own = direct(step), j = await ask(`${base}?step=${step}&limit=800`)
    if (me !== ask_) return
    if (own && j.more) { const l = await own; if (me !== ask_) return; if (l.length > j.candles.length) { j.candles = l; j.more = false } }
    const had = rows.length
    rows = j.candles
    // a token too young for this step is shown in shorter ones, until somebody picks a step
    const finer = { 900: 300, 300: t.api ? 0 : 60 }[step]
    if (!picked && !quiet && !j.more && rows.length && rows.length < 6 && finer) return load(finer)
    if (j.more && again) setTimeout(() => { if (me === ask_) load(step, true, again - 1) }, 3500)
    if (!quiet || had * 3 < rows.length) { back = 0; fit() }
    none.hidden = rows.length > 0
    if (!rows.length) none.textContent = j.more ? (again ? 'Getting the chart.' : 'The source of this chart is busy. It comes as soon as it answers.') : 'No trades in this time. Try another one above.'
    draw()
  } catch (e) { if (me === ask_ && !quiet) { none.hidden = false; none.textContent = e.message } }
}
/** New trades move the last candle at once, the next load puts everything straight. */
on('trades', l => {
  for (const x of [...l].reverse()) {
    if (!rows.length) { load(step, true); return }
    const start = x.ts - (x.ts % step), last = rows[rows.length - 1]
    if (start === last[0]) { last[2] = Math.max(last[2], x.raw); last[3] = Math.min(last[3], x.raw); last[4] = x.raw; last[5] += x.value } else if (start > last[0]) { rows.push([start, last[4], Math.max(last[4], x.raw), Math.min(last[4], x.raw), x.raw, x.value]); if (back > 0) back++ }
  }
  draw()
})
setInterval(() => { if (!document.hidden && !hold) load(step, true) }, t.api ? 45000 : 60000)

// ------------------------------------------------------------ hands on it
let hold = null
const fingers = new Map()
const far = () => { const [a, b] = [...fingers.values()]; return Math.hypot(a.x - b.x, a.y - b.y) }
const stay = () => { back = Math.max(0, Math.min(back, Math.max(0, rows.length - 8))); wide = Math.max(1.6, Math.min(40, wide)) }
const place = e => { const r = cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top } }
cv.addEventListener('pointerdown', e => { const p = place(e); fingers.set(e.pointerId, p); moved = false; hold = fingers.size === 2 ? { far: far(), wide } : { x: p.x, back }; if (e.pointerType === 'mouse') cv.setPointerCapture(e.pointerId) })
cv.addEventListener('pointermove', e => {
  const p = place(e)
  if (fingers.has(e.pointerId)) fingers.set(e.pointerId, p)
  if (hold && fingers.size === 2 && hold.far) { wide = (hold.wide * far()) / hold.far; stay() } else if (hold && fingers.size === 1 && hold.x !== undefined) { if (Math.abs(p.x - hold.x) > 3) moved = true; if (moved) { back = hold.back + (p.x - hold.x) / wide; stay() } }
  at = p
  draw()
})
const off = e => { fingers.delete(e.pointerId); if (!fingers.size) hold = null }
cv.addEventListener('pointerup', off); cv.addEventListener('pointercancel', off)
cv.addEventListener('pointerleave', e => { if (!hold || e.pointerType !== 'mouse') { off(e); at = null; draw() } })
cv.addEventListener('wheel', e => { e.preventDefault(); if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) back -= e.deltaX / wide; else wide *= Math.exp(-e.deltaY * 0.0016); stay(); draw() }, { passive: false })
for (const b of $$('[data-step]', fig)) b.addEventListener('click', () => { picked = true; load(+b.dataset.step) })
for (const b of $$('[data-show]', fig)) b.addEventListener('click', () => { cap = b.dataset.show === 'cap'; for (const x of $$('[data-show]', fig)) x.classList.toggle('on', x === b); draw() })
if (!t.cap) $('.steps--v', fig).remove()

addEventListener('theme', () => { colors(); draw() })
colors()
new ResizeObserver(size).observe(cv.parentElement)
document.fonts?.ready.then(draw)
load()
