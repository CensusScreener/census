// Paying: the panel that every burn uses, the page where a token's full page is paid for, and the addresses the panel talks to.
import { burnReady, chainById, chainBySlug, config, isSolana } from '../config.ts'
import type { Token } from '../market/store.ts'
import { LABEL, pageOf, pagePrice, paidBy } from '../page/pages.ts'
import { whyNot } from '../page/calls.ts'
import { burnByTx, priceOf, type BurnReader } from '../burn/indexer.ts'
import { draft, kindOf, prepare } from '../burn/quote.ts'
import { fromChain, payChains } from '../burn/relay.ts'
import type { KindName } from '../burn/ids.ts'
import { rpcFor } from '../chain/rpc.ts'
import { db } from '../db.ts'
import { Refused, walletFor } from '../auth/messages.ts'
import { exact, now } from '../util/num.ts'
import { esc } from '../util/text.ts'
import { json, limits, readJson, route } from './http.ts'
import { html, shell } from './layout.ts'
import { cells, coin, dollars, glyph, nameOf, person, receipt, time } from './parts.ts'
import { pathOf } from './data.ts'
import { findToken } from './find.ts'
import { identity } from './token.ts'

/** Dollars of one OKB, from the reader of the chain the coin lives on. */
let native: () => number | null = () => null
let reader: BurnReader | null = null
export const setPay = (n: () => number | null, r: BurnReader | null) => { native = n; reader = r }
export const okbUsd = () => native()

/** The chains a payment can come from, the coin's own first. */
function fromSelect(): string {
  const own = chainById.get(config.coin.chain)!, others = payChains().map(id => chainById.get(id)!).filter(Boolean)
  return `<label class="pay__from">Pay with<select name="from"><option value="${own.id}">${own.native} on ${own.name}</option>${others.map(c => `<option value="${c.id}">${c.native} on ${c.name}</option>`).join('')}</select></label>`
}
const NEEDS = { question: () => config.prices.questionOkb, call: () => config.prices.callOkb }
const HEAD = { question: 'Ask the developer', call: 'Call this token' }

export function payPanel(t: Token, kind: 'question' | 'call'): string {
  const okb = NEEDS[kind](), usd = dollars(okb, native())
  const say = kind === 'question'
    ? `A question burns ${okb} OKB worth of ${coin()}${usd}. It is shown at once and stays, with or without an answer.`
    : `A call burns ${okb} OKB worth of ${coin()}${usd}. The price is saved at that block, measured after a day and after a week, and cannot be taken back.`
  if (!burnReady()) return html`<div class="pay pay--off"><h3>${HEAD[kind]}</h3><p>${say}</p><p>${coin()} has not been launched yet, so nothing can be burned today. <a href="/census">How it works</a></p></div>`
  const no = kind === 'call' ? whyNot(t, null) : null
  if (no) return html`<div class="pay pay--off"><h3>${HEAD[kind]}</h3><p>${esc(no)}</p></div>`
  return html`<form class="pay" data-burn="${kind}"><h3>${HEAD[kind]}</h3><p>${say}</p>${kind === 'question' ? `<label>Your question<textarea name="text" rows="2" maxlength="${config.ask.maxLength}" required placeholder="What do you want to know?"></textarea></label>` : ''}<div class="pay__row">${fromSelect()}<button class="btn btn--lamp" type="submit">${kind === 'question' ? 'Burn and ask' : 'Burn and call'}</button></div><div class="pay__look" hidden></div><p class="say" role="status"></p></form>`
}

