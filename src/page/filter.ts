// Reads texts before anything is paid or signed. It looks for links, for the usual traps, for abuse, and for anything sexual with children.
// It is a word filter and it misses things: reports are the second net.
const LOOKS: Record<string, string> = { а: 'a', е: 'e', о: 'o', р: 'p', с: 'c', у: 'y', х: 'x', і: 'i', ӏ: 'l', ԁ: 'd', ո: 'n', ս: 'u', к: 'k', м: 'm', т: 't', в: 'b', н: 'h', α: 'a', ε: 'e', ι: 'i', κ: 'k', ο: 'o', ρ: 'p', τ: 't', υ: 'u', ν: 'v', '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '@': 'a', $: 's', '!': 'i', '|': 'i' }
const ALPHA = /[\p{L}\p{N}]/u

/** Lower case, lookalike letters turned back, marks removed. */
export function plain(s: string): string {
  return [...s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()].map(c => LOOKS[c] ?? c).join('')
}
const letters = (s: string) => [...plain(s)].filter(c => ALPHA.test(c)).join('')

const LINK = /(https?:\/\/|www\.|\b[a-z0-9][a-z0-9-]{1,62}\s?(\.|\(dot\)|\[dot\]| dot )\s?(com|net|org|io|xyz|app|fun|finance|gg|me|co|ru|cn|top|site|online|info|link|live|pro|vip|club|shop|dev|ai|cash|exchange|trade|money|tk|cc|to|ly)\b|\bt\s?\.\s?me\b|\bdiscord\s?\.\s?gg\b)/i
const HANDLE = /(telegram|whatsapp|discord|signal|wechat|dm me|message me|contact support|support team|customer (care|support))/i
const TRAP = [
  /(seed|recovery|secret|backup)\s*(phrase|words?|key)/i, /private\s*key/i, /(12|24|twelve|twenty.?four)\s*words?/i, /(connect|validate|verify|sync|synchroni[sz]e|rectify|restore|import)\s+(your|the|ur)?\s*wallet/i,
  /(claim|get|receive|collect)\s+(your|the|ur|free|a)?\s*(free\s+)?(airdrop|reward|bonus|refund|compensation|allocation)/i, /send\s+[\d.,]+\s*(okb|eth|sol|bnb|usdt|usdc|btc)/i, /(double|triple|10x|100x)\s+your/i, /guaranteed\s+(profit|return|income)/i, /migrat(e|ion)\s+(your|to the new)\s+tokens?/i,
]
const CHILD = /(childporn|childp0rn|kidporn|kiddieporn|cheesepizza|pedophil|paedophil|pedobear|pedomom|lolicon|shotacon|jailbait|preteensex|teenporn|underagesex|childsex|sexwithchild|sexwithkid|sexwithminor|nudechild|nudekid|nakedchild|nakedkid|csam)/
const CHILD_NEAR = /\b(child|children|kid|kids|minor|minors|underage|toddler|infant|baby|schoolgirl|schoolboy|preteen|[1-9] ?(yo|y\/o|years? old)|1[0-7] ?(yo|y\/o|years? old))\b/i
const SEX = /\b(sex|sexy|nude|nudes|naked|porn|fuck(ing|ed)?|erotic|horny|cock|dick|pussy|blowjob|cum|orgasm|rape|molest\w*)\b/i
const ABUSE = /(\bn[i]gg(er|a)s?\b|\bfagg?ots?\b|\bk[i]kes?\b|\bch[i]nks?\b|\bsp[i]cs?\b|\btrann(y|ies)\b|\bkys\b|kill\s+(your|ur)\s*self|\b(i|we)\s+(will|ll|gonna)\s+(kill|rape|hurt|find)\s+(you|u|your)\b|\bgas\s+the\b)/i
const PHONE = /(\+?\d[\s().-]?){9,15}/
const MAIL = /[a-z0-9._%+-]+\s?(@|\(at\)|\[at\])\s?[a-z0-9.-]+\s?(\.|\(dot\))\s?[a-z]{2,}/i

export type Verdict = { ok: true } | { ok: false; why: string; kind: 'link' | 'trap' | 'abuse' | 'child' | 'private' | 'noise' }
const no = (kind: 'link' | 'trap' | 'abuse' | 'child' | 'private' | 'noise', why: string): Verdict => ({ ok: false, kind, why })

/** `links`: questions, answers and reasons carry none. A page text neither, links have their own fields there. */
export function readText(text: string): Verdict {
  const p = plain(text), raw = text.normalize('NFKC')
  if (CHILD.test(letters(text)) || ((CHILD_NEAR.test(raw) || CHILD_NEAR.test(p)) && (SEX.test(raw) || SEX.test(p)))) return no('child', 'This text cannot be published.')
  if (ABUSE.test(raw) || ABUSE.test(p)) return no('abuse', 'This text insults or threatens people.')
  if (MAIL.test(raw) || PHONE.test(raw.replace(/0x[0-9a-fA-F]+/g, ''))) return no('private', 'Please leave out email addresses and phone numbers.')
  if (TRAP.some(r => r.test(raw) || r.test(p))) return no('trap', 'This reads like a trap people lose their wallets to, so it is not published.')
  if (LINK.test(raw)) return no('link', 'Please leave out links.')
  if (HANDLE.test(raw)) return no('link', 'Please leave out invitations to other chats.')
  const l = [...raw].filter(c => ALPHA.test(c))
  if (l.length < 3 || /([^\d\s])\1{9,}/u.test(raw)) return no('noise', 'Please write it out in words.')
  return { ok: true }
}

const SHORTENERS = /(^|\.)(bit\.ly|tinyurl\.com|t\.co|goo\.gl|is\.gd|cutt\.ly|rb\.gy|shorturl\.at|linktr\.ee|ow\.ly|buff\.ly|rebrand\.ly|tiny\.cc|t\.ly|s\.id|bl\.ink)$/i
/** A link for a page: https, a real host name in plain letters, nothing hidden in it. */
export function readLink(url: string): { url: string; host: string } | { why: string } {
  let u: URL
  try { u = new URL(url.trim()) } catch { return { why: 'That is not a full web address. It has to start with https.' } }
  if (u.protocol !== 'https:') return { why: 'A link has to start with https.' }
  if (u.username || u.password) return { why: 'A link must not carry a name in front of the host.' }
  if (u.port) return { why: 'A link must not carry a port.' }
  if (/^[\d.]+$/.test(u.hostname) || u.hostname.includes(':') || !u.hostname.includes('.')) return { why: 'A link needs a real host name.' }
  if (u.hostname.split('.').some(p => p.startsWith('xn--'))) return { why: 'The host name uses letters that look like others. Please use the plain one.' }
  if (SHORTENERS.test(u.hostname)) return { why: 'Please use the full link, not a shortened one.' }
  if (url.length > 200) return { why: 'That link is too long.' }
  if (/(claim|airdrop|wallet-?connect|validate|walletverify|restore)/i.test(u.hostname)) return { why: 'This address reads like a trap people lose their wallets to.' }
  return { url: u.toString(), host: u.hostname.replace(/^www\./, '') }
}
