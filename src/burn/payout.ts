// The creator's part of the coin's trading tax waits in a contract of Flap until somebody calls dispatch() on it. Anybody may.
// The site does it, so that nobody has to think of it. The money can only go where it was set at launch, whoever calls.
//
// PAYOUT_KEY is the key of a wallet that holds a little OKB for network fees and nothing else. Without it nothing happens here.
import { createPublicClient, createWalletClient, defineChain, fallback, formatEther, http, parseAbi, parseEther, type Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { chainById, config } from '../config.ts'

const coinAbi = parseAbi(['function taxProcessor() view returns (address)'])
export const processorAbi = parseAbi(['function dispatch()', 'function marketQuoteBalance() view returns (uint256)', 'function taxToken() view returns (address)'])

/** Worth a transaction: enough has come together, and the network takes at most a fiftieth of it. */
export const worthIt = (waiting: bigint, cost: bigint, from: bigint) => waiting >= from && cost * 50n <= waiting

export interface Payout { tx: Hex; okb: string }

/** Looks once and pays out what waits. Gives null when there is nothing to do. */
export async function payOut(key = process.env.PAYOUT_KEY?.trim(), from = parseEther(config.coin.payoutFromOkb ?? '0.05')): Promise<Payout | null> {
  const coin = config.coin.address as Hex
  if (!key || !coin) return null
  const c = chainById.get(config.coin.chain)!
  const chain = defineChain({ id: c.id, name: c.name, nativeCurrency: { name: c.native, symbol: c.native, decimals: 18 }, rpcUrls: { default: { http: c.rpc.map(n => n.url) } } })
  const transport = fallback(c.rpc.map(n => http(n.url, { timeout: 10_000, retryCount: 1 })))
  const pub = createPublicClient({ chain, transport })
  const at = await pub.readContract({ address: coin, abi: coinAbi, functionName: 'taxProcessor' })
  if (BigInt(at) === 0n) return null
  const read = { address: at, abi: processorAbi } as const
  const [waiting, token] = await Promise.all([pub.readContract({ ...read, functionName: 'marketQuoteBalance' }), pub.readContract({ ...read, functionName: 'taxToken' })])
  if (token.toLowerCase() !== coin.toLowerCase()) throw new Error('the tax contract answers for another coin')
  if (waiting < from) return null

  const account = privateKeyToAccount((key.startsWith('0x') ? key : '0x' + key) as Hex)
  const [gas, gasPrice, purse] = await Promise.all([pub.estimateContractGas({ ...read, functionName: 'dispatch', account }), pub.getGasPrice(), pub.getBalance({ address: account.address })])
  const limit = (gas * 13n) / 10n, cost = limit * gasPrice
  if (!worthIt(waiting, cost, from)) return null
  if (purse < cost) throw new Error(`the payout wallet ${account.address} needs more ${c.native} for network fees, it has ${formatEther(purse)}`)
  const tx = await createWalletClient({ account, chain, transport }).writeContract({ ...read, functionName: 'dispatch', gas: limit })
  const r = await pub.waitForTransactionReceipt({ hash: tx, timeout: 90_000 })
  if (r.status !== 'success') throw new Error(`the payout ${tx} did not go through`)
  return { tx, okb: formatEther(waiting) }
}
