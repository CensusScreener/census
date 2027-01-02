// What leaves the server as JSON, in one place, for the pages and for the public API.
import { chainById, config } from '../config.ts'
import { db } from '../db.ts'
import type { Token } from '../market/store.ts'
import { count, exact, money, percent, price, units, amount, short } from '../util/num.ts'
import { pageOf } from '../page/pages.ts'
import { roundOf } from '../page/takeover.ts'
import type { Burn } from '../burn/indexer.ts'
import { guardOf } from '../key/second.ts'

export const pathOf = (t: { chain: number; address: string }) => `/t/${chainById.get(t.chain)!.slug}/${t.address}`
export const tokenPath = (chain: number, address: string) => pathOf({ chain, address })
export const explorerTx = (chain: number, tx: string) => { const c = chainById.get(chain)!; return c.explorer + c.explorerTx + tx }
export const explorerAddress = (chain: number, a: string) => { const c = chainById.get(chain)!; return c.explorer + c.explorerAddress + a }

/** Who runs the page, in the words the board uses. `lit` is the little window beside it. */
export function standing(t: Token): { text: string; lit: boolean } {
  if (!t.page) return { text: 'Basic page', lit: false }
  const p = pageOf(t.chain, t.address)
  if (p.run_by === 'holder') return { text: 'Run by holders', lit: true }
  if (p.released_at) return { text: roundOf(t.chain, t.address)?.state === 'open' ? 'Holders vote' : 'Nobody runs it', lit: false }
  return { text: p.label === 'dev' ? 'Dev paid' : p.label === 'holders' ? 'Holders paid' : 'Community paid', lit: true }
}
const tone = (n: number | null) => (n === null || Math.abs(n) < 0.005 ? '' : n < 0 ? 'dn' : 'up')

/** The numbers of a row that move, already written out. The page puts them where they belong. */
export function rowData(t: Token) {
  return {
    id: t.id, p: price(t.price), raw: t.price, h: [percent(t.ch1h, true), tone(t.ch1h)], d: [percent(t.ch24h, true), tone(t.ch24h)], m: [percent(t.ch5m, true), tone(t.ch5m)], s: [percent(t.ch6h, true), tone(t.ch6h)],
    v: money(t.vol24h), l: money(t.liquidity), c: money(t.mcap), n: count(t.holders), f: t.pad_state === 'curve' ? t.pad_progress : null, at: t.last_trade, tb: t.buys24h, ts: t.sells24h, tw: t.traders24h,
  }
}
/** Purchases made by the burn contract itself are named as what they are. */
const ours = new Set(config.coin.burners.map(b => b.address))
export function tradeData(r: any) {
  const c = chainById.get(tokenChain(r.token)!)!
  return { ts: r.ts, buy: !!r.buy, usd: money(r.usd), amount: amount(units(BigInt(r.amount), decimalsOf(r.token))), price: price(r.price), raw: r.price, value: r.usd, wallet: r.wallet ? (ours.has(r.wallet) ? 'A burn here' : short(r.wallet)) : '', w: r.wallet, tx: c.explorer + c.explorerTx + r.tx }
}
const meta = new Map<number, { chain: number; decimals: number }>()
function about(id: number) { let m = meta.get(id); if (!m) { m = db.get('SELECT chain,decimals FROM tokens WHERE id=?', id)!; if (meta.size > 5000) meta.clear(); meta.set(id, m!) } return m! }
const tokenChain = (id: number) => about(id).chain
const decimalsOf = (id: number) => about(id).decimals

/** A token in the public API. Exact amounts are text. */
export function apiToken(t: Token) {
  const c = chainById.get(t.chain)!, s = standing(t)
  return {
    id: t.id, chain: c.slug, chain_id: c.id, address: t.address, name: t.name, symbol: t.symbol, decimals: t.decimals, supply: t.supply, burned: t.gone, created_at: t.created_at,
    launchpad: t.pad, on_curve: t.pad_state === 'curve', curve_progress: t.pad_state === 'curve' ? t.pad_progress : null,
    price_usd: t.price, price_at: t.price_at, change_5m: t.ch5m, change_1h: t.ch1h, change_6h: t.ch6h, change_24h: t.ch24h, volume_24h_usd: t.vol24h, buys_24h: t.buys24h, sells_24h: t.sells24h, traders_24h: t.traders24h,
    liquidity_usd: t.liquidity, market_cap_usd: t.mcap, holders: t.holders, top10_percent: t.top10, page: { full: !!t.page, status: s.text, second_key: !!guardOf(t) }, source: t.source !== 'api' ? 'chain' : t.chain === config.relay.solana ? 'jupiter' : 'geckoterminal', url: config.site.origin + pathOf(t),
  }
}
export function apiBurn(b: Burn) {
  return { id: b.contract + ':' + b.n, for: ['', 'page', 'question', 'call'][b.kind], chain: chainById.get(b.chain)?.slug ?? String(b.chain), token: b.token, payer: b.payer, payer_proven: !!b.proven, okb: b.okb, burned: b.burned, usd: b.usd, tx: b.tx, block: b.block, at: b.ts }
}
export const KINDS = ['', 'A page', 'A question', 'A call']
export const okbText = (raw: string) => exact(BigInt(raw), 18, 4) + ' OKB'
export const coinText = (raw: string) => exact(BigInt(raw), 18, 2) + ' $' + config.coin.symbol
