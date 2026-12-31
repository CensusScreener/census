// Deploys the burn contract for a coin and writes both addresses into the config. After that the site needs nothing but a restart.
//
//   node scripts/deploy.ts 0xTheCoin
//
// The key of the paying wallet is asked for and never shown, stored or logged. DEPLOY_KEY in the environment works too.
// RPC_XLAYER points it at another node. The prices are the ones in config/census.json and can never be changed in this contract.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createPublicClient, createWalletClient, defineChain, encodeDeployData, formatEther, getAddress, http, isAddress, parseAbi, parseEther, type Abi, type Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import burner from '../src/burn/burner.json' with { type: 'json' }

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

const coin = process.argv[2] ?? ''
if (!isAddress(coin, { strict: false })) stop('Usage: node scripts/deploy.ts 0xTheCoin')
const url = process.env.RPC_XLAYER?.split(',')[0] || home.rpc[0].url
const chain = defineChain({ id: home.id, name: home.name, nativeCurrency: { name: home.native, symbol: home.native, decimals: 18 }, rpcUrls: { default: { http: [url] } } })
const pub = createPublicClient({ chain, transport: http(url) })
if ((await pub.getChainId()) !== home.id) stop(`This node is not ${home.name}.`)

const erc = parseAbi(['function symbol() view returns (string)', 'function decimals() view returns (uint8)'])
const [symbol, decimals, state] = await Promise.all([
  pub.readContract({ address: coin as Hex, abi: erc, functionName: 'symbol' }).catch(() => ''),
  pub.readContract({ address: coin as Hex, abi: erc, functionName: 'decimals' }).catch(() => 0),
  pub.readContract({ address: config.flap.portal, abi: parseAbi(['struct S { uint8 status; uint256 reserve; uint256 circulatingSupply; uint256 price; uint8 tokenVersion; uint256 r; uint256 h; uint256 k; uint256 dexSupplyThresh; address quoteTokenAddress; bool nativeToQuoteSwapEnabled; bytes32 extensionID; uint256 taxRate; address pool; uint256 progress; uint8 lpFeeProfile; uint8 dexId; }', 'function getTokenV7(address) view returns (S)']), functionName: 'getTokenV7', args: [coin as Hex] }).catch(() => null),
])
if (!symbol || !state || state.status === 0) stop('This coin was not launched on Flap on X Layer.')
if (decimals !== 18) stop('This coin does not have 18 decimals.')
if (BigInt(state!.quoteTokenAddress) !== 0n) stop('This coin does not trade against OKB, so the contract could not buy it.')
if (symbol !== config.coin.symbol) console.log(`Note: the coin calls itself ${symbol}, the site says ${config.coin.symbol}.`)

const p = config.prices, account = privateKeyToAccount(await secret()), wallet = createWalletClient({ account, chain, transport: http(url) })
const args = [getAddress(coin), config.flap.portal, config.flap.wokb, parseEther(p.pageOkb), parseEther(p.questionOkb), parseEther(p.callOkb), parseEther(p.minPartOkb)] as const
const data = { abi: burner.abi as Abi, bytecode: burner.bytecode as Hex, args }
const gas = await pub.estimateGas({ account, data: encodeDeployData(data) }), gasPrice = await pub.getGasPrice()
console.log(`Coin ${getAddress(coin)} (${symbol})\nPaid by ${account.address}, about ${formatEther(gas * gasPrice)} OKB\nPrices for good: page ${p.pageOkb}, question ${p.questionOkb}, call ${p.callOkb}, smallest part ${p.minPartOkb} OKB`)
const hash = await wallet.deployContract(data as any), r = await pub.waitForTransactionReceipt({ hash })
if (r.status !== 'success' || !r.contractAddress) stop('The deployment did not go through. Nothing was written.')
const at = r.contractAddress!
const said = await pub.readContract({ address: at, abi: burner.abi as Abi, functionName: 'census' })
if (String(said).toLowerCase() !== coin.toLowerCase()) stop('The contract answers with another coin. Nothing was written.')

const again = config.coin.address.toLowerCase() === coin.toLowerCase()
config.coin.address = getAddress(coin)
config.coin.symbol = symbol
config.coin.burners = [...(again ? config.coin.burners : []), { address: at, fromBlock: Number(r.blockNumber) }]
writeFileSync(path, JSON.stringify(config, null, 2) + '\n')
console.log(`\nBurn contract ${at}, block ${r.blockNumber}, transaction ${hash}\nWritten into ${path}. Restart the site.`)
