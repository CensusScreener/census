// Names, tickers and texts come from strangers. Everything that can hide, flip or fake letters goes out first.
const HIDDEN = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Zl}\p{Zp}\u115f\u1160\u3164\uffa0\u2800]/gu

/** One line, no control or direction characters, at most four marks on a letter, cut by letters and not in the middle of one. */
export function clean(s: unknown, max = 40): string {
  const t = String(s ?? '').normalize('NFC').replace(/[\n\r\t]/g, ' ').replace(HIDDEN, '').replace(/(\p{M}{2})\p{M}+/gu, '$1').replace(/\s+/g, ' ').trim()
  const letters = [...t]
  return letters.length > max ? letters.slice(0, max - 1).join('').trimEnd() + '…' : t
}

/** Several lines, for page texts and answers. */
export function cleanText(s: unknown, max: number): string {
  const lines = String(s ?? '').replace(/\r\n?/g, '\n').split('\n').map(l => clean(l, max))
  return [...lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()].slice(0, max).join('')
}

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
export const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c => ESC[c]!)
