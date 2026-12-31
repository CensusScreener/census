// Pieces that several pages share.
import { chainById, config } from '../config.ts'
import type { Token } from '../market/store.ts'
import { shown } from '../page/pages.ts'
import { ago, exact, percent, price, short, when } from '../util/num.ts'
import { esc } from '../util/text.ts'
import { asset } from './http.ts'
import { explorerAddress, explorerTx, pathOf, rowData, standing } from './data.ts'
import { html, ICON } from './layout.ts'

/** A token without a paid page shows one of thirty unlit windows, always the same one. */
export function windowOf(address: string): string {
  let h = 7
  for (const c of address) h = (h * 31 + c.charCodeAt(0)) >>> 0
  return asset(`tokens/t${String((h % 30) + 1).padStart(2, '0')}.jpg`)
}
export function pictureOf(t: Token): string {
  const logo = t.page ? shown(t)?.content.logo : null
  return logo ? `/img/${logo}` : windowOf(t.address)
}
export const pic = (t: Token, cls = 'tpic', size = 34) => `<img class="${cls}${t.page ? '' : ' unlit'}" src="${pictureOf(t)}" width="${size}" height="${size}" alt="" loading="lazy">`
export const glyph = (lit: boolean) => `<i class="glyph${lit ? ' lit' : ''}"></i>`
export const nameOf = (t: Token) => t.name || t.symbol || short(t.address)
export const chainName = (id: number) => chainById.get(id)?.name ?? 'another chain'

export const pct = (v: number | null, cls = '') => `<span class="${v === null || Math.abs(v) < 0.005 ? 'mute' : v < 0 ? 'dn' : 'up'}${cls ? ' ' + cls : ''}">${percent(v, true)}</span>`
export const time = (ts: number) => `<time datetime="${new Date(ts * 1000).toISOString()}" data-ts="${ts}" title="${when(ts)}">${ago(ts)}</time>`
export const wallet = (chain: number, a: string, name?: string) => `<a class="adr" href="${esc(explorerAddress(chain, a))}" target="_blank" rel="noopener noreferrer" title="${esc(a)}">${esc(name ?? short(a))}</a>`
/** Wallets that burned here have a page of their own. */
export const person = (a: string) => `<a class="adr" href="/callers/${esc(a)}" title="${esc(a)}">${short(a)}</a>`
export const tx = (chain: number, hash: string, name?: string) => `<a class="adr" href="${esc(explorerTx(chain, hash))}" target="_blank" rel="noopener noreferrer">${esc(name ?? short(hash))}</a>`
export const receipt = (hash: string, name?: string) => `<a class="adr" href="/burns/${esc(hash)}">${esc(name ?? short(hash))}</a>`

export function spark(points: string | null, change: number | null, w = 112, h = 34): string {
  if (!points) return `<svg class="spark" viewBox="0 0 ${w} ${h}" aria-hidden="true"><path class="flat" d="M0 ${h / 2}H${w}"/></svg>`
  const p = points.replace('~', '').split(',').map(Number), d = p.map((v, i) => `${i ? 'L' : 'M'}${((i * w) / (p.length - 1)).toFixed(1)} ${(h - 3 - (v / 99) * (h - 6)).toFixed(1)}`).join('')
  return `<svg class="spark ${(change ?? 0) < 0 ? 'is-dn' : 'is-up'}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true"><path d="${d}"/></svg>`
}
const age = (ts: number | null) => (ts ? ago(ts).replace(' ago', '') : '')

