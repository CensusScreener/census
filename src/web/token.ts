// The token page: what it is, what it trades at, what was checked, who runs it, and what people said about it.
import { burnReady, chainById, config, isSolana } from '../config.ts'
import { db } from '../db.ts'
import { sameTicker } from '../market/lists.ts'
import { poolById, type Token } from '../market/store.ts'
import { LABEL, contentRows, ownWallets, pageOf, paidBy, pagePrice, shown, type Page } from '../page/pages.ts'
import { roundOf } from '../page/takeover.ts'
import { historyOf } from '../page/history.ts'
import { questions, type Question } from '../page/ask.ts'
import { callsOn, standNow, type Call } from '../page/calls.ts'
import { devMoves, devOf, devWallets, type Move } from '../token/dev.ts'
import { checksFor, saved, type Checks } from '../token/checks.ts'
import { devFresh } from '../token/devscan.ts'
import { biggest } from '../token/ledger.ts'
import { priceOf } from '../burn/indexer.ts'
import { fetchTrades } from '../source/gecko.ts'
import { amount, bps, count, exact, money, now, percent, price, short, span, units, when } from '../util/num.ts'
import { esc } from '../util/text.ts'
import { json, route } from './http.ts'
import { burnHref, html, ICON, outside, shell } from './layout.ts'
import { ago, cells, chainName, coin, glyph, mark, nameOf, pct, person, pic, receipt, time, tx, wallet, windowOf } from './parts.ts'
import { explorerAddress, pathOf, rowData, standing, tradeData } from './data.ts'
import { findToken } from './find.ts'
import { payPanel } from './pay.ts'
import { guardOf } from '../key/second.ts'

const PADS: Record<string, string> = { flap: 'Flap', xeno: 'Xeno', pump: 'Pump.fun' }
export function tradeHref(t: Token): string {
  const c = chainById.get(t.chain)!
  if (t.pad_state === 'curve' && t.pad === 'flap') return `https://flap.sh/${c.slug}/${t.address}`
  if (t.pad_state === 'curve' && t.pad === 'pump') return `https://pump.fun/coin/${t.address}`
  return c.trade + t.address
}
const host = (u: string) => new URL(u).host.replace(/^(www|app)\./, '')

export function identity(t: Token, back?: string): string {
  return html`<header class="tok">${pic(t, 'tok__pic', 84)}<div class="tok__n"><h1>${esc(nameOf(t))}</h1>
  <p><span>${esc(t.symbol)} on ${chainName(t.chain)}</span><button class="copy" type="button" data-copy="${t.address}">${ICON.copy}<span class="adr">${short(t.address)}</span></button>${back ? `<a href="${pathOf(t)}">${back}</a>` : ''}</p></div></header>`
}

/** One line under who runs the page, when that wallet has a second key. */
export function guarded(t: Token): string {
  const k = guardOf(t)
  if (!k) return ''
  return k.lost_at
    ? `<p class="runs is-vote">${ICON.key}<span><b>The second key was reported lost.</b> It is removed in ${span(Math.max(60, k.lost_at - now()))}, unless the key says stop.</span><a href="/keys/${k.wallet}">What that means</a></p>`
    : `<p class="runs is-key">${ICON.key}<span><b>Second key on.</b> Changes here are signed with a quantum-safe key and checked on X Layer.</span><a href="/keys/${k.wallet}">See the proof</a></p>`
}
function runs(t: Token, p: Page): string {
  const s = standing(t), d = devOf(t.id), r = roundOf(t.chain, t.address), base = pathOf(t)
  if (p.run_by === 'holder') return `<p class="runs is-lit">${glyph(true)}<span><b>Run by holders.</b> ${wallet(t.chain, p.runner!)} was chosen by vote.</span><a href="${base}/vote">Who ran it before</a></p>`
  if (r?.state === 'open') return `<p class="runs is-vote">${glyph(false)}<span><b>The developer sold everything.</b> Holders vote on who runs this page, ${left(r.closes)} left.</span><a href="${base}/vote">Go to the vote</a></p>`
  if (p.released_at) return `<p class="runs">${glyph(false)}<span><b>Nobody runs this page.</b> Its developer sold everything ${ago(p.released_at)}.</span><a href="${base}/vote">What happened</a></p>`
  if (d?.state === 'sold') return `<p class="runs">${glyph(false)}<span><b>The developer sold everything</b>${d.since ? ' ' + ago(d.since) : ''}. The holders can take over this page.</span><a href="${base}/vote">How that works</a></p>`
  if (t.page) return `<p class="runs is-lit">${glyph(true)}<span><b>${s.text}.</b> ${d?.creator ? `Run by the developer's wallet ${wallet(t.chain, d.creator)}` : 'The developer has not shown up yet'}.</span><a href="${base}/vote">History</a></p>`
  return ''
}
export const left = (ts: number) => span(Math.max(60, ts - now()))

