// On every page: theme, live numbers, watchlist, alerts, copying, and the time that has passed.
import { ago, price } from './num.js'
export { ago, price }
export const $ = (s, p = document) => p.querySelector(s)
export const $$ = (s, p = document) => [...p.querySelectorAll(s)]
export const data = JSON.parse($('#data').textContent)
export const calm = matchMedia('(prefers-reduced-motion: reduce)').matches
export const make = (tag, attrs = {}, ...kids) => { const e = document.createElement(tag); for (const [k, v] of Object.entries(attrs)) if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (v !== null && v !== false) e.setAttribute(k, v === true ? '' : v); e.append(...kids.filter(x => x !== null && x !== undefined)); return e }

/** Talks to our own server. An error carries the server's words. */
export async function ask(path, body) {
  let r
  try { r = await fetch(path, body === undefined ? {} : body instanceof Blob ? { method: 'POST', body } : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) } catch { throw new Error('Census does not answer. Please check your connection.') }
  const j = await r.json().catch(() => null)
  if (!r.ok) throw new Error(j?.error ?? 'That did not work. Please try again.')
  return j
}
export function say(el, text, how = '') { if (!el) return; el.textContent = text; el.className = 'say' + (how ? ' is-' + how : '') }

export const store = {
  get(k, or) { try { return JSON.parse(localStorage.getItem('census-' + k)) ?? or } catch { return or } },
  set(k, v) { try { localStorage.setItem('census-' + k, JSON.stringify(v)); return true } catch { return false } },
}

let old
export function note(text, action) {
  old?.remove()
  old = make('div', { class: 'note', role: 'status' }, make('span', {}, text), action ? (action.href ? make('a', { href: action.href }, action.name) : make('button', { type: 'button', onclick: action.run }, action.name)) : null)
  document.body.append(old)
  const me = old
  setTimeout(() => me.remove(), action ? 14000 : 4500)
}

// ------------------------------------------------------------ theme
$('#theme')?.addEventListener('click', () => {
  const r = document.documentElement, next = r.dataset.theme === 'light' ? 'dark' : 'light'
  r.classList.add('theming')
  r.dataset.theme = next
  try { localStorage.setItem('census-theme', next) } catch { /* private window */ }
  $('meta[name=theme-color]').content = next === 'light' ? '#ece6e1' : '#171012'
  dispatchEvent(new Event('theme'))
  setTimeout(() => r.classList.remove('theming'), 700)
})
if (document.documentElement.dataset.theme === 'light') $('meta[name=theme-color]').content = '#ece6e1'

// ------------------------------------------------------------ menu on phones
const burger = $('#burger'), menu = $('#menu')
function openMenu(on) {
  menu.hidden = !on
  burger.setAttribute('aria-expanded', String(on))
  burger.setAttribute('aria-label', on ? 'Close the menu' : 'Menu')
  document.documentElement.classList.toggle('menu-on', on)
  if (on) scrollTo({ top: 0, behavior: 'instant' })
}
if (burger && menu) {
  burger.addEventListener('click', () => openMenu(menu.hidden))
  menu.addEventListener('click', e => { if (e.target.closest('a')) openMenu(false) })
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !menu.hidden) { openMenu(false); burger.focus() } })
  matchMedia('(min-width: 901px)').addEventListener('change', e => { if (e.matches) openMenu(false) })
}

