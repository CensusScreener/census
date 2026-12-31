// The developer of a token: which wallets, what they held, and where it went.
// A sale is a transfer out in a transaction that traded. A move to another ordinary wallet is followed, not counted as a sale.
// Burned and put into a contract is not sold either.
import { db } from '../db.ts'
import { config } from '../config.ts'
import { bps } from '../util/num.ts'
import { isGone } from '../chain/logs.ts'
import type { Token } from '../market/store.ts'
import { plumbing } from './ledger.ts'

export type MoveKind = 'sold' | 'burned' | 'moved' | 'contract' | 'given' | 'open'
export interface Dev { token: number; creator: string | null; found: string | null; peak: string; held: string; sold: string; burned: string; locked: string; unclear: string; state: string; since: number | null; scanned: number; checked_at: number; whole: number }
export interface Move { id: number; token: number; wallet: string; kind: MoveKind; amount: string; other: string | null; tx: string; block: number; idx: number; ts: number }

let wallets: Map<number, Map<string, number>> | null = null
function index() {
  if (!wallets) {
    wallets = new Map()
    for (const r of db.all<{ token: number; wallet: string; depth: number }>('SELECT token,wallet,depth FROM dev_wallets')) remember(r.token, r.wallet, r.depth)
  }
  return wallets
}
function remember(token: number, wallet: string, depth: number) {
  const m = wallets!.get(token)
  if (m) m.set(wallet, depth)
  else wallets!.set(token, new Map([[wallet, depth]]))
}
export const forgetDevs = () => { wallets = null }
export const isDevWallet = (token: number, wallet: string) => index().get(token)?.has(wallet) ?? false
export const devWallets = (token: number): string[] => [...(index().get(token)?.keys() ?? [])]
export const devOf = (token: number) => db.get<Dev>('SELECT * FROM devs WHERE token=?', token)
export const devMoves = (token: number, n = 50) => db.all<Move>('SELECT * FROM dev_moves WHERE token=? ORDER BY block DESC, idx DESC LIMIT ?', token, n)

/** Moves that still have to be looked at, because the chain has to be asked what stands at the other end. */
export const pending = new Set<number>()

export function addDevWallet(token: number, wallet: string, how: string, tx: string | null, depth: number, at: number | null) {
  index()
  db.run('INSERT OR IGNORE INTO dev_wallets(token,wallet,how,tx,depth,at) VALUES(?,?,?,?,?,?)', token, wallet, how, tx, depth, at)
  remember(token, wallet, depth)
}
export function dropDevWallet(token: number, wallet: string) {
  db.run('DELETE FROM dev_wallets WHERE token=? AND wallet=?', token, wallet)
  index().get(token)?.delete(wallet)
}

export function setCreator(t: Token, wallet: string, found: string, tx: string | null, at: number | null) {
  if (devOf(t.id)) return
  db.run('INSERT INTO devs(token,creator,found) VALUES(?,?,?)', t.id, wallet, found)
  t.creator = wallet
  db.run('UPDATE tokens SET creator=? WHERE id=?', wallet, t.id)
  addDevWallet(t.id, wallet, found, tx, 0, at)
  const held = ledgerHeld(t.id)
  if (held > 0n) db.run('UPDATE devs SET held=?, peak=? WHERE token=?', held.toString(), held.toString(), t.id)
}

export function ledgerHeld(token: number): bigint {
  let sum = 0n
  for (const w of devWallets(token)) sum += BigInt(db.get<{ amount: string }>('SELECT amount FROM balances WHERE token=? AND wallet=?', token, w)?.amount ?? '0')
  return sum
}

export interface Transfer { from: string; to: string; amount: bigint; tx: string; block: number; idx: number; ts: number; sale: boolean | null }