function about(t: Token): string {
  const s = shown(t)
  if (!s) return ''
  const c = s.content, by = s.row.role === 'launch' ? 'Text and links from its launch' : s.row.role === 'payer' ? 'Proposed by a payer and accepted by holders' : s.row.role === 'runner' ? 'Written by the runner' : 'Written by the developer'
  return html`<div class="about">${c.text ? `<p>${esc(c.text).replace(/\n/g, '<br>')}</p>` : ''}<div class="about__l">${c.links.map(l => l.hidden ? `<span class="chip chip--off">${esc(l.kind)} hidden after reports</span>` : `<a class="chip" href="${esc(l.url)}" target="_blank" rel="noopener noreferrer nofollow ugc" title="${esc(l.url)}">${esc(l.kind)} <small>${esc(l.host)}</small></a>`).join('')}<small class="by">${by}, ${ago(s.row.at)}</small><button type="button" class="quiet" data-open="report">Report</button></div></div>`
}

function stats(t: Token): string {
  const d = rowData(t), made = t.created_at
  const cell = (name: string, v: string, f = '') => `<div><dt>${name}</dt><dd${f ? ` data-f="${f}"` : ''}>${v}</dd></div>`
  return html`<dl class="stats">${cell('Market cap', d.c, 'c')}${cell('Liquidity', d.l, 'l')}${cell('Volume, 24 hours', d.v, 'v')}${cell('Holders', d.n, 'n')}${cell('Trades, 24 hours', `<span data-f="tb">${count(t.buys24h)}</span> <small>buys</small> <span data-f="ts">${count(t.sells24h)}</span> <small>sells</small>`)}${cell(made ? 'Made' : 'First seen', time(made ?? t.seen_at))}</dl>`
}

const LOADING: Checks = { at: 0, top: [], list: ['Can it be sold', 'Tax', 'Liquidity locked', 'The developer', 'Biggest holders', 'The contract'].map((title, i) => ({ id: String(i), title, mark: 'none', text: 'Reading the chain.' })) }
export function checksList(c: Checks): string {
  return html`<ul class="ck">${c.list.map(x => `<li>${mark(x.mark)}<div><b>${x.title}</b><span>${esc(x.text)}</span>${x.more ? `<small>${esc(x.more)}</small>` : ''}${x.id === 'holders' && c.top.length ? `<div class="hold">${c.top.slice(0, 10).map(h => `<u style="width:${Math.max(0.6, Math.min(60, h.share)).toFixed(2)}%" title="${short(h.wallet)} ${percent(h.share)}"></u>`).join('')}<u></u></div>` : ''}</div></li>`).join('')}</ul><p class="ck__at">${c.at ? `Read ${time(c.at)}. A check says what was found, not that a token is good.` : 'This takes a few seconds.'}</p>`
}

function pagePanel(t: Token, p: Page): string {
  const parts = paidBy(t.chain, t.address), base = pathOf(t), whole = p.contract ? BigInt(p.price) || pagePrice() : pagePrice(), paid = BigInt(p.okb)
  const who = parts.slice(-4).reverse().map(x => `<li>${person(x.payer)}<small>${receipt(x.tx, 'Receipt')}</small><b>${exact(BigInt(x.okb), 18, 4)} OKB</b></li>`).join('')
  if (p.on_at) return html`<section class="fig side"><h2>${glyph(true)}${p.label ? LABEL[p.label] : 'Paid'}</h2><p>The full page is on since ${when(p.on_at).split(',')[0]}. ${parts.length === 1 ? 'One wallet' : count(parts.length) + ' parts'} paid for it.</p><ul class="payers">${who}</ul>${parts.length > 4 ? `<a class="more" href="${base}/unlock">All ${parts.length} parts</a>` : ''}<a class="btn btn--line btn--sm wide" href="${base}/edit">Edit this page</a></section>`
  if (paid > 0n) return html`<section class="fig side"><h2>Holders are paying</h2>${cells(paid, whole)}<p>${exact(paid, 18, 4)} of ${exact(whole, 18, 4)} OKB burned so far. When it is full, the logo, banner, text and links come on.</p><ul class="payers">${who}</ul><a class="btn btn--lamp btn--sm wide" href="${burnHref(base + '/unlock')}">Add a part</a></section>`
  return html`<section class="fig side"><h2>${glyph(false)}Basic page</h2><p>This page has no logo, banner, text or links yet. They come on when ${config.prices.pageOkb} OKB worth of ${coin()} is burned for them, by one wallet or by many.</p><a class="btn btn--lamp btn--sm wide" href="${burnHref(base + '/unlock')}">Turn on the full page</a></section>`
}