// ------------------------------------------------------------ copying and sharing
document.addEventListener('click', async e => {
  const c = e.target.closest('[data-copy]')
  if (c) {
    try { await navigator.clipboard.writeText(c.dataset.copy); note('Copied') } catch { note('Please copy it by hand: ' + c.dataset.copy) }
    return
  }
  if (e.target.closest('[data-share]')) {
    const url = location.origin + location.pathname
    if (navigator.share && matchMedia('(pointer: coarse)').matches) { navigator.share({ title: document.title, url }).catch(() => {}); return }
    try { await navigator.clipboard.writeText(url); note('Link copied') } catch { note(url) }
  }
  const o = e.target.closest('[data-open]')
  if (o) $('#' + o.dataset.open)?.showModal()
})
// a click beside a dialog closes it
document.addEventListener('pointerdown', e => { if (e.target.tagName === 'DIALOG' && e.target.open) { const b = e.target.getBoundingClientRect(); if (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom) e.target.close() } })
document.addEventListener('keydown', e => { if (e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName ?? '')) { const s = $('.search input'); if (s) { e.preventDefault(); s.focus() } } })

// ------------------------------------------------------------ time
setInterval(() => {
  if (document.hidden) return
  for (const e of $$('[data-ts]')) e.textContent = ago(+e.dataset.ts)
  for (const e of $$('[data-age]')) if (e.dataset.age) e.textContent = ago(+e.dataset.age).replace(' ago', '')
}, 5000)

// ------------------------------------------------------------ live numbers
const PLAIN = ['p', 'v', 'l', 'c', 'n', 'tb', 'ts']
function show(box, t) {
  for (const k of PLAIN) { const e = $(`[data-f="${k}"]`, box); if (e && t[k] !== null && e.textContent !== t[k]) { if (e.children.length === 0) e.textContent = typeof t[k] === 'number' ? t[k].toLocaleString('en-US') : t[k] } }
  for (const k of ['h', 'd']) { const e = $(`[data-f="${k}"]`, box); if (e) { const s = e.firstElementChild ?? e.appendChild(document.createElement('span')); s.textContent = t[k][0]; s.className = t[k][1] || 'mute' } }
  if (t.f !== null) { const b = $('[data-f="f"]', box); if (b) { b.textContent = t.f.toFixed(1) + '%'; const u = $('u', b.parentElement.querySelector('i') ?? b.closest('.curve') ?? box); if (u) u.style.width = Math.max(0.5, Math.min(100, t.f)) + '%' } }
}
function onTokens(list) {
  for (const t of list) {
    for (const r of $$(`.row[data-id="${t.id}"]`)) {
      const moved = $('[data-f="p"]', r)?.textContent !== t.p
      show(r, t)
      if (moved && !calm) { r.classList.add('tick'); setTimeout(() => r.classList.remove('tick'), 160) }
    }
    if (data.token?.id === t.id) { show($('main'), t); data.token.price = t.raw }
  }
  checkAlerts(new Map(list.map(t => [t.id, t.raw])))
}
const wants = new Map() // event name -> functions
export const on = (name, f) => { wants.set(name, [...(wants.get(name) ?? []), f]); connect() }
const tell = (name, v) => { for (const f of wants.get(name) ?? []) f(v) }

let stream, current = '', sleeping
function connect() {
  const ids = new Set($$('.row[data-id]').map(e => e.dataset.id))
  if (data.token) ids.add(String(data.token.id))
  for (const a of alerts) if (a.id) ids.add(String(a.id))
  const q = new URLSearchParams()
  if (ids.size) q.set('ids', [...ids].slice(0, 100).join(','))
  if (data.token && wants.has('trades')) q.set('trades', data.token.id)
  if (data.token) q.set('page', data.token.chainId + ':' + data.token.address)
  if (wants.has('burn')) q.set('burns', '1')
  const to = q.toString()
  if (to === current && stream && stream.readyState !== 2) return
  stream?.close(); stream = null; current = to
  if (!to || (document.hidden && !alerts.length)) return
  stream = new EventSource('/live?' + to)
  // refused because too many were open: this one tries again a little later
  const mine = stream
  stream.addEventListener('error', () => { if (mine.readyState === 2) setTimeout(() => { if (stream === mine) connect() }, 20000) })
  stream.addEventListener('tokens', e => onTokens(JSON.parse(e.data)))
  for (const n of ['trades', 'burn', 'page']) stream.addEventListener(n, e => tell(n, JSON.parse(e.data)))
}
/** A tab nobody looks at lets go of its stream after a while, unless an alert is waiting. */
document.addEventListener('visibilitychange', () => {
  clearTimeout(sleeping)
  if (document.hidden) { if (!alerts.length) sleeping = setTimeout(() => { stream?.close(); stream = null; current = '' }, 30000) } else { connect(); if (Date.now() - fresh > 20000) renew() }
})

