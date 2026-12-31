// The token page: tabs, fresh checks, live trades, alerts, reports and answers.
import { $, $$, ago, alertList, alertRow, ask, data, make, note, on, say, setAlerts, store } from './site.js'
import { act } from './sign.js'

const t = data.token, path = `${t.chain}/${t.address}`

// ------------------------------------------------------------ tabs
const tabs = $('#tabs')
tabs.classList.add('is-on')
function open(id, jump) {
  const tab = $$('.tab', tabs).find(x => x.id === id) ?? $('.tab', tabs)
  for (const x of $$('.tab', tabs)) x.classList.toggle('is-open', x === tab)
  for (const a of $$('[data-tab]', tabs)) a.classList.toggle('on', a.dataset.tab === tab.id)
  if (jump) tabs.scrollIntoView({ block: 'start', behavior: 'smooth' })
}
for (const a of $$('[data-tab]', tabs)) a.addEventListener('click', e => { e.preventDefault(); open(a.dataset.tab); history.replaceState(null, '', '#' + a.dataset.tab) })
const want = location.hash.slice(1)
open(/^q\d+$/.test(want) ? 'questions' : want, !!want && !!$('#' + CSS.escape(want)))
if (/^q\d+$/.test(want)) setTimeout(() => $('#' + want)?.scrollIntoView({ block: 'center' }), 60)

// ------------------------------------------------------------ checks, once the page is there
const look = again => ask(`/part/checks/${path}`).then(r => {
  if (r.soon && again) setTimeout(look, 4000, again - 1)
  $('#ck').innerHTML = r.checks
  $('#dev').innerHTML = r.dev
  $('#holders').innerHTML = '<h2 class="vh">Holders</h2>' + r.holders
  const n = $('.stats [data-f="n"]')
  if (n) n.textContent = r.n
  const have = $('.runs')
  if (r.runs) { const x = make('div'); x.innerHTML = r.runs; have ? have.replaceWith(x.firstElementChild) : $('.tok').after(x.firstElementChild) }
}).catch(e => { const p = $('.ck__at'); if (p) p.textContent = e.message })
look(t.api ? 12 : 4)

// ------------------------------------------------------------ trades
const list = $('#tradelist')
function line(r) {
  return make('li', { class: (r.buy ? 'is-buy' : 'is-sell') + ' new' }, make('time', { 'data-ts': r.ts }, ago(r.ts)), make('b', {}, r.buy ? 'Buy' : 'Sell'), make('span', { class: 'r' }, r.usd), make('span', { class: 'r c-am' }, `${r.amount} ${list.dataset.sym}`), make('span', { class: 'r c-pr' }, r.price), make('a', { class: 'r adr', href: r.tx, target: '_blank', rel: 'noopener noreferrer' }, r.wallet || 'Open'))
}
on('trades', l => {
  if (t.api) return
  $('#notrades')?.remove()
  $('#tradelist .h').after(...l.map(line))
  for (const x of $$('#tradelist li:not(.h)').slice(80)) x.remove()
})
if (t.api) {
  const fill = () => { if (!document.hidden) ask(`/part/trades/${path}`).then(r => { const b = $('#trades'); b.innerHTML = '<h2 class="vh">Trades</h2>' + r.trades; if (!$('#tradelist li:not(.h)')) { const n = $('#notrades'); if (n) n.textContent = 'No trades to show right now.' } }).catch(() => {}) }
  fill()
  setInterval(fill, 45000)
}
on('page', () => note('Something changed on this page.', { name: 'Show', run: () => location.reload() }))

// ------------------------------------------------------------ alerts
const box = $('#alert'), key = t.chain + ':' + t.address
const mine = () => $('.alerts', box).replaceChildren(...alertList().filter(a => a.k === key).map(alertRow))
addEventListener('alerts', mine)
mine()
$('form', box).addEventListener('submit', async e => {
  if (e.submitter?.value !== 'set') return
  e.preventDefault()
  const f = e.target, v = Number(f.price.value.replace(',', '.').replace('$', '').trim()), now = data.token.price
  if (!(v > 0) || !Number.isFinite(v)) return say($('.say', f), 'Please write a price, for example ' + f.price.placeholder + '.', 'bad')
  if (now && v === now) return say($('.say', f), 'That is the price right now.', 'bad')
  if (window.Notification?.permission === 'default') await Notification.requestPermission().catch(() => {})
  setAlerts([...alertList().filter(a => !(a.k === key && a.price === v)), { k: key, id: t.id, name: t.symbol || t.name, path: t.path, price: v, above: now ? v > now : true }].slice(-30))
  f.price.value = ''
  say($('.say', f), store.get('alerts', null) ? 'Set. ' + (window.Notification?.permission === 'granted' ? 'It shows up as a notification.' : 'It shows up on this page, notifications are off in your browser.') : 'Your browser does not keep it, so it is gone when you close this tab.', 'good')
})

// ------------------------------------------------------------ reports and answers
async function signed(form, action, make_) {
  const out = $('.say', form), b = $('[value=yes]', form)
  b.disabled = true
  try { await act(action, make_(), m => say(out, m)); form.closest('dialog').close(); return true } catch (x) { say(out, x.message, 'bad'); return false } finally { b.disabled = false }
}
const rep = $('#report form'), ans = $('#answer form')
rep.addEventListener('submit', async e => {
  if (e.submitter?.value !== 'yes') return
  e.preventDefault()
  const v = rep.elements.target.value ?? '', [what, target] = [v.slice(0, v.indexOf('|')), v.slice(v.indexOf('|') + 1)]
  if (!what) return say($('.say', rep), 'There is nothing on this page that can be reported.', 'bad')
  if (await signed(rep, 'report', () => ({ what, target, reason: rep.reason.value, words: rep.words.value }))) note('Thank you. Your report is in.')
})
document.addEventListener('click', e => {
  const b = e.target.closest('[data-answer]')
  if (!b) return
  ans.dataset.id = b.dataset.answer; ans.dataset.question = b.dataset.question
  $('blockquote', ans).textContent = b.dataset.question
  say($('.say', ans), '')
  $('#answer').showModal()
})
ans.addEventListener('submit', async e => {
  if (e.submitter?.value !== 'yes') return
  e.preventDefault()
  if (await signed(ans, 'answer', () => ({ id: Number(ans.dataset.id), question: ans.dataset.question, text: ans.text.value }))) location.reload()
})
