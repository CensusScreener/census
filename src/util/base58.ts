const A = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
export function encode58(b: Uint8Array): string {
  let zeros = 0
  while (zeros < b.length && b[zeros] === 0) zeros++
  let n = BigInt('0x' + (Buffer.from(b).toString('hex') || '0')), s = ''
  while (n > 0n) { s = A[Number(n % 58n)] + s; n /= 58n }
  return '1'.repeat(zeros) + s
}
export function decode58(s: string): Buffer | null {
  let n = 0n
  for (const c of s) {
    const i = A.indexOf(c)
    if (i < 0) return null
    n = n * 58n + BigInt(i)
  }
  const h = n === 0n ? '' : n.toString(16)
  const zeros = /^1*/.exec(s)![0].length
  return Buffer.concat([Buffer.alloc(zeros), Buffer.from(h.length % 2 ? '0' + h : h, 'hex')])
}
