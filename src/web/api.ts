// The public API. Read only, no account. Every number is the same one the pages show.
import { burner, burnReady, chainById, chainBySlug, config, keyReady } from '../config.ts'
import { db } from '../db.ts'
import { list, search, SORTS, TABS, type Tab } from '../market/lists.ts'
import { poolById, type Token } from '../market/store.ts'
import { fetchCandles, fetchTrades } from '../source/gecko.ts'
import { biggest } from '../token/ledger.ts'
import { checksFor, saved } from '../token/checks.ts'
import { devFresh } from '../token/devscan.ts'
import { devMoves, devOf, devWallets } from '../token/dev.ts'
import { pageOf, paidBy, shown } from '../page/pages.ts'
import { roundOf, standings } from '../page/takeover.ts'
import { historyOf } from '../page/history.ts'
import { questions } from '../page/ask.ts'
import { callsBy, callsOn, latestCalls, ranking, recordOf, type Call } from '../page/calls.ts'
import { burnByTx, burns, totals } from '../burn/indexer.ts'
import { Refused, walletFor } from '../auth/messages.ts'
import { guardOf, keyOf, keys, keyTotals, latestSeals } from '../key/second.ts'
import { bps, now } from '../util/num.ts'
import { json, route, type Ask, type Reply } from './http.ts'
import { apiBurn, apiToken, explorerTx } from './data.ts'
import { findToken } from './find.ts'

const V = '/api/v1'
const OPEN = { 'access-control-allow-origin': '*' }
const give = (v: unknown, seconds = 5): Reply => { const r = json(v, 200, `public, max-age=${seconds}`) as any; return { ...r, headers: OPEN } }
const n = (a: Ask, k: string, top: number, normal: number) => { const x = Number(a.query.get(k)); return Number.isFinite(x) && x >= 1 ? Math.min(Math.floor(x), top) : normal }
const above = (a: Ask, k: string) => { const x = Number(a.query.get(k)); return Number.isFinite(x) && x > 0 ? x : undefined }
const chainOf = (a: Ask) => { const s = a.query.get('chain'); if (!s) return undefined; const c = chainBySlug.get(s); if (!c) throw new Refused('Unknown chain. Use one of: ' + [...chainBySlug.keys()].join(', ') + '.'); return c }
const tok = (a: Ask) => findToken(a.params[0]!, a.params[1]!)

