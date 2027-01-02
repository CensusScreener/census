// The site's own small wallet. It pays network fees and nothing else: for paying out the creator fees, and for what people
// have signed for their second key. One transaction at a time, so two never use the same number.
import { createPublicClient, createWalletClient, defineChain, fallback, http, type Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { chainById, config } from '../config.ts'

let line: Promise<unknown> = Promise.resolve()
export function inTurn<T>(job: () => Promise<T>): Promise<T> {
  const mine = line.then(job, job)
  line = mine.catch(() => {})
  return mine
}

/** Nothing here costs more than this, about a fifth of a cent. When fees are higher, people send it themselves. */
const MOST = 20_000_000_000_000n

export type Sent = { tx: Hex } | { self: true }
/** Sends a call that was tried out before. `self` means that our wallet cannot pay for it, not that it is wrong. */
export function sendFor(to: Hex, data: Hex, gas: bigint, key = process.env.PAYOUT_KEY?.trim()): Promise<Sent> {
  if (!key) return Promise.resolve({ self: true })
  return inTurn(async () => {
    const c = chainById.get(config.coin.chain)!
    const chain = defineChain({ id: c.id, name: c.name, nativeCurrency: { name: c.native, symbol: c.native, decimals: 18 }, rpcUrls: { default: { http: c.rpc.map(n => n.url) } } })
    const transport = fallback(c.rpc.map(n => http(n.url, { timeout: 10_000, retryCount: 1 })))
    const pub = createPublicClient({ chain, transport, pollingInterval: 500 }), account = privateKeyToAccount((key.startsWith('0x') ? key : '0x' + key) as Hex)
    const limit = (gas * 13n) / 10n, [price, purse] = await Promise.all([pub.getGasPrice(), pub.getBalance({ address: account.address })])
    if (limit * price > MOST || purse < limit * price * 2n) return { self: true }
    const tx = await createWalletClient({ account, chain, transport }).sendTransaction({ to, data, gas: limit })
    const r = await pub.waitForTransactionReceipt({ hash: tx, timeout: 45_000 })
    if (r.status !== 'success') throw new Error(`${tx} did not go through`)
    return { tx }
  })
}