// ------------------------------------------------------------ the board renews itself
let fresh = Date.now()
export async function renew() {
  const b = $('#board'), rows = $('#rows')
  if (!b?.dataset.refresh || document.hidden || rows?.matches(':hover') || rows?.contains(document.activeElement)) return
  try {
    const r = await fetch(b.dataset.refresh)
    if (!r.ok) return
    const h = await r.text()
    if (h && !rows.matches(':hover')) { rows.innerHTML = h; fresh = Date.now(); connect() }
  } catch { /* the next turn tries again */ }
}
if ($('#board')?.dataset.refresh) setInterval(renew, 15000)

// ------------------------------------------------------------ watchlist
export const watching = () => store.get('watch', [])
export function watch(k, yes) { store.set('watch', yes ? [...new Set([k, ...watching()])].slice(0, 100) : watching().filter(x => x !== k)) }
for (const b of $$('[data-watch]')) {
  const draw = () => { const y = watching().includes(b.dataset.watch); b.setAttribute('aria-pressed', y); $('span', b).textContent = y ? 'Watching' : 'Watch' }
  b.addEventListener('click', () => { const y = !watching().includes(b.dataset.watch); watch(b.dataset.watch, y); draw(); note(y ? 'On your watchlist' : 'Taken off your watchlist', y ? { name: 'Open', href: '/watchlist' } : undefined) })
  addEventListener('storage', draw)
  draw()
}

// ------------------------------------------------------------ alerts: { k, name, path, above, price, id }
let alerts = data.embed ? [] : store.get('alerts', [])
export const alertList = () => alerts
export function setAlerts(l) { alerts = l; store.set('alerts', l); dispatchEvent(new Event('alerts')); connect() }
function checkAlerts(now) {
  const hit = alerts.filter(a => { const p = now.get(a.id); return p && (a.above ? p >= a.price : p <= a.price) })
  if (!hit.length) return
  // several tabs may be open: whoever takes it off the list first tells it
  const left = store.get('alerts', []), mine = hit.filter(h => left.some(x => x.k === h.k && x.price === h.price))
  setAlerts(left.filter(x => !hit.some(h => h.k === x.k && h.price === x.price)))
  for (const a of mine) {
    const text = `${a.name} is ${a.above ? 'above' : 'below'} ${price(a.price)}`
    note(text, { name: 'Open', href: a.path })
    try { if (window.Notification?.permission === 'granted') new Notification(text, { icon: '/icon-192.png' }).onclick = () => { focus(); location.href = a.path } } catch { /* some phones only allow this from an installed app */ }
  }
}
addEventListener('storage', () => { alerts = store.get('alerts', []); dispatchEvent(new Event('alerts')) })
export function alertRow(a) { return make('li', {}, make('a', { href: a.path }, `${a.name} ${a.above ? 'over' : 'under'} ${price(a.price)}`), make('button', { type: 'button', class: 'quiet', onclick: () => setAlerts(alerts.filter(x => x !== a)) }, 'Take away')) }
// the numbers of tokens can change when the server starts anew, the address never does
if (alerts.length) ask('/watchlist/now?t=' + alerts.map(a => a.k).join(',')).then(l => { const by = new Map(l.map(x => [x.k, x])); alerts = alerts.map(a => ({ ...a, id: by.get(a.k)?.id ?? a.id })); connect(); checkAlerts(new Map(l.map(x => [x.id, x.raw]))) }).catch(() => {})
queueMicrotask(connect)