route('GET', V + '/chains', 'api', () => give(config.chains.map(c => ({ chain: c.slug, id: c.id, name: c.name, coin: c.native, read_from: c.mode === 'node' ? 'chain' : c.id === config.relay.solana ? 'jupiter' : 'geckoterminal' })), 300))
route('GET', V + '/tokens', 'api', a => {
  const tab = (a.query.get('list') ?? 'trending') as Tab
  if (!TABS.includes(tab)) throw new Refused('Unknown list. Use one of: ' + TABS.join(', ') + '.')
  const sort = a.query.get('sort') ?? undefined
  if (sort && !SORTS[sort]) throw new Refused('Unknown sort. Use one of: ' + Object.keys(SORTS).join(', ') + '.')
  const limit = n(a, 'limit', 100, 50)
  return give({ list: tab, tokens: list({ tab, chain: chainOf(a)?.id, sort, up: a.query.get('order') === 'asc', minLiquidity: above(a, 'min_liquidity'), minVolume: above(a, 'min_volume'), minHolders: above(a, 'min_holders'), maxAge: above(a, 'max_age'), pad: a.query.get('launchpad') ?? undefined, page: a.query.get('full_page') === 'true', n: limit, from: (n(a, 'page', 100, 1) - 1) * limit }).map(apiToken) })
})
route('GET', V + '/search', 'api', a => { const q = (a.query.get('q') ?? '').trim().slice(0, 100); if (!q) throw new Refused('Please send q, a name or a ticker.'); return give({ tokens: search(q, chainOf(a)?.id, n(a, 'limit', 50, 20)).map(apiToken) }) })
route('GET', V + '/tokens/:chain/:address', 'api', async a => give(apiToken(await tok(a))))
route('GET', V + '/tokens/:chain/:address/trades', 'api', async a => {
  const t = await tok(a)
  if (t.source === 'api') await fetchTrades(t).catch(() => {})
  const c = chainById.get(t.chain)!
  return give({ trades: db.all('SELECT * FROM trades WHERE token=? ORDER BY block DESC, idx DESC LIMIT ?', t.id, n(a, 'limit', 300, 100)).map(r => ({ at: r.ts, side: r.buy ? 'buy' : 'sell', usd: r.usd, amount: r.amount, price_usd: r.price, wallet: r.wallet, tx: r.tx, url: c.explorer + c.explorerTx + r.tx })) })
})
const STEPS: Record<number, number> = { 60: 60, 300: 300, 900: 300, 3600: 3600, 14400: 3600, 86400: 3600 }
const asked = new Map<string, number>(), coming = new Map<string, Promise<void>>(), later = new Map<string, number>()
/** Candles from what is kept, put together for the longer steps. `more`: older ones are on their way. */
export async function candlesOf(t: Token, step: number, max = 500) {
  const base = STEPS[step]
  if (!base) throw new Refused('Unknown step. Use one of: ' + Object.keys(STEPS).join(', ') + ' seconds.')
  const from = now() - step * max, first = db.get<{ t: number | null; n: number }>('SELECT min(t) t, count(*) n FROM candles WHERE token=? AND step=? AND t>?', t.id, base, from)!
  const pool = t.pool ? poolById(t.pool) : undefined, made = pool?.created_at ?? t.created_at ?? 0, k = t.id + ':' + base
  // older than what we have read ourselves, or a token we only know from lists: the public source fills it
  const missing = t.source === 'api' ? true : !first.t || (first.t > from + 2 * step && first.t > made + 2 * base)
  let more = coming.has(k) || Date.now() < (later.get(k) ?? 0)
  if (!more && base !== 60 && missing && pool && Date.now() - (asked.get(k) ?? 0) > (t.source === 'api' ? 50_000 : 600_000)) {
    if (asked.size > 5000) asked.clear()
    asked.set(k, Date.now())
    more = true
    coming.set(k, fetchCandles(t, base as 300 | 3600)
      .then(() => { later.delete(k) }, () => { asked.delete(k); later.set(k, Date.now() + 9000) }).finally(() => coming.delete(k)))
  }
  // Solana's source answers at once, so its whole chart is waited for instead of showing a piece of it first
  if (coming.has(k) && (first.n < 3 || t.chain === config.relay.solana)) { await Promise.race([coming.get(k), new Promise(r => setTimeout(r, 2000))]); more = coming.has(k) || Date.now() < (later.get(k) ?? 0) }
  const rows = db.all<{ t: number; o: number; h: number; l: number; c: number; v: number }>('SELECT t,o,h,l,c,v FROM candles WHERE token=? AND step=? AND t>? ORDER BY t', t.id, base, from - step), out: number[][] = []
  for (const r of rows) {
    const at = r.t - (r.t % step), x = out[out.length - 1]
    if (x && x[0] === at) { x[2] = Math.max(x[2]!, r.h); x[3] = Math.min(x[3]!, r.l); x[4] = r.c; x[5]! += r.v } else out.push([at, x ? x[4]! : r.o, Math.max(r.h, x ? x[4]! : r.h), Math.min(r.l, x ? x[4]! : r.l), r.c, r.v])
  }
  return { candles: out.slice(-max), more }
}
route('GET', V + '/tokens/:chain/:address/candles', 'api', async a => { const t = await tok(a), step = Number(a.query.get('step') ?? 300); return give({ step, ...await candlesOf(t, step, n(a, 'limit', 1000, 500)) }, 1) })
route('GET', V + '/tokens/:chain/:address/holders', 'api', async a => {
  const t = await tok(a), supply = BigInt(t.supply) - BigInt(t.gone)
  return give({ holders: t.holders, top10_percent: t.top10, counted_by: t.ledger ? 'census' : t.holders === null ? null : 'public source', biggest: t.ledger ? biggest(t, n(a, 'limit', 100, 20)).map(h => ({ wallet: h.wallet, amount: h.amount, percent: supply > 0n ? bps(h.amount, supply) / 100 : null })) : (saved(t)?.top ?? []).map(h => ({ wallet: h.wallet, percent: h.share })) }, 15)
})
route('GET', V + '/tokens/:chain/:address/checks', 'api', async a => { const t = await tok(a); await devFresh(t).catch(() => {}); const c = await checksFor(t); return give({ read_at: c.at, checks: (saved(t) ?? c).list.map(x => ({ id: x.id, title: x.title, mark: x.mark, text: x.text, more: x.more ?? null })) }, 30) })
route('GET', V + '/tokens/:chain/:address/developer', 'api', async a => {
  const t = await tok(a)
  await devFresh(t).catch(() => {})
  const d = devOf(t.id)
  return give(d ? { wallet: d.creator, found_from: d.found, wallets_followed: devWallets(t.id), state: d.state, state_since: d.since, held_at_most: d.peak, holds: d.held, sold: d.sold, burned: d.burned, in_contracts: d.locked, whole_history_read: !!d.whole, moves: devMoves(t.id, 100).map(m => ({ kind: m.kind, amount: m.amount, from: m.wallet, to: m.other, at: m.ts, tx: m.tx })) } : { wallet: null, state: 'unknown' }, 30)
})
route('GET', V + '/tokens/:chain/:address/page', 'api', async a => {
  const t = await tok(a), p = pageOf(t.chain, t.address), s = shown(t), r = roundOf(t.chain, t.address), at = config.site.origin, guard = guardOf(t)
  return give({
    second_key: guard ? { wallet: guard.wallet, key: guard.key, since: guard.since, reported_lost_until: guard.lost_at || null } : null,
    full: !!p.on_at, on_since: p.on_at, paid_by: p.label, okb_burned: p.okb, okb_needed: p.price === '0' ? null : p.price, run_by: p.run_by, runner: p.runner, released_at: p.released_at,
    content: s ? { text: s.content.text, logo: s.content.logo ? `${at}/img/${s.content.logo}` : null, banner: s.content.banner ? `${at}/img/${s.content.banner}` : null, links: s.content.links.filter(l => !l.hidden).map(l => ({ kind: l.kind, url: l.url })), written_by: s.row.by || null, role: s.row.role, at: s.row.at } : null,
    vote: r ? { state: r.state, opened: r.opened, stand_until: r.stand_until, closes: r.closes, block: r.block, candidates: standings(r.id).list.map(c => ({ wallet: c.wallet, words: c.words, wallets: c.wallets, weight: c.weight })) } : null,
    parts: paidBy(t.chain, t.address).map(x => ({ payer: x.payer, proven: !!x.proven, held_the_token: x.held === null ? null : !!x.held, okb: x.okb, tx: x.tx, at: x.ts })),
  })
})
const call = (c: Call) => ({ id: c.id, chain: chainById.get(c.chain)?.slug, token: c.token, caller: c.caller, at: c.at, block: c.block, entry_usd: c.entry, liquidity_usd: c.liquidity, result_first: c.r1, result: c.result, own_token: !!c.own, counts: !c.void && !c.own, why_not: c.void, tx: c.tx })
route('GET', V + '/tokens/:chain/:address/questions', 'api', async a => { const t = await tok(a); return give({ questions: questions(t.chain, t.address, 200).map(q => ({ id: q.id, asker: q.asker, question: q.removed ? null : q.body, removed: q.removed, asked_at: q.at, tx: q.tx, answer: q.answer && !q.removed ? { text: q.answer, by: q.answer_by, role: q.answer_role, at: q.answered_at, signed_text: q.answer_message, signature: q.answer_sig } : null })) }) })
route('GET', V + '/tokens/:chain/:address/calls', 'api', async a => { const t = await tok(a); return give({ calls: callsOn(t.chain, t.address, 200).map(call) }) })
route('GET', V + '/tokens/:chain/:address/history', 'api', async a => { const t = await tok(a); return give({ history: historyOf(t.chain, t.address, 300).map(h => ({ at: h.ts, kind: h.kind, text: h.text, wallet: h.who, tx: h.tx })) }) })
route('GET', V + '/burns', 'api', a => { const t = totals(); return give({ coin: config.coin.address || null, contract: burnReady() ? burner().address : null, burned: t.burned, okb: t.okb, count: t.n, wallets: t.wallets, burns: burns(n(a, 'limit', 200, 50)).map(apiBurn) }) })
route('GET', V + '/burns/:tx', 'api', a => { const l = burnByTx(a.params[0]!.toLowerCase()); if (!l.length) throw new Refused('There is no burn with this transaction.', 404); return give({ burns: l.map(apiBurn), url: explorerTx(config.coin.chain, l[0]!.tx) }, 300) })
const sealOut = (s: ReturnType<typeof latestSeals>[number]) => ({ wallet: s.wallet, key: s.key, page: s.page, content: s.content, chain: s.chain ? chainById.get(s.chain)?.slug : null, token: s.token ?? null, action: s.action ?? null, at: s.ts, block: s.block, tx: s.tx, signed_text: s.content ? db.get<{ body: string }>('SELECT body FROM sealed WHERE content=?', s.content)?.body ?? null : null })
const keyOut = (k: NonNullable<ReturnType<typeof keyOf>>) => ({ wallet: k.wallet, key: k.key, since: k.since, reported_lost_until: k.lost_at || null })
const noKeys = () => { if (!keyReady()) throw new Refused('There are no second keys yet.', 404) }
route('GET', V + '/keys', 'api', a => { noKeys(); const t = keyTotals(); return give({ contract: config.secondKey.address, chain: chainById.get(config.coin.chain)!.slug, algorithm: 'SLH-DSA-SHA2-128s', wallets: t.keys, signed_changes: t.seals, keys: keys(n(a, 'limit', 200, 50)).map(keyOut), latest: latestSeals(n(a, 'limit', 200, 50)).map(sealOut) }) })
route('GET', V + '/keys/:wallet', 'api', a => { noKeys(); const w = walletFor(1, a.params[0]!), k = keyOf(w); return give({ wallet: w, second_key: k ? keyOut(k) : null, signed: latestSeals(200, w).map(sealOut) }) })
route('GET', V + '/callers', 'api', a => give({ callers: ranking(n(a, 'limit', 200, 50)).map(record) }, 30))
route('GET', V + '/callers/:wallet', 'api', a => { const w = walletFor(a.params[0]!.startsWith('0x') ? 1 : config.relay.solana, a.params[0]!); return give({ ...record(recordOf(w)), list: callsBy(w).map(call) }) })
route('GET', V + '/calls', 'api', a => give({ calls: latestCalls(n(a, 'limit', 200, 50)).map(call) }))
const record = (c: ReturnType<typeof recordOf>) => ({ wallet: c.caller, calls: c.calls, measured: c.settled, tokens: c.tokens, average_percent: c.average, above_entry: c.good, best_percent: c.best, worst_percent: c.worst, ranked: c.ranked })
route('OPTIONS', V + '/.*', 'api', () => ({ status: 204, body: '', headers: { ...OPEN, 'access-control-allow-methods': 'GET', 'access-control-max-age': '86400' } }))
route('GET', V + '/.*', 'api', () => { throw new Refused('There is no such address in the API. The list is in the docs, under Developers.', 404) })
