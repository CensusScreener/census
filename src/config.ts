// One file holds every number, address and link: config/census.json.
// CENSUS_CONFIG points to another file, used by the tests and the trial on a fork.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export const root = join(import.meta.dirname, '..')

/** What a public node can carry: calls a second, calls in one request, logs without an address, old state. */
export interface NodeConfig { url: string; rps?: number; batch?: number; logs?: boolean; old?: boolean }

export interface ChainConfig {
  id: number
  slug: string
  name: string
  native: string
  wrapped: string
  /** node: read from the chain by ourselves. api: lists from a public source. */
  mode: 'node' | 'api'
  blockMs: number
  span: number
  parallel: number
  lag: number
  backfillHours: number
  transfers: boolean
  archive: boolean
  rpc: NodeConfig[]
  ws: string[]
  explorer: string
  explorerTx: string
  explorerAddress: string
  trade: string
  gecko: string
  stables: string[]
  /** for a chain that comes from lists: its prices are read from the pools themselves. `coin` are pools of the chain's own coin against a dollar coin, `vaults` contracts that hold many pools */
  live?: { everyMs: number; coin: { pool: string; stable: string }[]; vaults: string[] }
  /** where the dollar price of the chain's coin comes from */
  nativePrice?: { kind: 'v3' | 'v2' | 'feed'; address: string }
  factories: { address: string; kind: 'v2' | 'v3'; name: string }[]
  v4?: { manager: string; positions: string; stateView: string }
  launchpads: {
    flap?: { portal: string }
    xeno?: { factory: string; hook: string }
    pump?: { program: string; mintAuthority: string }
  }
}

export interface Config {
  site: { name: string; origin: string; github: string; x: string; npm?: boolean }
  coin: { symbol: string; chain: number; address: string; buyUrl: string; taxPercent: number; payoutFromOkb?: string; burners: { address: string; fromBlock: number }[] }
  /** the contract that holds the second keys, and the block it was made in */
  secondKey: { address: string; fromBlock: number }
  prices: { pageOkb: string; questionOkb: string; callOkb: string; minPartOkb: string; slippageBps: number; deadlineSeconds: number }
  flap: { portal: string; wokb: string; dead: string }
  board: { pageSize: number; minLiquidityTrendingUsd: number; minTradersTrending: number; minLiquidityTopUsd: number; maxVolumeToLiquidity: number }
  takeover: {
    meaningfulBps: number; emptyShareOfPeakBps: number; emptySupplyBps: number; soldShareBps: number
    confirmSeconds: number; followDepth: number; followMinShareBps: number; checkEverySeconds: number
  }
  vote: {
    hours: number; standHours: number; minWallets: number; minWalletsForWinner: number; capSupplyBps: number
    minWeightBps: number; retryDays: number; recallDays: number; recallWallets: number; heldHoursBefore: number
  }
  proposal: { hours: number; minWallets: number }
  ask: { minLength: number; maxLength: number; maxAnswerLength: number }
  calls: {
    minLiquidityUsd: number; minAgeMinutes: number; minHolders: number; sameTokenHours: number; measureHours: number[]
    capResultPct: number; rankMinCalls: number; rankMinTokens: number; rankShrink: number; minLiquidityLeftBps: number
  }
  reports: { hideAfterWallets: number; reviewHours: number }
  content: { nameMax: number; textMax: number; linksMax: number; logoPx: number; bannerWidth: number; bannerHeight: number; uploadMaxBytes: number }
  keep: { tradesPerToken: number; minuteCandleHours: number; hourCandleDays: number; quietTokenDays: number }
  limits: { pagePerMinute: number; apiPerMinute: number; writePerMinute: number; streamsPerVisitor: number; sharePageMs: number }
  relay: { url: string; solana: number }
  chains: ChainConfig[]
}

function load(): Config {
  const path = process.env.CENSUS_CONFIG || join(root, 'config', 'census.json')
  const c = JSON.parse(readFileSync(path, 'utf8')) as Config
  for (const x of c.chains) {
    x.ws ??= []
    x.stables ??= []
    x.factories ??= []
    x.launchpads ??= {}
    x.span ??= 100
    x.parallel ??= 4
    x.lag ??= 1
    x.backfillHours ??= 24
    if (process.env.CENSUS_BACKFILL_HOURS) x.backfillHours = Number(process.env.CENSUS_BACKFILL_HOURS)
    const own = process.env[`RPC_${x.slug.toUpperCase()}`]
    if (own) x.rpc = own.split(',').map(url => ({ url, rps: 50 }))
    if (x.id !== c.relay.solana) {
      x.stables = x.stables.map(a => a.toLowerCase())
      x.wrapped = x.wrapped.toLowerCase()
      if (x.live) x.live = { ...x.live, coin: x.live.coin.map(l => ({ pool: l.pool.toLowerCase(), stable: l.stable.toLowerCase() })), vaults: x.live.vaults.map(a => a.toLowerCase()) }
    }
  }
  if (process.env.SITE_ORIGIN) c.site.origin = process.env.SITE_ORIGIN.replace(/\/+$/, '')
  const only = process.env.CENSUS_CHAINS?.split(',')
  if (only) c.chains = c.chains.filter(x => only.includes(x.slug))
  c.coin.address = c.coin.address.toLowerCase()
  c.secondKey = { address: (c.secondKey?.address ?? '').toLowerCase(), fromBlock: c.secondKey?.fromBlock ?? 0 }
  c.coin.burners = c.coin.burners.map(b => ({ ...b, address: b.address.toLowerCase() }))
  return c
}

export const config = load()
export const dataDir = process.env.DATA_DIR || join(root, 'data')
export const port = Number(process.env.PORT || 3800)

export const chainById = new Map(config.chains.map(c => [c.id, c]))
export const chainBySlug = new Map(config.chains.map(c => [c.slug, c]))
export const SOLANA = config.relay.solana
export const isSolana = (id: number) => id === SOLANA

/** The coin's trading tax, said wherever the site explains what a payment does. */
export const taxNote = () => (config.coin.taxPercent > 0 ? ` $${config.coin.symbol} has a trading tax of ${config.coin.taxPercent}%, and it applies to this buy as to any other.` : '')
/** True once the coin and its burn contract are filled in. Until then every burn button leads to the page that explains it. */
export const burnReady = () => config.coin.address !== '' && config.coin.burners.length > 0
/** What the site says while nothing can be burned: the coin is not out, or it trades and its burn contract is still to come. */
export const notYet = () => (config.coin.address ? `Burning $${config.coin.symbol} is not switched on yet.` : `$${config.coin.symbol} has not been launched yet, so nothing can be burned today.`)
export const burner = () => config.coin.burners[config.coin.burners.length - 1]!

/** EVM addresses are kept in lower case. Solana addresses keep their case, it is part of the address. */
export function normalAddress(chain: number, a: string): string | null {
  if (isSolana(chain)) return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(a) ? a : null
  return /^0x[0-9a-fA-F]{40}$/.test(a) ? a.toLowerCase() : null
}

/** True once the contract of the second keys is filled in. Until then nothing on the site speaks of them. */
export const keyReady = () => config.secondKey.address !== ''
