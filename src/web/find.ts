// From an address in the browser to a token.
import { chainBySlug, normalAddress } from '../config.ts'
import { getToken, type Token } from '../market/store.ts'
import { meetToken } from '../burn/indexer.ts'
import { Refused } from '../auth/messages.ts'

const missed = new Map<string, number>()
export async function findToken(slug: string, address: string, meet = true): Promise<Token> {
  const c = chainBySlug.get(slug), a = c && normalAddress(c.id, address)
  if (!c || !a) throw new Refused('There is no token at this address.', 404)
  const have = getToken(c.id, a)
  if (have) return have
  const k = c.id + a
  if (!meet || Date.now() - (missed.get(k) ?? 0) < 60_000) throw new Refused(`There is no token at this address on ${c.name}.`, 404)
  const t = await meetToken(c.id, a).catch(() => null)
  if (!t) { if (missed.size > 5000) missed.clear(); missed.set(k, Date.now()); throw new Refused(`There is no token at this address on ${c.name}, or the chain does not answer right now.`, 404) }
  return t
}
