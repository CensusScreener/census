// Compares what the reader has booked with the chain itself. Run: node test/live/audit.ts xlayer  (after a reader has filled the database)
import { chainBySlug } from '../../src/config.ts'
import { db } from '../../src/db.ts'
import { rpcFor } from '../../src/chain/rpc.ts'
import { erc20 } from '../../src/chain/abis.ts'
import type { Token } from '../../src/market/store.ts'

const chain = chainBySlug.get(process.argv[2] ?? 'xlayer')!
const rpc = rpcFor(chain)
const block = Number(db.meta(`cursor:${chain.id}`))
const tokens = db.all<Token>('SELECT * FROM tokens WHERE chain=? AND ledger=1 ORDER BY vol24h DESC LIMIT 60', chain.id)
let same = 0, wrong = 0
const bad = new Set<string>()
for (const t of tokens) {
  const rows = db.all<{ wallet: string; amount: string }>('SELECT wallet,amount FROM balances WHERE token=? ORDER BY length(amount) DESC, amount DESC LIMIT 12', t.id)
  const r = await rpc.read([...rows.map(w => ({ address: t.address, abi: erc20, functionName: 'balanceOf', args: [w.wallet] })), { address: t.address, abi: erc20, functionName: 'totalSupply' }], block)
  rows.forEach((w, i) => { if (String(r[i]) === w.amount) same++; else { wrong++; bad.add(`${t.symbol} ${t.address} ${t.pad} ${w.wallet} ours ${w.amount} chain ${r[i]}`) } })
  if (String(r[rows.length]) === t.supply) same++; else { wrong++; bad.add(`${t.symbol} ${t.address} supply ours ${t.supply} chain ${r[rows.length]}`) }
}
console.log(`${tokens.length} tokens, ${same} numbers equal, ${wrong} different at block ${block}`)
for (const b of [...bad].slice(0, 15)) console.log('  ', b)