export type Shape = 'normal' | 'new' | 'curve'
const COLS: Record<Shape, [string, string][]> = {
  normal: [['Price', 'price'], ['1 hour', '1h'], ['24 hours', '24h'], ['Volume', 'volume'], ['Liquidity', 'liquidity'], ['Market cap', 'cap'], ['Holders', 'holders']],
  new: [['Price', 'price'], ['1 hour', '1h'], ['Age', 'age'], ['Volume', 'volume'], ['Liquidity', 'liquidity'], ['Market cap', 'cap'], ['Holders', 'holders']],
  curve: [['Price', 'price'], ['1 hour', '1h'], ['Curve filled', 'progress'], ['Volume', 'volume'], ['Liquidity', 'liquidity'], ['Market cap', 'cap'], ['Holders', 'holders']],
}
const CLS = ['price', 'c-1h', 'c-24', 'c-vol', 'c-liq', 'c-mc', 'c-ho']
/** `sortLink` turns the column names into links. */
export function boardHead(shape: Shape, sortLink?: (key: string) => { href: string; on: boolean; up: boolean }): string {
  return html`<div class="row row--h" role="row"><span class="n"></span><span>Token</span>${COLS[shape].map(([name, key], i) => {
    const s = sortLink?.(key)
    return `<span class="r ${CLS[i] === 'price' ? 'c-pr' : CLS[i]}">${s ? `<a href="${esc(s.href)}" rel="nofollow"${s.on ? ` class="on" aria-sort="${s.up ? 'ascending' : 'descending'}"` : ''}>${name}${s.on ? (s.up ? ' &uarr;' : ' &darr;') : ''}</a>` : name}</span>`
  }).join('')}<span class="pg">Page</span><span class="c-sp">Last 24 hours</span></div>`
}
export function row(t: Token, n: number | null, shape: Shape = 'normal'): string {
  const s = standing(t), d = rowData(t), third = shape === 'new' ? `<span class="r c-24"><span data-age="${t.created_at ?? ''}">${age(t.created_at)}</span></span>` : shape === 'curve' ? `<span class="r c-24 c-fill"><i><u style="width:${Math.max(1, Math.min(100, t.pad_progress ?? 0)).toFixed(1)}%"></u></i><b data-f="f">${percent(t.pad_progress ?? 0)}</b></span>` : `<span class="r c-24" data-f="d">${pct(t.ch24h)}</span>`
  return html`<a class="row" href="${pathOf(t)}" data-id="${t.id}" role="row"><span class="n">${n ?? ''}</span><span class="tk">${pic(t)}<span class="tk__t"><b>${esc(nameOf(t))}</b><small>${esc(t.symbol)}<span class="ch"> on ${chainName(t.chain)}</span></small></span></span>
<span class="r price" data-f="p">${d.p}</span><span class="r c-1h" data-f="h">${pct(t.ch1h)}</span>${third}<span class="r c-vol" data-f="v">${d.v}</span><span class="r c-liq" data-f="l">${d.l}</span><span class="r c-mc" data-f="c">${d.c}</span><span class="r c-ho" data-f="n">${d.n}</span><span class="pg">${glyph(s.lit)}${s.text}</span>${spark(t.spark, t.ch24h)}</a>`
}
export const searchBox = (q = '', big = false) => html`<form class="search${big ? ' search--big' : ''}" action="/search" role="search">${ICON.search}<input type="search" name="q" value="${esc(q)}" placeholder="Search a name, ticker or address" aria-label="Search a name, ticker or address" autocomplete="off" spellcheck="false" maxlength="100"></form>`

/** Twenty little windows that fill up with what has been paid. */
export function cells(paid: bigint, whole: bigint): string {
  const lit = whole > 0n ? Number((paid * 20n) / whole) : 0
  return `<div class="cells" role="img" aria-label="${exact(paid, 18, 4)} of ${exact(whole, 18, 4)} OKB paid">${Array.from({ length: 20 }, (_, i) => `<i${i < lit || (i === 0 && paid > 0n) ? ' class="lit"' : ''}></i>`).join('')}</div>`
}
export const mark = (m: string) => `<i class="mk mk--${m}"></i>`
export const dollars = (okb: string, native: number | null) => (native ? ` (about $${(Number(okb) * native).toLocaleString('en-US', { maximumFractionDigits: Number(okb) * native < 10 ? 2 : 0 })})` : '')
export const coin = () => '$' + config.coin.symbol
export { ago, esc, exact, html, percent, price, short, when }