export const MOVE: Record<Move['kind'], string> = { sold: 'Sold', burned: 'Burned', moved: 'Moved to a wallet', contract: 'Put into a contract', given: 'Gave away', open: 'Moved' }
function devPanel(t: Token): string {
  const d = devOf(t.id)
  if (!d?.creator) return ''
  const supply = BigInt(t.supply), share = (v: string) => percent(supply > 0n ? bps(BigInt(v), supply) / 100 : 0), moves = devMoves(t.id, 5), wallets = devWallets(t.id)
  return html`<section class="fig side"><h2>The developer</h2><ul class="kv"><li><span>Wallet</span>${wallet(t.chain, d.creator)}</li><li><span>Holds now</span><b>${share(d.held)}</b></li><li><span>Held at most</span><b>${d.whole ? share(d.peak) : BigInt(d.peak) > 0n ? 'over ' + share(d.peak) : 'n/a'}</b></li><li><span>Sold</span><b>${share(d.sold)}</b></li>${wallets.length > 1 ? `<li><span>Counted with it</span><b>${wallets.length - 1} more ${wallets.length === 2 ? 'wallet' : 'wallets'}</b></li>` : ''}</ul>${moves.length ? `<ul class="moves">${moves.map(m => `<li><span>${MOVE[m.kind]} ${amount(units(BigInt(m.amount), t.decimals))}</span>${m.ts ? time(m.ts) : ''}${tx(t.chain, m.tx, 'Proof')}</li>`).join('')}</ul>` : ''}</section>`
}

/** The chart as the page and the frame for other websites both show it. */
export const chartFigure = () => html`<figure class="fig chart" id="chart"><div class="chart__bar"><div class="steps" role="group" aria-label="Time per candle"><button type="button" data-step="60">1m</button><button type="button" data-step="300" class="on">5m</button><button type="button" data-step="900">15m</button><button type="button" data-step="3600">1h</button><button type="button" data-step="14400">4h</button><button type="button" data-step="86400">1d</button></div><div class="steps steps--v"><button type="button" data-show="price" class="on">Price</button><button type="button" data-show="cap">Market cap</button></div></div><div class="chart__in"><p class="chart__read" aria-live="off"></p><canvas aria-label="Price chart"></canvas><p class="chart__none" hidden></p></div></figure>`
/** What the scripts of a page know about its token. */
export const chartToken = (t: Token) => ({ id: t.id, chain: chainById.get(t.chain)!.slug, chainId: t.chain, address: t.address, name: nameOf(t), symbol: t.symbol, solana: isSolana(t.chain), price: t.price, cap: t.mcap, path: pathOf(t), api: t.source === 'api', created: t.created_at, ...listed(t) })

// ---------------------------------------------------------------- the lists under the chart

