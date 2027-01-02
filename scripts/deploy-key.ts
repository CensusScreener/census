// Deploys the contract of the second key and writes its address into the config. It has no owner, so nothing about it can be changed later.
//
//   node scripts/deploy-key.ts          shows what it would cost
//   node scripts/deploy-key.ts --go     does it
//
// The key of the paying wallet is asked for and never shown, stored or logged. DEPLOY_KEY in the environment works too.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createPublicClient, createWalletClient, defineChain, formatEther, http, type Abi, type Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import key from '../src/key/second-key.json' with { type: 'json' }

const path = process.env.CENSUS_CONFIG || join(import.meta.dirname, '..', 'config', 'census.json')
const config = JSON.parse(readFileSync(path, 'utf8')), home = config.chains.find((c: any) => c.id === config.coin.chain)
const stop = (s: string): never => { console.error(s); process.exit(1) }

async function secret(): Promise<Hex> {
  let k = process.env.DEPLOY_KEY?.trim() ?? ''
  if (!k) {
    if (!process.stdin.isTTY) stop('Set DEPLOY_KEY, or run this in a terminal.')
    process.stdout.write('Private key of the wallet that pays for this (nothing is shown while you paste): ')
    process.stdin.setRawMode(true).setEncoding('utf8')
    read: for await (const part of process.stdin) for (const c of String(part)) {
      if (c === '\u0003') stop('\nStopped.')
      if (c === '\r' || c === '\n') break read
      if (c === '\u007f') k = k.slice(0, -1); else k += c
    }
    process.stdin.setRawMode(false).pause()
    console.log()
  }
  k = k.trim()
  if (!k.startsWith('0x')) k = '0x' + k
  return /^0x[0-9a-fA-F]{64}$/.test(k) ? (k as Hex) : stop('That is not a private key.')
}

const url = process.env.RPC_XLAYER?.split(',')[0] || home.rpc[0].url
const chain = defineChain({ id: home.id, name: home.name, nativeCurrency: { name: home.native, symbol: home.native, decimals: 18 }, rpcUrls: { default: { http: [url] } } })
const pub = createPublicClient({ chain, transport: http(url) })
if ((await pub.getChainId()) !== home.id) stop(`This node is not ${home.name}.`)
if (config.secondKey?.address) stop(`There is one already: ${config.secondKey.address}`)
const account = privateKeyToAccount(await secret()), wallet = createWalletClient({ account, chain, transport: http(url) })
const [gas, price, has] = await Promise.all([pub.estimateGas({ account, data: key.bytecode as Hex }), pub.getGasPrice(), pub.getBalance({ address: account.address })])
console.log(`Paid by ${account.address}, which has ${formatEther(has)} ${home.native}\nCost about ${formatEther(gas * price)} ${home.native}`)
if (!process.argv.includes('--go')) stop('Nothing was sent. Add --go to do it.')
const hash = await wallet.deployContract({ abi: key.abi as Abi, bytecode: key.bytecode as Hex }), r = await pub.waitForTransactionReceipt({ hash })
if (r.status !== 'success' || !r.contractAddress) stop('The deployment did not go through. Nothing was written.')
config.secondKey = { address: r.contractAddress, fromBlock: Number(r.blockNumber) }
writeFileSync(path, JSON.stringify(config, null, 2) + '\n')
console.log(`Contract ${r.contractAddress}, block ${r.blockNumber}, transaction ${hash}\nWritten into ${path}.`)
