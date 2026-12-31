// Writing on a page: pictures, text and links, with a look at it before signing.
import { $, $$, ask, data, make, note, on, say } from './site.js'
import { act, connect } from './sign.js'

const f = $('#edit'), out = $('#edit > .say'), t = data.token, now = { ...data.content }, look = $('.look')
function draw() {
  $('.look__t').textContent = f.elements.text.value.trim() || 'Your text appears here.'
  $('.look__l').replaceChildren(...links().map(l => make('span', { class: 'chip' }, l.kind + ' ', make('small', {}, host(l.url)))))
}
const host = u => { try { return new URL(u).host.replace(/^www\./, '') } catch { return u.slice(0, 40) } }
const links = () => $$('.linkrow', f).map(r => ({ kind: $('select', r).value, url: $('input', r).value.trim() })).filter(l => l.url).map(l => ({ ...l, url: /^[a-z]+:/i.test(l.url) ? l.url : 'https://' + l.url }))
f.addEventListener('input', draw)
draw()

for (const kind of ['logo', 'banner']) {
  const input = f.elements[kind], drop = input.closest('.drop')
  for (const [ev, y] of [['dragenter', true], ['dragleave', false], ['drop', false]]) drop.addEventListener(ev, () => drop.classList.toggle('is-over', y))
  input.addEventListener('change', async () => {
    const file = input.files[0]
    if (!file) return
    const hint = $('small', drop), was = hint.dataset.was ?? (hint.dataset.was = hint.textContent)
    hint.textContent = 'Reading the picture.'
    try {
      if (!/^image\/(png|jpeg)$/.test(file.type)) throw new Error('Please choose a PNG or JPEG.')
      if (file.size > 3000000) throw new Error('This picture is too large. Three megabytes is the most.')
      const p = await ask('/act/picture?kind=' + kind, file)
      now[kind] = p.hash
      const img = make('img', { src: '/img/' + p.hash, alt: '' })
      if (kind === 'banner') $('.look__b', look).replaceChildren(img); else $('.look__i img', look).src = img.src
      hint.textContent = 'Ready. ' + was
    } catch (x) { hint.textContent = x.message }
    input.value = ''
  })
}
f.addEventListener('submit', async e => {
  e.preventDefault()
  const b = $('[type=submit]', f)
  b.disabled = true
  try {
    say(out, 'Opening your wallet.')
    const w = await connect(t.solana ? 'solana' : 'evm'), r = await ask(`/act/role?chain=${t.chain}&token=${t.address}&wallet=${w.address}`)
    if (!r.role && r.propose) throw new Error(r.propose)
    const what = r.role ? 'edit' : 'propose'
    await act(what, { text: f.elements.text.value, links: links(), logo: now.logo, banner: now.banner }, m => say(out, m))
    say(out, what === 'edit' ? (data.on ? 'Saved. It is live.' : 'Saved. It shows as soon as the page is paid.') : 'Your proposal is open. The holders decide now.', 'good')
    setTimeout(() => { location.href = what === 'edit' && data.on ? t.path : location.pathname }, 1600)
  } catch (x) { say(out, x.message, 'bad') } finally { b.disabled = false }
})

const lf = $('#link'), lout = $('#accept ~ .say')
lf.addEventListener('submit', async e => { e.preventDefault(); try { await act('link', { other: lf.elements.other.value.trim() }, m => say(lout, m)); say(lout, 'Done. The other wallet has to confirm it on this page now.', 'good') } catch (x) { say(lout, x.message, 'bad') } })
$('#accept').addEventListener('click', async () => {
  const other = lf.elements.other.value.trim()
  if (!other) return say(lout, 'Please write the wallet that named you into the field above first.', 'bad')
  try { await act('accept', { other }, m => say(lout, m), other.startsWith('0x') && !t.solana ? 'evm' : 'solana'); say(lout, 'Done. Both wallets count as the developer now.', 'good') } catch (x) { say(lout, x.message, 'bad') }
})
judges()
export function judges() {
  for (const b of $$('[data-judge]')) b.addEventListener('click', async () => { const o = $('.say', b.closest('section')); try { await act('judge', { id: Number(b.dataset.judge), yes: b.dataset.yes === '1' }, m => say(o, m)); note('Your vote is in.'); setTimeout(() => location.reload(), 900) } catch (x) { say(o, x.message, 'bad') } })
}
on('page', () => note('Something changed on this page.', { name: 'Show', run: () => location.reload() }))