export const tradeRow = (r: ReturnType<typeof tradeData>, sym: string) => `<li class="${r.buy ? 'is-buy' : 'is-sell'}"><time data-ts="${r.ts}">${ago(r.ts)}</time><b>${r.buy ? 'Buy' : 'Sell'}</b><span class="r">${r.usd}</span><span class="r c-am">${r.amount} ${sym}</span><span class="r c-pr">${r.price}</span><a class="r adr" href="${esc(r.tx)}" target="_blank" rel="noopener noreferrer">${r.wallet || 'Open'}</a></li>`
function trades(t: Token): string {
  const rows = db.all('SELECT * FROM trades WHERE token=? ORDER BY block DESC, idx DESC LIMIT 50', t.id).map(tradeData)
  return html`<ul class="trades" id="tradelist" data-sym="${esc(t.symbol)}"><li class="h"><span>Time</span><span></span><span class="r">Value</span><span class="r c-am">Amount</span><span class="r c-pr">Price</span><span class="r">Wallet</span></li>${rows.map(r => tradeRow(r, esc(t.symbol))).join('')}</ul>${rows.length ? '' : `<p class="none" id="notrades">${t.source === 'api' ? 'Getting the last trades.' : 'No trades in the time we have read so far.'}</p>`}`
}
function holders(t: Token): string {
  const supply = BigInt(t.supply) - BigInt(t.gone), c = saved(t)
  const own = new Set(ownWallets(t).concat(devWallets(t.id)))
  const list = t.ledger && supply > 0n ? biggest(t, 50).map(h => ({ w: h.wallet, s: bps(h.amount, supply) / 100, a: amount(units(h.amount, t.decimals)) })) : (c?.top ?? []).map(h => ({ w: h.wallet, s: h.share, a: '' }))
  if (!list.length) return `<p class="none">${t.holders ? `${count(t.holders)} wallets hold this token. ` : ''}The list of the biggest ones is not counted for this token. <a href="${esc(explorerAddress(t.chain, t.address))}" target="_blank" rel="noopener noreferrer">Look at the explorer</a></p>`
  const top = Math.max(...list.map(x => x.s), 0.01)
  return html`<ol class="holders">${list.map((h, i) => `<li><span class="n">${i + 1}</span><span class="who">${wallet(t.chain, h.w)}${own.has(h.w) ? '<em>Developer</em>' : ''}</span><i><u style="width:${((h.s / top) * 100).toFixed(1)}%"></u></i><span class="r c-am">${h.a}</span><b class="r">${percent(h.s)}</b></li>`).join('')}</ol><p class="src">Pools, launch contracts and burn wallets are left out.</p>`
}
export function questionItem(t: Token, q: Question): string {
  if (q.removed) return `<li class="q" id="q${q.id}"><p class="q__none">${glyph(false)}A question was taken down: ${esc(q.removed)}. The burn stays on record. ${receipt(q.tx, 'Receipt')}</p></li>`
  return html`<li class="q" id="q${q.id}"><div class="q__m"><span>Asked by ${person(q.asker)} ${time(q.at)}</span>${receipt(q.tx, 'Burn receipt')}</div><p class="q__t">${esc(q.body)}</p>${q.answer ? `<div class="q__a">${esc(q.answer).replace(/\n/g, '<br>')}<small>${glyph(true)}Signed by the ${q.answer_role === 'runner' ? 'runner' : "developer's wallet"} ${wallet(t.chain, q.answer_by!)} ${time(q.answered_at!)} <a href="/proof/${q.id}">Signature</a></small></div>` : `<p class="q__none">${glyph(false)}No answer yet.<button type="button" class="quiet" data-answer="${q.id}" data-question="${esc(q.body)}">Answer</button></p>`}</li>`
}
function asked(t: Token): string {
  const list = questions(t.chain, t.address, 100), done = list.filter(q => q.answer).length
  return html`${payPanel(t, 'question')}${list.length ? `<p class="count">${done} of ${list.length} answered</p><ul class="qs">${list.map(q => questionItem(t, q)).join('')}</ul>` : '<p class="none">Nobody has asked anything yet. A question stays here until it is answered, and after that too.</p>'}`
}
export function callItem(c: Call, t: Token | undefined, withToken = false): string {
  const live = c.result ?? standNow(c, t), what = c.void ? 'Does not count' : c.result !== null ? 'Result' : 'Now'
  return html`<li><span class="who">${withToken && t ? `<a href="${pathOf(t)}">${pic(t, 'tpic', 30)}<b>${esc(nameOf(t))}</b></a>` : person(c.caller)}${withToken ? person(c.caller) : ''}</span><small>${time(c.at)} at ${price(c.entry)}</small><span class="r"><small>${what}</small>${c.void ? `<b class="mute" title="${esc(c.void)}">${pct(live)}</b>` : `<b>${pct(live)}</b>`}</span>${receipt(c.tx, 'Receipt')}</li>`
}
function called(t: Token): string {
  const list = callsOn(t.chain, t.address)
  return html`${payPanel(t, 'call')}${list.length ? `<ul class="callrows">${list.map(c => callItem(c, t)).join('')}</ul>` : '<p class="none">Nobody has called this token yet.</p>'}`
}
export function historyList(t: Token): string {
  const lines = historyOf(t.chain, t.address, 100), versions = contentRows(t.chain, t.address)
  if (!lines.length) return `<p class="none">Nothing has happened on this page yet. Payments, changes, votes and takeovers are written down here and stay.</p>`
  return html`<ol class="hist">${lines.map(l => `<li><time datetime="${new Date(l.ts * 1000).toISOString()}">${when(l.ts)}</time><p>${esc(l.text)}${l.tx ? ' ' + (l.kind === 'part' || l.kind === 'paid' ? receipt(l.tx, 'Receipt') : tx(t.chain, l.tx, 'Proof')) : ''}</p></li>`).join('')}</ol>${versions.length ? `<a class="more" href="${pathOf(t)}/versions">All versions of this page</a>` : ''}`
}

