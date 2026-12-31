// Paying by burning: for a page, a question or a call. First a look at what would happen, then the wallet.
import { $, $$, ask, data, make, note, say, store } from './site.js'
import { act, connect, onChain, send, sendSolana } from './sign.js'

const t = data.token, X = 196, SOL = 792703809
const wait = ms => new Promise(r => setTimeout(r, ms))
const row = (a, b) => make('div', {}, make('dt', {}, a), make('dd', {}, b))

for (const f of $$('[data-burn]')) {
  const kind = f.dataset.burn, out = $('.say', f), look = $('.pay__look', f), go = $('[type=submit]', f), text = go.textContent
  const amount = $('.pay__amount', f)
  let ready = null
  const reset = () => { ready = null; look.hidden = true; look.replaceChildren(); go.hidden = false; go.disabled = false; go.textContent = text }
  f.addEventListener('input', e => { if (e.target.name === 'how') { amount.hidden = f.elements.how.value !== 'part'; if (!amount.hidden) amount.querySelector('input').focus() } if (ready) { reset(); say(out, '') } })
  f.addEventListener('submit', async e => {
    e.preventDefault()
    if (go.disabled) return
    const from = Number(f.elements.from.value), sol = from === SOL, part = kind === 'page' && f.elements.how.value === 'part' ? f.elements.amount.value.replace(',', '.').trim() : undefined
    if (part !== undefined && !(Number(part) > 0)) return say(out, 'Please write how much OKB your part is.', 'bad')
    const question = kind === 'question' ? f.elements.text.value : undefined
    go.disabled = true
    try {
      let w, extra = {}
      if (from === X) { say(out, 'Opening your wallet.'); w = await connect('evm') } else {
        // somebody else delivers it, so the wallet says first that this is its payment
        const s = await act('pay', { kind, text: question ?? '', from }, m => say(out, m), sol ? 'solana' : 'evm')
        w = s.wallet
        extra = { signature: s.signature, time: s.time }
      }
      say(out, 'Trying the burn out, nothing is sent yet.')
      const r = await ask('/burn/prepare', { kind, chain: t.chain, token: t.address, payer: w.address, from, text: question, amount: part, ...extra })
      ready = { w, r, from }
      say(out, '')
      const pays = r.from ? `${r.from.pays} ${r.from.symbol}` : `${r.pay.okb} OKB`
      look.replaceChildren(make('dl', {}, row('You pay', pays + (r.from?.usd ? ` (about $${Number(r.from.usd).toFixed(2)})` : '')), r.from ? row('Of that for the burn', `${r.pay.okb} OKB`) : null, row('Burned', `about ${r.pay.burned} $${data.coin}`), row('At least', `${r.pay.least} $${data.coin}, or it does not go through`)), make('div', { class: 'act' }, make('button', { type: 'button', class: 'btn btn--line btn--sm', onclick: () => { reset(); say(out, '') } }, 'Back'), make('button', { type: 'button', class: 'btn btn--lamp btn--sm', onclick: pay }, 'Burn it')))
      look.hidden = false
      go.hidden = true
    } catch (x) { say(out, x.message, 'bad'); go.disabled = false }
  })
  async function pay() {
    const { w, r, from } = ready, buttons = $$('button', look)
    for (const b of buttons) b.disabled = true
    let hash = ''
    try {
      say(out, 'Please confirm in your wallet.')
      if (r.from?.solana) await sendSolana(w, r.from.solana)
      else {
        await onChain(w, r.chain)
        const tx = r.from?.tx ?? { to: r.pay.to, data: r.pay.data, value: r.pay.value, gas: r.pay.gas }
        hash = await send(w, { to: tx.to, data: tx.data, value: tx.value, ...(tx.gas ? { gas: tx.gas } : {}) })
      }
    } catch (x) { say(out, x.message, 'bad'); for (const b of buttons) b.disabled = false; return }
    look.hidden = true
    // a payment on its way is remembered, so closing the page does not lose the receipt
    const mine = { ref: r.ref, tx: from === X ? hash : '', path: t.path, at: Date.now() }
    store.set('burns', [mine, ...store.get('burns', [])].slice(0, 10))
    await arrive(mine, out, from !== X)
    f.reset(); reset()
  }
}

async function arrive(b, out, far) {
  say(out, far ? 'Paid. It travels to X Layer now, this usually takes less than a minute.' : 'Sent. Waiting for the chain.')
  const end = Date.now() + (far ? 600000 : 180000)
  while (Date.now() < end) {
    await wait(far ? 4000 : 2000)
    const s = await ask(`/burn/status?ref=${b.ref}${b.tx ? '&tx=' + b.tx : ''}`).catch(() => null)
    if (s?.state === 'failed') { forget(b); say(out, s.text, 'bad'); return }
    if (s?.state === 'done') { forget(b); say(out, 'Burned. ', 'good'); out.append(make('a', { href: '/burns/' + s.tx }, 'See the receipt')); note('Burned.', { name: 'Receipt', href: '/burns/' + s.tx }); setTimeout(() => { if (!$('dialog[open]')) location.href = b.path + (location.pathname === b.path ? '?burned' + location.hash : '') }, 3500); return }
  }
  say(out, far ? 'It has not arrived yet. If the burn could not go through, Relay sends your money back to your wallet.' : 'The chain has not confirmed it yet. Look in your wallet, the receipt appears under Burns when it is through.')
}
const forget = b => store.set('burns', store.get('burns', []).filter(x => x.ref !== b.ref))
// a payment that was still on its way when the page was closed
const open = store.get('burns', []).find(b => b.path === t.path && Date.now() - b.at < 900000), first = $('[data-burn] .say')
if (open && first) arrive(open, first, !open.tx)
