// Fast reading of log data: 32 byte words cut out of the hex text.
export interface Log { address: string; topics: string[]; data: string; blockNumber: string; logIndex: string; transactionHash: string; blockTimestamp?: string }

export const word = (data: string, i: number) => BigInt('0x' + (data.slice(2 + i * 64, 66 + i * 64) || '0'))
export function int(data: string, i: number): bigint {
  const v = word(data, i)
  return v >> 255n ? v - (1n << 256n) : v
}
export const addr = (w: string) => '0x' + w.slice(-40).toLowerCase()
export const addrAt = (data: string, i: number) => '0x' + data.slice(2 + i * 64 + 24, 66 + i * 64).toLowerCase()
export function textAt(data: string, i: number): string {
  const at = Number(word(data, i)) * 2 + 2
  const len = Number(BigInt('0x' + (data.slice(at, at + 64) || '0')))
  if (len > 100_000) return ''
  return Buffer.from(data.slice(at + 64, at + 64 + len * 2), 'hex').toString('utf8')
}
export const ZERO = '0x0000000000000000000000000000000000000000'
export const DEAD = '0x000000000000000000000000000000000000dead'
export const isGone = (a: string) => a === ZERO || a === DEAD || a === '0x0000000000000000000000000000000000000001'