route('GET', '/t/:chain/:address', 'page', async a => {
  const t = await findToken(a.params[0]!, a.params[1]!), p = pageOf(t.chain, t.address), s = shown(t), c = chainById.get(t.chain)!, base = pathOf(t), same = sameTicker(t), trade = tradeHref(t)
  const counts = db.get<{ q: number; c: number }>('SELECT (SELECT count(*) FROM questions WHERE chain=? AND token=?) q,(SELECT count(*) FROM calls WHERE chain=? AND token=?) c', t.chain, t.address, t.chain, t.address)!
  const tabs: [string, string, string][] = [['trades', 'Trades', trades(t)], ['holders', 'Holders', holders(t)], ['questions', `Questions${counts.q ? ` ${counts.q}` : ''}`, asked(t)], ['calls', `Calls${counts.c ? ` ${counts.c}` : ''}`, called(t)], ['history', 'History', historyList(t)]]
  const name = nameOf(t)
  return shell({
    title: `${name} (${t.symbol}) ${price(t.price)} on ${c.name} | Census`, path: base, card: `/card${base.slice(2)}.jpg`,
    about: `${name} on ${c.name}: price ${price(t.price)}, market cap ${money(t.mcap)}, liquidity ${money(t.liquidity)}, ${t.holders ? count(t.holders) + ' holders, ' : ''}checks, and who runs its page.`,
    scripts: ['chart', 'token', 'sign', 'burn'],
    data: { token: chartToken(t) },
    body: html`${s?.content.banner ? `<div class="banner"><img src="/img/${s.content.banner}" alt=""></div>` : ''}
<section class="page page--token${s?.content.banner ? ' has-banner' : ''}"><div class="wrap wrap--wide">
  <header class="tok">${pic(t, 'tok__pic', 84)}
    <div class="tok__n"><h1>${esc(name)}</h1><p><span>${esc(t.symbol)} on <a href="/board?chain=${c.slug}">${c.name}</a></span><button class="copy" type="button" data-copy="${t.address}">${ICON.copy}<span class="adr">${short(t.address)}</span></button><a class="ext" href="${esc(explorerAddress(t.chain, t.address))}" target="_blank" rel="noopener noreferrer">Explorer</a>${t.pad ? `<span class="from">Launched on ${PADS[t.pad] ?? t.pad}</span>` : ''}</p></div>
    <div class="tok__p"><b data-f="p">${price(t.price)}</b><span><small>1h</small><em data-f="h">${pct(t.ch1h)}</em><small>24h</small><em data-f="d">${pct(t.ch24h)}</em></span></div>
    <div class="tok__a"><button class="btn btn--line btn--sm" type="button" data-watch="${c.slug}:${t.address}" aria-pressed="false">${ICON.star}<span>Watch</span></button><button class="btn btn--line btn--sm" type="button" data-open="alert">${ICON.bell}<span>Alert</span></button><button class="btn btn--line btn--sm" type="button" data-share>${ICON.share}<span>Share</span></button><a class="btn btn--lamp btn--sm" href="${esc(trade)}"${outside(trade)} title="Opens ${host(trade)}">Trade</a></div>
  </header>
  ${runs(t, p)}${guarded(t)}${about(t)}
  ${same ? `<p class="same">${same === 1 ? 'One other token' : `${count(same)} other tokens`} on ${c.name} ${same === 1 ? 'uses' : 'use'} the ticker ${esc(t.symbol)}. <a href="/search?q=${encodeURIComponent(t.symbol)}&amp;chain=${c.slug}">Compare them</a></p>` : ''}
  ${stats(t)}
  ${t.pad_state === 'curve' ? `<div class="curve"><span>On ${PADS[t.pad ?? ''] ?? 'its'} curve, <b data-f="f">${percent(t.pad_progress ?? 0)}</b> filled</span><i><u style="width:${Math.max(0.5, Math.min(100, t.pad_progress ?? 0)).toFixed(1)}%"></u></i><small>When it is full, it moves to a DEX.</small></div>` : ''}
  <div class="cols"><div class="cols__main">
    ${chartFigure()}
    <p class="src own">Is this your token? <a href="/embed?token=${c.slug}:${t.address}">Put this live chart on your own website</a></p>
    <section class="fig tabs" id="tabs"><nav class="tabs__n">${tabs.map(([id, n], i) => `<a href="#${id}"${i ? '' : ' class="on"'} data-tab="${id}">${n}</a>`).join('')}</nav>${tabs.map(([id, n, body], i) => `<div class="tab" id="${id}"${i ? '' : ' data-first'}><h2 class="vh">${n}</h2>${body}</div>`).join('')}</section>
  </div>
  <aside class="cols__side"><section class="fig side" id="checks"><h2>Checks</h2><div id="ck">${checksList(saved(t) ?? LOADING)}</div></section>${pagePanel(t, p)}<div id="dev">${devPanel(t)}</div></aside></div>
</div></section>${dialogs(t)}`,
  })
})