/** Called for every transfer that touches a developer wallet, after the balances were changed. */
export function devTransfer(t: Token, x: Transfer) {
  const d = devOf(t.id)
  if (!d || x.amount === 0n) return
  const out = isDevWallet(t.id, x.from), into = isDevWallet(t.id, x.to)
  // Making the token and filling its pool in one transaction is the launch, not something the developer ever held.
  const launch = db.get<{ tx: string | null }>('SELECT tx FROM dev_wallets WHERE token=? AND wallet=?', t.id, d.creator ?? '')?.tx === x.tx
  if (out && !into && launch && x.to !== t.address && plumbing(t).has(x.to)) {
    const held = ledgerHeld(t.id)
    db.run('UPDATE devs SET peak=? WHERE token=?', held.toString(), t.id)
  } else if (out && !into) {
    const depth = index().get(t.id)!.get(x.from) ?? 0
    let kind: MoveKind
    if (isGone(x.to)) kind = 'burned'
    else if (x.sale) kind = 'sold'
    else if (x.sale === null) kind = 'open'
    else if (plumbing(t).has(x.to)) kind = 'contract'
    else if (bps(x.amount, BigInt(d.peak)) < config.takeover.followMinShareBps) kind = 'given'
    else kind = 'moved'
    addMove(t.id, x.from, kind, x)
    if (kind === 'moved' && depth < config.takeover.followDepth) {
      addDevWallet(t.id, x.to, 'received from ' + x.from, x.tx, depth + 1, x.ts)
      pending.add(t.id)
    } else if (kind === 'moved' || kind === 'open') pending.add(t.id)
  }
  recount(t, ledgerHeld(t.id))
}

export function addMove(token: number, wallet: string, kind: MoveKind, x: { amount: bigint; to: string; tx: string; block: number; idx: number; ts: number }) {
  db.run('INSERT INTO dev_moves(token,wallet,kind,amount,other,tx,block,idx,ts) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(token,tx,idx) DO UPDATE SET kind=excluded.kind', token, wallet, kind, x.amount.toString(), x.to, x.tx, x.block, x.idx, x.ts)
}

/** Sums the moves again and names the state. `held` is what all developer wallets have together now. */
export function recount(t: Token, held: bigint) {
  const d = devOf(t.id)
  if (!d) return
  const sum = { sold: 0n, burned: 0n, moved: 0n, contract: 0n, given: 0n, open: 0n }
  for (const m of db.all<{ kind: MoveKind; amount: string; other: string }>('SELECT kind,amount,other FROM dev_moves WHERE token=?', t.id)) {
    // a move to a wallet that is followed is still the developer's
    if (m.kind === 'moved' && isDevWallet(t.id, m.other)) continue
    sum[m.kind] += BigInt(m.amount)
  }
  const peak = held > BigInt(d.peak) ? held : BigInt(d.peak)
  const unclear = sum.moved + sum.given + sum.open
  const state = stateOf({ peak, held, sold: sum.sold, burned: sum.burned, locked: sum.contract, unclear, supply: BigInt(t.supply) })
  db.run('UPDATE devs SET held=?,peak=?,sold=?,burned=?,locked=?,unclear=?,since=CASE WHEN state=? THEN since ELSE unixepoch() END,state=? WHERE token=?',
    held.toString(), peak.toString(), sum.sold.toString(), sum.burned.toString(), sum.contract.toString(), unclear.toString(), state, state, t.id)
}

/**
 * holds: still has something that counts. sold: had it and sold it. left: has nothing, but it was not mostly sold.
 * never: never held a meaningful amount. unknown: no supply to compare with.
 */
export function stateOf(x: { peak: bigint; held: bigint; sold: bigint; burned: bigint; locked: bigint; unclear: bigint; supply: bigint }): 'holds' | 'sold' | 'left' | 'never' | 'unknown' {
  const r = config.takeover
  if (x.supply <= 0n) return 'unknown'
  const empty = bps(x.held, x.peak) <= r.emptyShareOfPeakBps && bps(x.held, x.supply) <= r.emptySupplyBps
  if (bps(x.peak, x.supply) < r.meaningfulBps) return 'never'
  if (!empty) return 'holds'
  const out = x.sold + x.burned + x.locked + x.unclear
  return bps(x.sold, out) >= r.soldShareBps ? 'sold' : 'left'
}
