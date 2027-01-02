// Checks one signed change from the outside, without trusting the site: reads the transaction from X Layer, checks the signature of the
// second key here with another library, asks X Layer's built-in function the same, and compares the hash with the text in the public API.
//
//   node scripts/check-seal.ts 0xTheTransaction
import { createHash } from 'node:crypto'
import { slh_dsa_sha2_128s as slh } from '@noble/post-quantum/slh-dsa.js'
import { createPublicClient, decodeEventLog, decodeFunctionData, hexToBytes, http, type Abi, type Hex } from 'viem'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import key from '../src/key/second-key.json' with { type: 'json' }

const FUNCTION = '0x786C617965720000000000000000000000000101', config = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'config', 'census.json'), 'utf8')), abi = key.abi as Abi
const pub = createPublicClient({ transport: http(process.env.RPC_XLAYER || config.chains.find((c: any) => c.id === config.coin.chain).rpc[0].url) }), hash = process.argv[2] as Hex
if (!/^0x[0-9a-fA-F]{64}$/.test(hash ?? '')) { console.error('Usage: node scripts/check-seal.ts 0xTheTransaction'); process.exit(1) }
const [tx, r] = await Promise.all([pub.getTransaction({ hash }), pub.getTransactionReceipt({ hash })])
let bad = 0
const say = (what: string, yes: boolean) => { if (!yes) bad++; console.log(`${yes ? 'yes' : 'NO '}  ${what}`) }
say(`went to the contract ${config.secondKey.address}`, tx.to?.toLowerCase() === config.secondKey.address.toLowerCase() && r.status === 'success')
const { functionName, args } = decodeFunctionData({ abi, data: tx.input }) as { functionName: string; args: any[] }
if (functionName !== 'seal') { console.error(`This transaction is "${functionName}", not a signed change.`); process.exit(1) }
const [wallet, page, content, sig] = args, log = r.logs.map(l => { try { return decodeEventLog({ abi, data: l.data, topics: l.topics }) as any } catch { return null } }).find(e => e?.eventName === 'Sealed')
const open: Hex = log.args.key, before = { blockNumber: r.blockNumber - 1n }
const digest = (await pub.readContract({ address: tx.to!, abi, functionName: 'sealDigest', args: [wallet, page, content], ...before })) as Hex
say('the signature is right, checked here with an independent library', slh.verify(hexToBytes(sig), hexToBytes(digest), hexToBytes(open)))
const { data } = await pub.call({ to: FUNCTION, data: `${open}${digest.slice(2)}${String(sig).slice(2)}` as Hex })
say("the signature is right, says X Layer's built-in function", BigInt(data ?? '0x0') === 1n)
const api: any = await fetch(`${config.site.origin}/api/v1/keys/${wallet}`).then(x => x.json()).catch(() => null), s = api?.signed?.find((x: any) => x.tx === hash)
if (s?.signed_text) { say('the text on the site is the one that was signed', '0x' + createHash('sha256').update(s.signed_text).digest('hex') === content); console.log('\n' + s.signed_text.split('\n\n').slice(0, -1).join('\n\n')) } else console.log('     the site has no text for it')
process.exit(bad ? 1 : 0)
