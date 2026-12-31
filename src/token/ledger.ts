// Who holds what, counted from a token's first transfer. Only for tokens whose first transfer we have seen.
import { db } from '../db.ts'
import { isGone, ZERO } from '../chain/logs.ts'
import { setToken, type Token } from '../market/store.ts'
import { chainById } from '../config.ts'

export function startLedger(t: Token) {
  db.run('DELETE FROM balances WHERE token=?', t.id)
  setToken(t, { ledger: 1, supply: '0', gone: '0', holders: 0 })
}

/** Contracts that keep tokens for everybody: pools, curves, burn wallets, the token itself. They are not holders and never vote. */
export function plumbing(t: Token): Set<string> {
  const c = chainById.get(t.chain)
  const s = new Set<string>([ZERO, t.address])
  if (c?.v4) s.add(c.v4.manager)
  if (c?.launchpads.flap) s.add(c.launchpads.flap.portal)
  if (c?.launchpads.xeno) { s.add(c.launchpads.xeno.hook); s.add(c.launchpads.xeno.factory) }
  for (const p of db.all<{ key: string }>("SELECT key FROM pools WHERE token=? AND length(key)=42", t.id)) s.add(p.key)
  return s
}
const always = (t: Token, w: string) => {
  const c = chainById.get(t.chain)
  return isGone(w) || w === t.address || w === c?.v4?.manager || w === c?.launchpads.flap?.portal || w === c?.launchpads.xeno?.hook
}

export const balanceOf = (token: number, wallet: string): bigint => BigInt(db.get<{ amount: string }>('SELECT amount FROM balances WHERE token=? AND wallet=?', token, wallet)?.amount ?? '0')

function put(t: Token, wallet: string, before: bigint, after: bigint): number {
  if (after === 0n) db.run('DELETE FROM balances WHERE token=? AND wallet=?', t.id, wallet)
  else db.run('INSERT INTO balances VALUES(?,?,?) ON CONFLICT DO UPDATE SET amount=excluded.amount', t.id, wallet, after.toString())
  if (always(t, wallet)) return 0
  return (after > 0n ? 1 : 0) - (before > 0n ? 1 : 0)
}

export function applyTransfer(t: Token, from: string, to: string, amount: bigint) {
  if (amount === 0n || from === to) return
  const patch: Partial<Token> = {}
  let holders = 0
  if (from === ZERO) patch.supply = (BigInt(t.supply) + amount).toString()
  else {
    const b = balanceOf(t.id, from), a = b - amount
    if (a < 0n) {
      // The events do not add up, so the count cannot be trusted for this token.
      setToken(t, { ledger: 0, holders: null, top10: null })
      return
    }
    holders += put(t, from, b, a)
    if (isGone(from)) patch.gone = (BigInt(t.gone) - amount).toString()
  }
  if (to === ZERO) patch.supply = (BigInt(patch.supply ?? t.supply) - amount).toString()
  else {
    const b = balanceOf(t.id, to)
    holders += put(t, to, b, b + amount)
    if (isGone(to)) patch.gone = (BigInt(patch.gone ?? t.gone) + amount).toString()
  }
  if (holders) patch.holders = (t.holders ?? 0) + holders
  if (Object.keys(patch).length) setToken(t, patch)
}

export interface Holder { wallet: string; amount: bigint }
/** The biggest wallets, without pools and burn wallets. */
export function biggest(t: Token, n: number): Holder[] {
  const skip = plumbing(t)
  const rows = db.all<{ wallet: string; amount: string }>('SELECT wallet,amount FROM balances WHERE token=? ORDER BY length(amount) DESC, amount DESC LIMIT ?', t.id, n + skip.size + 4)
  return rows.filter(r => !skip.has(r.wallet) && !isGone(r.wallet)).slice(0, n).map(r => ({ wallet: r.wallet, amount: BigInt(r.amount) }))
}
