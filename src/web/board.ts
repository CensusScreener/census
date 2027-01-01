// The board: trending, new, on a curve, top, with chains and filters. Every state has its own address, so it can be shared and works without a script.
import { chainBySlug, config } from '../config.ts'
import { db } from '../db.ts'
import { list, SORTS, TABS, type Query, type Tab } from '../market/lists.ts'
import { esc } from '../util/text.ts'
import { asset, route, type Ask } from './http.ts'
import { html, shell } from './layout.ts'
import { boardHead, row, searchBox, type Shape } from './parts.ts'

const NAMES: Record<Tab, string> = { trending: 'Trending', new: 'New', curve: 'Filling up', top: 'Top' }
const ABOUT: Record<Tab, string> = {
  trending: 'Ranked by how many different wallets trade a token, how much, on how much liquidity, and how lately. Paying for a page changes nothing here.',
  new: 'The newest tokens first, from the moment they trade.',
  curve: 'Tokens still on the launch curve of Flap, Xeno or Pump.fun, the fullest first. A full curve moves to a DEX.',
  top: 'The most traded tokens of the last 24 hours that have real liquidity and many different wallets behind the volume.',
}
const shapeOf = (tab: Tab): Shape => (tab === 'new' ? 'new' : tab === 'curve' ? 'curve' : 'normal')
const CHIPS: [string, string, string][] = [['liq', '50000', 'Liquidity over $50k'], ['full', '1', 'Full page on'], ['age', '86400', 'Made in the last 24 hours']]
const FILTERS: [string, string, [string, string][]][] = [
  ['liq', 'Liquidity', [['', 'Any'], ['1000', 'Over $1k'], ['10000', 'Over $10k'], ['50000', 'Over $50k'], ['250000', 'Over $250k'], ['1000000', 'Over $1M']]],
  ['vol', 'Volume in 24 hours', [['', 'Any'], ['1000', 'Over $1k'], ['10000', 'Over $10k'], ['100000', 'Over $100k'], ['1000000', 'Over $1M']]],
  ['holders', 'Holders', [['', 'Any'], ['50', 'Over 50'], ['250', 'Over 250'], ['1000', 'Over 1,000'], ['10000', 'Over 10,000']]],
  ['age', 'Age', [['', 'Any'], ['3600', 'Under 1 hour'], ['86400', 'Under 24 hours'], ['604800', 'Under 7 days'], ['2592000', 'Under 30 days']]],
  ['pad', 'Launched on', [['', 'Anywhere'], ['flap', 'Flap'], ['xeno', 'Xeno'], ['pump', 'Pump.fun']]],
]

type Params = Record<string, string>
const KEYS = ['tab', 'chain', 'sort', 'up', 'liq', 'vol', 'holders', 'age', 'pad', 'full', 'page']
function readParams(q: URLSearchParams): Params {
  const p: Params = {}
  for (const k of KEYS) { const v = q.get(k); if (v && /^[\w-]{1,20}$/.test(v)) p[k] = v }
  if (!TABS.includes(p.tab as Tab)) delete p.tab
  if (p.chain && !chainBySlug.has(p.chain)) delete p.chain
  if (p.sort && !SORTS[p.sort]) delete p.sort
  return p
}
const href = (p: Params, change: Params = {}) => {
  const n: Params = { ...p, ...change }
  if (!('page' in change)) delete n.page
  const q = KEYS.filter(k => n[k]).map(k => `${k}=${encodeURIComponent(n[k]!)}`).join('&')
  return '/board' + (q ? '?' + q : '')
}
const num = (v?: string) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : undefined }
const queryOf = (p: Params, n: number, from = 0): Query => ({ tab: (p.tab as Tab) ?? 'trending', chain: p.chain ? chainBySlug.get(p.chain)!.id : undefined, sort: p.sort, up: p.up === '1', minLiquidity: num(p.liq), minVolume: num(p.vol), minHolders: num(p.holders), maxAge: num(p.age), pad: p.pad, page: p.full === '1', n, from })

export const chainChips = (now: string | undefined, to: (slug: string) => string) => `<nav class="chains" aria-label="Chains"><a href="${esc(to(''))}"${now ? '' : ' class="on"'}>All chains</a>${config.chains.map(c => `<a href="${esc(to(c.slug))}"${now === c.slug ? ' class="on"' : ''}>${c.name}</a>`).join('')}</nav>`

/** The first list that has something in it, so the homepage never opens on an empty table. */
export function firstTab(): Params { for (const tab of ['trending', 'top', 'new'] as Tab[]) if (list({ tab, n: 6 }).length >= 6) return { tab }; return { tab: 'new' } }

