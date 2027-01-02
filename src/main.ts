// Starts everything: one reader for each chain, the burn reader, the watchers behind the pages, and the web server.
import { burnReady, chainById, config, dataDir, keyReady, port } from './config.ts'
import { db } from './db.ts'
import { EvmReader } from './chain/evm.ts'
import { SolanaReader } from './chain/solana.ts'
import { PoolPrices } from './chain/pools.ts'
import { GeckoLists, refreshMany } from './source/gecko.ts'
import { SolanaLists } from './source/solana.ts'
import { HolderCounts } from './source/holders.ts'
import { BurnReader } from './burn/indexer.ts'
import { payOut } from './burn/payout.ts'
import { inTurn } from './chain/purse.ts'
import { KeyReader } from './key/second.ts'
import { setKeys } from './web/keys.ts'
import { tokenById } from './market/store.ts'
import { pruneSome } from './market/prune.ts'
import { closeRounds, watchPages } from './page/takeover.ts'
import { closeProposals } from './page/pages.ts'
import { settleCalls } from './page/calls.ts'
import { listeners } from './page/history.ts'
import { stopLooking } from './page/images.ts'
import { settleMoves } from './token/devscan.ts'
import { backup } from './backup.ts'
import { serve } from './web/http.ts'
import { startLive, stopLive, tell, tellBurn, tellPage, watched } from './web/live.ts'
import { setPay } from './web/pay.ts'
import { apiBurn } from './web/data.ts'
import { setHealth } from './web/about.ts'
import { warmPhotos } from './web/photos.ts'
import './web/home.ts'
import './web/board.ts'
import './web/token.ts'
import './web/embed.ts'
import './web/act.ts'
import './web/pages.ts'
import './web/images.ts'
import './web/api.ts'
import './web/card.ts'

const nodes = config.chains.filter(c => c.mode === 'node').map(c => new EvmReader(c))
const solana = config.chains.filter(c => c.id === config.relay.solana).map(c => new SolanaReader(c))
const coinReader = nodes.find(r => r.chain.id === config.coin.chain)
const burnReader = new BurnReader(() => coinReader?.native ?? null)
const secondsBehind = (r: EvmReader) => (r.behind * r.chain.blockMs) / 1000
const solanaLists = new SolanaLists()
// Chains without a reader of their own come from the lists, Solana from its own. So does any chain whose reader has fallen behind, until it has caught up.
const lists = new GeckoLists(() => config.chains.filter(c => (c.mode === 'api' && c.id !== config.relay.solana) || nodes.some(r => r.chain === c && (secondsBehind(r) > 600 || !r.head))))
const holderCounts = new HolderCounts()
// Where the lists say what there is, the price itself comes from the pools.
const prices = config.chains.filter(c => c.mode === 'api' && c.live).map(c => new PoolPrices(c, watched))

for (const r of [...nodes, ...solana, solanaLists, lists, ...prices]) r.onTrades = tell
holderCounts.onCount = tell
burnReader.onBurn = b => tellBurn(apiBurn(b))
listeners.add(tellPage)
const keyReader = keyReady() ? new KeyReader() : null
setKeys(keyReader)
setPay(() => coinReader?.native ?? null, burnReady() ? burnReader : null)

let stopping = false
/** Runs a job again and again, one at a time. A failure is written down and the next turn tries again. */
function every(seconds: number, name: string, job: () => unknown, first = seconds) {
  const go = async () => {
    if (stopping) return
    try { await job() } catch (e) { console.error(new Date().toISOString(), name, e instanceof Error ? e.message : e) }
    if (!stopping) setTimeout(go, seconds * 1000).unref()
  }
  setTimeout(go, first * 1000).unref()
}
every(20, 'moves', () => settleMoves(), 15)
every(config.takeover.checkEverySeconds, 'pages', () => watchPages(), 60)
every(30, 'votes', async () => { closeProposals(); await closeRounds() })
every(60, 'calls', () => settleCalls())
every(60, 'unfinished burns', () => (burnReady() ? burnReader.mend() : undefined))
every(600, 'payout', async () => { const p = await inTurn(() => payOut()); if (p) console.log(new Date().toISOString(), `payout of ${p.okb} OKB, ${p.tx}`) }, 90)
every(20, 'prune', () => pruneSome())
every(3600, 'backup', () => { const day = new Date().toISOString().slice(0, 10); if (db.meta('backup') !== day) { backup(day); db.setMeta('backup', day) } }, 300)
// Tokens somebody has open that come from the lists get a fresh price twice a minute.
every(30, 'open tokens', async () => {
  const by = new Map<number, { id: number; address: string }[]>()
  for (const id of watched()) { const t = tokenById(id); if (t?.source === 'api') by.set(t.chain, [...(by.get(t.chain) ?? []), { id, address: t.address }]) }
  for (const [chain, l] of by) for (let i = 0; i < Math.min(l.length, 90); i += 30) { const part = l.slice(i, i + 30); await refreshMany(chainById.get(chain)!, part.map(x => x.address)); tell(part.map(x => x.id)) }
})

setHealth(() => ({
  chains: [...nodes.map(r => ({ chain: r.chain.slug, seconds_behind: Math.round(secondsBehind(r)), read_at: r.lastOkAt || null, ok: r.lastOkAt > 0 && Date.now() / 1000 - r.lastOkAt < 120 })), ...solana.map(r => ({ chain: r.chain.slug, seconds_behind: null, read_at: r.lastPoll || r.lastCreate || null, ok: true })), ...prices.map(r => ({ chain: r.chain.slug, seconds_behind: r.lastOk ? Math.floor(Date.now() / 1000) - r.lastOk : null, read_at: r.lastOk || null, prices: r.count, ok: Date.now() / 1000 - r.lastOk < 120 }))],
  burns: burnReady() ? { read_at: burnReader.lastOkAt || null, ok: Date.now() / 1000 - burnReader.lastOkAt < 60 } : null,
  second_keys: keyReader ? { read_at: keyReader.lastOkAt || null, ok: Date.now() / 1000 - keyReader.lastOkAt < 120 } : null,
}))

startLive()
const server = await serve(port, process.env.HOST)
for (const r of nodes) void r.run()
for (const r of solana) r.run()
void lists.run()
for (const r of prices) void r.run()
if (solana.length) void solanaLists.run()
holderCounts.run()
if (burnReady()) void burnReader.run()
void keyReader?.run()
void warmPhotos()
console.log(`Census runs on port ${port}, ${config.chains.length} chains, data in ${dataDir}${burnReady() ? '' : ', the coin is not set yet'}`)

async function stop() {
  if (stopping) return
  stopping = true
  for (const r of [...nodes, ...solana, solanaLists, lists, ...prices, holderCounts, burnReader]) r.end()
  keyReader?.end()
  stopLive()
  server.close()
  server.closeIdleConnections()
  setTimeout(() => { void stopLooking(); db.close(); process.exit(0) }, 1500)
}
process.on('SIGTERM', stop)
process.on('SIGINT', stop)
// a promise nobody waited for is written down and does not take the site with it
process.on('unhandledRejection', e => console.error(new Date().toISOString(), 'unhandled', e instanceof Error ? e.stack : e))
