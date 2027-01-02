// The page that puts the line for a website together: pick a token, a shape and a look, and see it live beside the code.
import { $, $$, ask, data, make, note } from './site.js'

const m = data.maker, form = $('#maker')
if (m && form) {
  const q = form.elements.q, found = $('#found'), code = $('#code'), show = $('#show')
  const now = () => { const f = new FormData(form); return { view: f.get('view'), theme: f.get('theme'), height: f.get('view') === 'bar' ? m.height.bar : +f.get('height') } }
  const query = o => `?theme=${o.theme}${o.view === 'bar' ? '&view=bar' : ''}`
  let shown = ''
  function draw() {
    const o = now(), src = m.path + query(o)
    code.textContent = `<iframe src="${m.at}${src}" title="Live price chart" width="100%" height="${o.height}" style="border:0;border-radius:8px" loading="lazy"></iframe>`
    for (const r of $$('[name=height]', form)) r.disabled = o.view === 'bar'
    if (src !== shown) { if (shown) show.replaceChildren(make('iframe', { src, title: 'How it will look' })); shown = src }
    $('iframe', show).height = o.height
  }
  form.addEventListener('change', e => { if (e.target !== q) draw() })
  form.addEventListener('submit', e => { e.preventDefault(); $('button', found)?.click() })

  // ---------------------------------------------------------- finding the token
  let wait, asked = 0
  const close = () => { found.hidden = true; q.setAttribute('aria-expanded', 'false') }
  function take(t) { m.path = `/embed/${t.chain}/${t.address}`; q.value = t.name || t.symbol; close(); draw() }
  async function look() {
    const text = q.value.trim(), me = ++asked
    if (!text) { close(); return }
    let list
    try { list = (await ask('/api/v1/search?limit=6&q=' + encodeURIComponent(text))).tokens } catch (e) { note(e.message); return }
    if (me !== asked) return
    found.replaceChildren(...(list.length ? list.map(t => make('li', {}, make('button', { type: 'button', onclick: () => take(t) }, make('b', {}, t.name || t.symbol), make('small', {}, `${t.symbol} on ${m.chains[t.chain] ?? t.chain}`)))) : [make('li', { class: 'none' }, 'No token by that name or address.')]))
    found.hidden = false
    q.setAttribute('aria-expanded', 'true')
  }
  q.addEventListener('input', () => { clearTimeout(wait); wait = setTimeout(look, 220) })
  q.addEventListener('focus', () => q.select())
  q.addEventListener('keydown', e => { if (e.key === 'Escape') close(); if (e.key === 'ArrowDown') { e.preventDefault(); $('button', found)?.focus() } })
  found.addEventListener('keydown', e => { const l = $$('button', found), i = l.indexOf(document.activeElement), to = { ArrowDown: 1, ArrowUp: -1 }[e.key]; if (to) { e.preventDefault(); (l[i + to] ?? q).focus() } if (e.key === 'Escape') { close(); q.focus() } })
  document.addEventListener('pointerdown', e => { if (!found.contains(e.target) && e.target !== q) close() })

  const copy = $('#copy')
  let back
  copy.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(code.textContent); copy.textContent = 'Copied'; clearTimeout(back); back = setTimeout(() => { copy.textContent = 'Copy the line' }, 2200) } catch { getSelection().selectAllChildren(code); note('The line is marked. Please copy it.') }
  })
  // a browser that comes back to the page may still have other choices ticked
  shown = m.path + '?theme=dark'
  draw()
}