function dialogs(t: Token): string {
  return html`<dialog id="alert"><form method="dialog"><h2>Tell me when ${esc(t.symbol || 'it')} reaches a price</h2><p>Alerts live in this browser and work while Census is open in a tab.</p><label>Price in dollars<input name="price" inputmode="decimal" autocomplete="off" placeholder="${t.price ? esc(String(Number(t.price.toPrecision(4)))) : '0.01'}"></label><p class="say" role="status"></p><div class="act"><button class="btn btn--line btn--sm" value="no">Close</button><button class="btn btn--lamp btn--sm" value="set">Set alert</button></div><ul class="alerts"></ul></form></dialog>
<dialog id="report"><form method="dialog" data-sign="report"><h2>Report something on this page</h2><p>Holders of the token, and wallets that have burned here, can report. Three reports hide a picture or a link for a while. The numbers, the checks and the history always stay.</p><label>What<select name="target">${reportable(t)}</select></label><label>Why<select name="reason"><option value="stolen">The picture belongs to somebody else</option><option value="scam">The link leads to a trap</option><option value="false">It pretends to be another project</option><option value="nude">Nudity or worse</option><option value="abuse">It insults or threatens people</option></select></label><label>In your words, if you like<textarea name="words" maxlength="200" rows="2"></textarea></label><p class="say" role="status"></p><div class="act"><button class="btn btn--line btn--sm" value="no">Close</button><button class="btn btn--lamp btn--sm" value="yes">Sign and report</button></div></form></dialog>
<dialog id="answer"><form method="dialog" data-sign="answer"><h2>Answer this question</h2><blockquote></blockquote><p>Only the developer's wallet, or the runner the holders chose, can answer. The answer is signed and shown with the wallet that signed it.</p><label>Answer<textarea name="text" maxlength="${config.ask.maxAnswerLength}" rows="5"></textarea></label><p class="say" role="status"></p><div class="act"><button class="btn btn--line btn--sm" value="no">Close</button><button class="btn btn--lamp btn--sm" value="yes">Sign and answer</button></div></form></dialog>`
}
function reportable(t: Token): string {
  const c = shown(t)?.content, o: [string, string][] = []
  if (c?.logo) o.push(['logo|' + c.logo, 'The logo'])
  if (c?.banner) o.push(['banner|' + c.banner, 'The banner'])
  for (const l of c?.links ?? []) if (!l.hidden) o.push(['link|' + l.url, `The link to ${l.host}`])
  for (const q of questions(t.chain, t.address, 20)) if (!q.removed) o.push(['question|' + q.id, `The question "${[...q.body].slice(0, 40).join('')}"`])
  return o.map(([v, n]) => `<option value="${esc(v)}">${esc(n)}</option>`).join('')
}