export function board(p: Params, n: number, full = false): string {
  const tab = (p.tab as Tab) ?? 'trending', page = Math.max(1, Math.min(100, num(p.page) ?? 1)), shape = shapeOf(tab)
  const rows = list(queryOf(p, n + 1, (page - 1) * n)), more = rows.length > n
  const sort = full ? (key: string) => ({ href: href(p, p.sort === key ? { up: p.up ? '' : '1' } : { sort: key, up: '' }), on: p.sort === key, up: !!p.up }) : undefined
  const set = FILTERS.filter(([k]) => p[k]).length
  return html`<div class="fig board" id="board" data-refresh="${esc(href(p, { page: String(page) }).replace('/board', '/board/rows'))}${full ? '' : (Object.keys(p).length ? '&' : '?') + 'n=' + n}">
  <div class="board__bar">${chainChips(p.chain, s => href(p, { chain: s }))}${searchBox()}</div>
  <div class="board__tabs">${TABS.map(t => `<a href="${esc(href({ ...p, sort: '', up: '' }, { tab: t }))}"${t === tab ? ' class="on"' : ''}>${NAMES[t]}</a>`).join('')}<i>${CHIPS.map(([k, v, name]) => `<a class="chip${p[k] === v ? ' on' : ''}" rel="nofollow" href="${esc(href(p, { [k]: p[k] === v ? '' : v }))}">${name}</a>`).join('')}</i></div>
  ${full ? html`<details class="filters"${set ? ' open' : ''}><summary><span>Filters${set ? ` (${set})` : ''}</span><i></i></summary><form action="/board" method="get" class="filters__form">${['tab', 'chain', 'sort', 'up', 'full'].filter(k => p[k]).map(k => `<input type="hidden" name="${k}" value="${esc(p[k]!)}">`).join('')}${FILTERS.map(([k, name, o]) => `<label>${name}<select name="${k}">${o.map(([v, t]) => `<option value="${v}"${(p[k] ?? '') === v ? ' selected' : ''}>${t}</option>`).join('')}</select></label>`).join('')}<button class="btn btn--line btn--sm">Show</button>${set ? `<a class="quiet" href="${esc(href(p, { liq: '', vol: '', holders: '', age: '', pad: '' }))}">Clear</a>` : ''}</form></details>` : ''}
  ${boardHead(shape, sort)}
  <div class="rows" id="rows" role="rowgroup">${rows.length ? rows.slice(0, n).map((t, i) => row(t, (page - 1) * n + i + 1, shape)).join('') : nothing(p)}</div>
  ${full && (more || page > 1) ? `<div class="turn">${page > 1 ? `<a class="btn btn--line btn--sm" href="${esc(href(p, { page: String(page - 1) }))}">Back</a>` : '<span></span>'}<span>Page ${page}</span>${more ? `<a class="btn btn--line btn--sm" href="${esc(href(p, { page: String(page + 1) }))}">Next</a>` : '<span></span>'}</div>` : ''}
</div>`
}
const nothing = (p: Params) => Object.keys(p).some(k => k !== 'tab' && k !== 'page')
  ? p.chain && !db.get('SELECT 1 FROM tokens WHERE chain=? AND score>0 LIMIT 1', chainBySlug.get(p.chain)?.id ?? 0) ? `<p class="none">The list of ${esc(chainBySlug.get(p.chain)?.name ?? 'this chain')} is on its way. It takes a minute after a start.</p>` : `<p class="none">No token fits these filters right now. <a href="${esc(href({ tab: p.tab ?? 'trending' }))}">Show all</a></p>`
  : '<p class="none">The chains are being read right now. The first tokens show up here in a moment.</p>'

route('GET', '/board', 'page', a => {
  const p = readParams(a.query), tab = (p.tab as Tab) ?? 'trending', c = p.chain ? chainBySlug.get(p.chain) : undefined
  return shell({
    title: `${NAMES[tab]} tokens${c ? ' on ' + c.name : ''} | Census`, path: '/board', quiet: Object.keys(p).some(k => !['tab', 'chain'].includes(k)),
    body: html`<section class="page"><div class="wrap wrap--wide"><header class="page__h"><h1>${c ? `Tokens on ${c.name}` : 'The screener'}</h1><p>${ABOUT[tab]}</p></header>${board(p, config.board.pageSize, true)}
    <p class="src">Read from the chains by Census. Solana is powered by <a href="https://jup.ag" target="_blank" rel="noopener noreferrer">Jupiter</a>, the lists of BNB Chain by <a href="https://www.geckoterminal.com" target="_blank" rel="noopener noreferrer">GeckoTerminal</a>.</p></div></section>`,
  })
})
/** Only the rows, for the page to renew itself. */
route('GET', '/board/rows', 'page', (a: Ask) => {
  const p = readParams(a.query), n = Math.min(num(a.query.get('n') ?? undefined) ?? config.board.pageSize, 100), page = Math.max(1, Math.min(100, num(p.page) ?? 1)), tab = (p.tab as Tab) ?? 'trending'
  return { body: list(queryOf(p, n, (page - 1) * n)).map((t, i) => row(t, (page - 1) * n + i + 1, shapeOf(tab))).join(''), cache: 'no-store' }
})
void asset
