import { decode58, encode58 } from '../util/base58.ts'
import { SOLANA } from '../config.ts'

/** An address of any chain as the 32 bytes the contract uses. */
export function toWord(a: string): `0x${string}` {
  if (a.startsWith('0x')) return ('0x' + a.slice(2).toLowerCase().padStart(64, '0')) as `0x${string}`
  const b = decode58(a)
  if (!b || b.length !== 32) throw new Error('not an address')
  return ('0x' + b.toString('hex')) as `0x${string}`
}
export function tokenFromWord(chain: number, w: string): string {
  return chain === SOLANA ? encode58(Buffer.from(w.slice(2), 'hex')) : '0x' + w.slice(-40).toLowerCase()
}
/** A payer is an EVM wallet when the upper 12 bytes are empty, else a Solana one. */
export function walletFromWord(w: string): string {
  return /^0x0{24}/.test(w) ? '0x' + w.slice(-40).toLowerCase() : encode58(Buffer.from(w.slice(2), 'hex'))
}
export const KIND = { page: 1, question: 2, call: 3 } as const
export type KindName = keyof typeof KIND