route('GET', '/t/:chain/:address/unlock', 'page', async a => {
  const t = await findToken(a.params[0]!, a.params[1]!), p = pageOf(t.chain, t.address), parts = paidBy(t.chain, t.address), base = pathOf(t)
  const whole = p.contract ? priceOf(p.contract) || BigInt(p.price) : pagePrice(), paid = BigInt(p.okb), left = whole > paid ? whole - paid : 0n, leftText = exact(left, 18, 6)
  const max = parts.reduce((m, x) => (BigInt(x.okb) > m ? BigInt(x.okb) : m), 1n)
  const ready = burnReady()
  const status = p.on_at ? `${p.label ? LABEL[p.label] : 'Paid'}. The full page is on.` : parts.length ? `${exact(paid, 18, 4)} of ${exact(whole, 18, 4)} OKB burned.` : `${exact(whole, 18, 4)} OKB${dollars(exact(whole, 18, 4).replace(/,/g, ''), native())} switches it on.`
  return shell({
    title: `Turn on the full page of ${nameOf(t)} | Census`, path: base + '/unlock', card: `/card${base.slice(2)}.jpg`, scripts: ['sign', 'burn'],
    data: { token: { id: t.id, chain: chainById.get(t.chain)!.slug, chainId: t.chain, address: t.address, name: nameOf(t), symbol: t.symbol, solana: isSolana(t.chain), path: base } },
    body: html`<section class="page"><div class="wrap wrap--wide">${identity(t, 'Back to the token')}
  <div class="unlock"><figure class="fig pool pool--real"><div class="pool__top"><h1 class="h3">${p.on_at ? 'The full page is on' : 'Turn on the full page'}</h1><span class="pool__state">${glyph(!!p.on_at)}${p.on_at ? (p.label ? LABEL[p.label] : 'Paid') : parts.length ? 'Holders are paying' : 'Nothing paid yet'}</span></div>
    ${cells(paid, whole)}<p class="unlock__sum">${status}</p>
    ${parts.length ? `<ul class="pool__list">${parts.map(x => `<li><span>${person(x.payer)}${x.held ? '<em>held the token</em>' : ''}</span><small>${receipt(x.tx, 'Receipt')} ${time(x.ts)}</small><i><u style="width:${Number((BigInt(x.okb) * 1000n) / max) / 10}%"></u></i><b>${exact(BigInt(x.okb), 18, 4)} OKB</b></li>`).join('')}</ul>` : `<ul class="facts facts--in"><li>The logo, banner, text and links come on</li><li>Price, chart, trades and checks are free and stay as they are</li><li>One wallet can pay it all, or many can each add a part of at least ${config.prices.minPartOkb} OKB</li><li>Every part buys ${coin()} and burns it at once, in the same transaction</li></ul>`}</figure>
  <div class="fig unlock__pay">${p.on_at ? html`<h2 class="h3">Paid in full</h2><p>Nothing more can be burned for this page.</p><a class="btn btn--lamp" href="${base}">See the page</a><a class="btn btn--line" href="${base}/edit">Edit the page</a>` : !ready ? html`<h2 class="h3">How it works</h2><p>${coin()} has not been launched yet, so nothing can be burned today. This page explains what happens on the day it is.</p><a class="btn btn--lamp" href="/census">How burning works</a>` : html`
    <form class="pay" data-burn="page"><h2 class="h3">How much do you want to burn?</h2>
      <label class="opt"><input type="radio" name="how" value="all" checked><span><b>All that is missing</b><span>${leftText} OKB${dollars(leftText.replace(/,/g, ''), native())}. The page comes on with it.</span></span></label>
      <label class="opt"><input type="radio" name="how" value="part"><span><b>A part</b><span>Others add the rest. Your part burns now, even if nobody else pays.</span></span></label>
      <label class="pay__amount" hidden>OKB<input name="amount" inputmode="decimal" autocomplete="off" placeholder="${config.prices.minPartOkb}"></label>
      ${fromSelect()}<button class="btn btn--lamp" type="submit">Continue</button><div class="pay__look" hidden></div><p class="say" role="status"></p></form>
    <p class="mute">A burn cannot be taken back. Paying for a page does not give you the right to write on it: the developer does that, or the holders decide.</p>`}</div></div>
</div></section>`,
  })
})

// ---------------------------------------------------------------- what the panel asks for

const tokenOf = (d: any) => findToken(String(d.chain ?? ''), String(d.token ?? ''))
const word = (v: unknown, n = 200) => (typeof v === 'string' && v.length <= n ? v : undefined)

/** What a wallet needs to know to add a chain it has never seen. */
const forWallet = (id: number) => { const c = chainById.get(id)!; return isSolana(id) ? null : { id, name: c.name, coin: c.native, rpc: c.rpc.find(r => !process.env[`RPC_${c.slug.toUpperCase()}`] && r.url)?.url ?? null, explorer: c.explorer } }

/** Keeps the words, names the payer, and gives back the exact transaction after trying it. */
route('POST', '/burn/prepare', 'write', async a => {
  const d = await readJson(a), t = await tokenOf(d), kind: KindName = kindOf(d.kind)
  if (!burnReady()) throw new Refused(`${coin()} has not been launched yet, so nothing can be burned today.`, 409)
  const from = Number(d.from ?? config.coin.chain), payer = walletFor(String(d.payer ?? '').startsWith('0x') ? 1 : config.relay.solana, String(d.payer ?? ''))
  if (from !== config.coin.chain && !payChains().includes(from)) throw new Refused('Paying from that chain is not possible.')
  const ref = await draft(t, { kind, payer, payerChain: from, text: d.text, signature: word(d.signature, 400), time: Number(d.time) || undefined })
  if (from === config.coin.chain) {
    if (!payer.startsWith('0x')) throw new Refused('OKB on X Layer is paid from an EVM wallet.')
    return json({ ref, pay: await prepare(t, { kind, sender: payer, ref, amount: word(d.amount, 40) }), chain: forWallet(from) })
  }
  // Somebody else delivers it, so the order names the person, and it either goes through whole or not at all.
  if (!limits.take(a.who, 'relay', 10)) throw new Refused('Please wait a moment before the next try.', 429)
  const carrier = '0x' + 'c'.repeat(40), pay = await prepare(t, { kind, sender: carrier, ref, payer, exact: true, amount: word(d.amount, 40) })
  return json({ ref, pay, from: await fromChain(pay, from, payer), chain: forWallet(from) })
})

/** Has it arrived? Asked by the panel after the wallet has sent it. */
route('GET', '/burn/status', 'api', async a => {
  const ref = a.query.get('ref') ?? '', hash = a.query.get('tx') ?? ''
  if (!/^0x[0-9a-f]{64}$/.test(ref)) throw new Refused('That cannot be read.')
  const find = () => db.get<{ tx: string }>('SELECT tx FROM burns WHERE ref=? LIMIT 1', ref)
  let b = find()
  if (!b && /^0x[0-9a-fA-F]{64}$/.test(hash)) {
    const r = await rpcFor(chainById.get(config.coin.chain)!).call<any>('eth_getTransactionReceipt', [hash]).catch(() => null)
    if (r && r.status === '0x0') return json({ state: 'failed', text: 'The transaction did not go through, so nothing was burned. The price may have moved. Please try again.' })
  }
  if (!b && reader && limits.take('all', 'look', 60)) { await reader.step().catch(() => {}); b = find() }
  return json(b ? { state: 'done', tx: b.tx, burns: burnByTx(b.tx).length } : { state: 'waiting' })
})
void chainBySlug; void now
