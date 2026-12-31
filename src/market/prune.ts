// Keeps the database at a size a small disk can carry. Tokens with a full page are never touched.
import { db } from '../db.ts'
import { config } from '../config.ts'
import { forget, refreshStats } from './store.ts'
import { forgetDevs } from '../token/dev.ts'
import { now } from '../util/num.ts'

let at = 0
/** One slice of tokens at a time, so nothing waits for it. */
export function pruneSome(n = 400): number {
  const t = now(), k = config.keep
  const rows = db.all<{ id: number; last_trade: number | null; seen_at: number; page: number; vol24h: number; source: string }>('SELECT id,last_trade,seen_at,page,vol24h,source FROM tokens WHERE id>? ORDER BY id LIMIT ?', at, n)
  if (!rows.length) { at = 0; return 0 }
  let gone = 0
  db.tx(() => {
    for (const r of rows) {
      at = r.id
      const idle = t - (r.last_trade ?? r.seen_at)
      db.run('DELETE FROM traders WHERE token=? AND last<?', r.id, t - 86400)
      db.run('DELETE FROM candles WHERE token=? AND step=60 AND t<?', r.id, t - k.minuteCandleHours * 3600)
      db.run('DELETE FROM candles WHERE token=? AND step=300 AND t<?', r.id, t - 8 * 86400)
      db.run('DELETE FROM candles WHERE token=? AND step=3600 AND t<?', r.id, t - k.hourCandleDays * 86400)
      const keep = idle > 2 * 86400 && !r.page ? 30 : k.tradesPerToken
      const edge = db.get<{ block: number }>('SELECT block FROM trades WHERE token=? ORDER BY block DESC, idx DESC LIMIT 1 OFFSET ?', r.id, keep)
      if (edge) db.run('DELETE FROM trades WHERE token=? AND block<=?', r.id, edge.block)
      if (r.page) continue
      const used = db.get('SELECT 1 FROM burns b JOIN tokens t ON t.chain=b.chain AND t.address=b.token WHERE t.id=? LIMIT 1', r.id)
      if (used) continue
      if (idle > k.quietTokenDays * 86400 || (r.last_trade === null && idle > 3 * 86400)) {
        for (const q of ['trades', 'traders', 'candles', 'balances', 'checks', 'dev_wallets', 'dev_moves', 'devs']) db.run(`DELETE FROM ${q} WHERE token=?`, r.id)
        for (const p of db.all<{ id: number }>('SELECT id FROM pools WHERE token=?', r.id)) { db.run('DELETE FROM ticks WHERE pool=?', p.id); db.run('DELETE FROM positions WHERE pool=?', p.id) }
        db.run('DELETE FROM pools WHERE token=?', r.id)
        db.run('DELETE FROM tokens WHERE id=?', r.id)
        gone++
      } else if (idle > 300 && r.vol24h > 0 && r.source !== 'api') refreshStats(r.id, t)
    }
    db.run('DELETE FROM nonces WHERE at<?', t - 86400)
    db.run('DELETE FROM intents WHERE burn IS NULL AND at<?', t - 7 * 86400)
    db.run('DELETE FROM images WHERE used=0 AND at<?', t - 86400)
  })
  if (gone) { forget(); forgetDevs() }
  return rows.length
}
