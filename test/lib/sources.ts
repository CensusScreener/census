export { now, travel } from './setup.ts'
import { encode58 } from '../../src/util/base58.ts'
let n = 0
/** A new address, for Solana or for the other chains. */
export const addr = (solana: boolean) => { n++; return solana ? encode58(Uint8Array.from({ length: 32 }, (_, i) => (i === 31 ? n : 7 + i))) : '0x' + n.toString(16).padStart(40, 'a') }
