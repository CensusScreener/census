// The payout of the coin's tax on a local copy of X Layer, with the real Flap contracts and the code the site runs.
//   PATH=$PATH:~/.foundry/bin node test/live/payout.ts
// Nothing here reaches a real chain. The keys are made for this run and thrown away.
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { createPublicClient, createWalletClient, defineChain, encodeAbiParameters, encodePacked, formatEther, getContractAddress, http, keccak256, parseAbi, parseEther, toHex, type Hex } from 'viem'
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts'

const NODE = 3853, node = `http://127.0.0.1:${NODE}`, root = join(import.meta.dirname, '..', '..')
const PORTAL = '0xb30D8c4216E1f21F27444D2FfAee3ad577808678', TAX_IMPL = '0x777782e7EbB89802E2379E5fFcF7336538f43333', ZERO = '0x0000000000000000000000000000000000000000'
const chain = defineChain({ id: 196, name: 'local copy', nativeCurrency: { name: 'OKB', symbol: 'OKB', decimals: 18 }, rpcUrls: { default: { http: [node] } } })
const pub = createPublicClient({ chain, transport: http(node, { timeout: 60_000 }), pollingInterval: 300 })
const from = (account: PrivateKeyAccount) => createWalletClient({ account, chain, transport: http(node, { timeout: 60_000 }) })
const mined = async (hash: Hex) => { const r = await pub.waitForTransactionReceipt({ hash }); assert.equal(r.status, 'success', hash); return r }
const give = (w: string, okb: string) => pub.request({ method: 'anvil_setBalance', params: [w, toHex(parseEther(okb))] } as any)
const flap = parseAbi([
  'struct V6 { string name; string symbol; string meta; uint8 dexThresh; bytes32 salt; uint8 migratorType; address quoteToken; uint256 quoteAmt; address beneficiary; bytes permitData; bytes32 extensionID; bytes extensionData; uint8 dexId; uint8 lpFeeProfile; uint16 buyTaxRate; uint16 sellTaxRate; uint64 taxDuration; uint64 antiFarmerDuration; uint16 mktBps; uint16 deflationBps; uint16 dividendBps; uint16 lpBps; uint256 minimumShareBalance; address dividendToken; address commissionReceiver; uint8 tokenVersion; }',
  'function newTokenV6(V6 p) payable returns (address)',
  'struct X { address inputToken; address outputToken; uint256 inputAmount; uint256 minOutputAmount; bytes permitData; }',
  'function swapExactInput(X p) payable returns (uint256)',
])
let step = 0
const ok = (s: string) => console.log(`ok ${++step}  ${s}`)
const anvil = spawn('anvil', ['--fork-url', process.env.XLAYER_RPC ?? 'https://rpc.xlayer.tech', '--port', String(NODE), '--chain-id', '196', '--block-time', '1', '--mnemonic-random', '--accounts', '1', '--no-storage-caching', '--quiet'], { stdio: 'ignore' })
try {
  for (let i = 0; ; i++) { try { await pub.getBlockNumber(); break } catch (e) { if (i > 50) throw e; await new Promise(r => setTimeout(r, 500)) } }
  const payer = generatePrivateKey(), buyer = privateKeyToAccount(generatePrivateKey()), purse = privateKeyToAccount(payer), creator = privateKeyToAccount(generatePrivateKey()).address
  await give(buyer.address, '2000')

  const init = keccak256(encodePacked(['bytes', 'address', 'bytes'], ['0x3d602d80600a3d3981f3363d3d373d3d3d363d73', TAX_IMPL, '0x5af43d82803e903d91602b57fd5bf3']))
  let salt = keccak256(toHex('payout trial ' + Date.now())), coin: Hex
  while (!(coin = getContractAddress({ opcode: 'CREATE2', from: PORTAL, salt, bytecodeHash: init })).toLowerCase().endsWith('7777')) salt = keccak256(encodeAbiParameters([{ type: 'bytes32' }], [salt]))
  await mined(await from(buyer).writeContract({
    address: PORTAL, abi: flap, functionName: 'newTokenV6',
    args: [{ name: 'Trial', symbol: 'TRIAL', meta: 'bafkreibwjuzzns6yf4wytfr5nk6vujb4yja4iejff2k76nshn2z5jkmiy4', dexThresh: 1, salt, migratorType: 1, quoteToken: ZERO, quoteAmt: 0n, beneficiary: creator, permitData: '0x', extensionID: toHex(0, { size: 32 }), extensionData: '0x', dexId: 0, lpFeeProfile: 0, buyTaxRate: 300, sellTaxRate: 300, taxDuration: BigInt(3650 * 86400), antiFarmerDuration: 0n, mktBps: 10000, deflationBps: 0, dividendBps: 0, lpBps: 0, minimumShareBalance: 0n, dividendToken: ZERO, commissionReceiver: ZERO, tokenVersion: 6 }],
  }))
  const buy = async (okb: string) => mined(await from(buyer).writeContract({ address: PORTAL, abi: flap, functionName: 'swapExactInput', args: [{ inputToken: ZERO, outputToken: coin, inputAmount: parseEther(okb), minOutputAmount: 0n, permitData: '0x' }], value: parseEther(okb), gas: 8_000_000n }))
  const has = () => pub.getBalance({ address: creator })
  ok(`a coin with a 3 percent tax, ${coin}`)

  const dir = mkdtempSync(join(tmpdir(), 'ct-payout-')), at = join(dir, 'config.json'), c = JSON.parse(readFileSync(join(root, 'config', 'census.json'), 'utf8'))
  c.coin.address = coin
  writeFileSync(at, JSON.stringify(c))
  Object.assign(process.env, { CENSUS_CONFIG: at, RPC_XLAYER: node, DATA_DIR: dir })
  const { payOut } = await import('../../src/burn/payout.ts')

  await buy('0.5')
  assert.equal(await payOut(payer), null)
  ok('too little has come together, nothing is sent')

  await buy('10')
  await assert.rejects(payOut(payer), /needs more OKB/)
  assert.equal(await has(), 0n)
  ok('a payout wallet without money says so')

  await give(purse.address, '0.01')
  const one = (await payOut(payer))!
  assert.equal(await has(), parseEther(one.okb))
  const spent = parseEther('0.01') - (await pub.getBalance({ address: purse.address }))
  ok(`${one.okb} OKB reached the creator as plain OKB, network fee ${formatEther(spent)}`)
  assert.equal(await payOut(payer), null)
  ok('a second look finds nothing')

  await buy('400')
  const before = await has(), two = await payOut(payer)
  if (two) assert.equal((await has()) - before, parseEther(two.okb))
  ok(`the curve filled and the coin moved to its pool, ${two ? two.okb + ' OKB paid out' : 'nothing was waiting'}`)
  await buy('20')
  await buy('20')
  await payOut(payer)
  ok(`buys in the pool and another look go well, the creator has ${formatEther(await has())} OKB`)
  console.log(`\nAll ${step} steps passed.`)
} catch (e) { console.error('\nFAILED after step', step, e); process.exitCode = 1 } finally { anvil.kill('SIGTERM') }