/** Where the browser can ask for the chart itself, for tokens Census only knows from the lists. Solana charts come over our own server. */
function listed(t: Token) { const p = t.source === 'api' && !isSolana(t.chain) && t.pool ? poolById(t.pool) : undefined; return p && /^0x[0-9a-f]{40,64}$/.test(p.key) ? { list: chainById.get(t.chain)!.gecko, pool: p.key } : {} }

/** The slow parts, asked for by the page when it is open: fresh checks and the developer's record. */
route('GET', '/part/checks/:chain/:address', 'api', async a => {
  const t = await findToken(a.params[0]!, a.params[1]!)
  // The developer's record of an old token takes longer than the rest. What is there is shown, and the page asks again.
  const dev = devFresh(t).then(() => true, () => true)
  const c = await checksFor(t), whole = await Promise.race([dev, new Promise<boolean>(r => setTimeout(r, 1500, false))])
  return json({ soon: !!c.soon || !whole, checks: checksList({ ...c, list: saved(t)?.list ?? c.list }), dev: devPanel(t), holders: holders(t), n: count(t.holders), runs: runs(t, pageOf(t.chain, t.address)) })
})

/** The last trades of a token that is not counted by ourselves, fetched when somebody looks. */
route('GET', '/part/trades/:chain/:address', 'api', async a => {
  const t = await findToken(a.params[0]!, a.params[1]!)
  if (t.source === 'api') await fetchTrades(t).catch(() => {})
  return json({ trades: trades(t) })
})

/** The whole signed text and the signature under an answer, so anybody can check it with any tool. */
route('GET', '/proof/:id', 'page', a => {
  const q = db.get<Question>('SELECT * FROM questions WHERE id=?', Number(a.params[0]) || 0)
  if (!q?.answer) return shell({ title: 'Not found | Census', path: '/proof', quiet: true, body: '<section class="page"><div class="wrap wrap--text"><h1>There is no signed answer here.</h1></div></section>' })
  const c = chainById.get(q.chain)!
  return shell({ title: 'A signed answer | Census', path: `/proof/${q.id}`, quiet: true, body: html`<section class="page"><div class="wrap wrap--text"><header class="page__h"><h1>A signed answer</h1><p>This is the exact text the wallet signed, and its signature. Any tool that checks wallet signatures gives the same result.</p></header><section class="fig side"><h2>Signed text</h2><pre>${esc(q.answer_message)}</pre><h2>Signature</h2><pre>${esc(q.answer_sig)}</pre><ul class="kv"><li><span>Wallet</span>${wallet(q.chain, q.answer_by!)}</li><li><span>Signed</span><b>${when(q.answered_at!)}</b></li></ul><a class="btn btn--line btn--sm" href="/t/${c.slug}/${q.token}#q${q.id}">Back to the question</a></section></div></section>` })
})

/** Every version a page ever had. */
route('GET', '/t/:chain/:address/versions', 'page', async a => {
  const t = await findToken(a.params[0]!, a.params[1]!), rows = contentRows(t.chain, t.address), c = chainById.get(t.chain)!
  const state = { live: 'Shown now', old: 'Shown before', open: 'Proposed, being voted on', refused: 'Proposed, refused by holders', over: 'Proposed, not decided' }
  return shell({ title: `All versions of ${nameOf(t)} | Census`, path: `/t/${c.slug}/${t.address}/versions`, quiet: true, body: html`<section class="page"><div class="wrap wrap--text">${identity(t, 'Back to the token')}<header class="page__h"><h1 class="h2">Every version of this page</h1></header>${rows.length ? rows.map(r => { const d = JSON.parse(r.data); return `<section class="fig side version"><h2>${glyph(r.state === 'live')}${state[r.state]}</h2><p class="mute">${when(r.at)}, by ${r.by ? wallet(t.chain, r.by) : 'the launch record'}</p>${d.text ? `<p>${esc(d.text).replace(/\n/g, '<br>')}</p>` : ''}${d.links?.length ? `<ul class="plain">${d.links.map((l: any) => `<li>${esc(l.kind)}: ${esc(l.url)}</li>`).join('')}</ul>` : ''}${d.logo || d.banner ? `<p class="mute">${[d.logo && 'Logo ' + d.logo.slice(0, 16), d.banner && 'Banner ' + d.banner.slice(0, 16)].filter(Boolean).join(', ')}</p>` : ''}</section>` }).join('') : '<p class="none">Nobody has written on this page yet.</p>'}</div></section>` })
})
void burnReady; void priceOf; void windowOf
