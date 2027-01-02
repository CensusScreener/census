// The web server: small helpers around node:http. Compression, cache rules, security headers, and limits per visitor.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join, normalize, extname } from 'node:path'
import { brotliCompress, brotliCompressSync, constants, gzip } from 'node:zlib'
import { promisify } from 'node:util'
import { config, root } from '../config.ts'
import { Refused } from '../auth/messages.ts'

const br = promisify(brotliCompress), gz = promisify(gzip)

export interface Ask { method: string; path: string; query: URLSearchParams; who: string; req: IncomingMessage; res: ServerResponse; params: string[] }
export type Reply = { status?: number; type?: string; body?: string | Buffer; headers?: Record<string, string>; cache?: string; framed?: boolean } | string | void
export type Handler = (a: Ask) => Reply | Promise<Reply>
interface Route { method: string; test: RegExp; run: Handler; kind: Kind }
/** Which allowance of the visitor a route uses. */
export type Kind = 'page' | 'api' | 'write' | 'file' | 'stream'

const routes: Route[] = []
export function route(method: string, pattern: string, kind: Kind, run: Handler) {
  routes.push({ method, kind, run, test: new RegExp('^' + pattern.replace(/\./g, '\\.').replace(/:(\w+)/g, '([^/]+)') + '$') })
}

// ---------------------------------------------------------------- visitors

/** Behind a proxy the last address it added is the visitor. Set TRUST_PROXY to the number of proxies in front. */
const hops = Number(process.env.TRUST_PROXY ?? 0)
export function visitor(req: IncomingMessage): string {
  let ip = req.socket.remoteAddress ?? ''
  if (hops) { const l = String(req.headers['x-forwarded-for'] ?? '').split(',').map(s => s.trim()).filter(Boolean); ip = l[l.length - hops] ?? ip }
  ip = ip.replace(/^::ffff:/, '')
  // one connection at home has a whole block of IPv6 addresses
  return ip.includes(':') ? ip.split(':').slice(0, 4).join(':') : ip
}

class Limits {
  private m = new Map<string, { left: number; at: number }>()
  constructor() { setInterval(() => { const t = Date.now(); for (const [k, v] of this.m) if (t - v.at > 120_000) this.m.delete(k) }, 60_000).unref() }
  /** A bucket that fills up again over a minute. Nobody is cut off for a day, one just waits a moment. */
  take(who: string, kind: string, perMinute: number, cost = 1): boolean {
    const k = kind + who, t = Date.now(), b = this.m.get(k) ?? { left: perMinute, at: t }
    b.left = Math.min(perMinute, b.left + ((t - b.at) / 60_000) * perMinute)
    b.at = t
    this.m.set(k, b)
    if (b.left < cost) return false
    b.left -= cost
    return true
  }
  clear() { this.m.clear() }
}
export const limits = new Limits()
const allowance: Record<Kind, number> = { page: config.limits.pagePerMinute, api: config.limits.apiPerMinute, write: config.limits.writePerMinute, file: 1200, stream: 60 }

// ---------------------------------------------------------------- answers

export const SECURE: Record<string, string> = {
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self' https://api.geckoterminal.com; frame-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff', 'referrer-policy': 'strict-origin-when-cross-origin', 'x-frame-options': 'DENY', 'cross-origin-opener-policy': 'same-origin-allow-popups',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=()', 'strict-transport-security': 'max-age=31536000',
}
/** For the one page that is made to stand inside other websites. Everything else refuses to be framed. */
const { 'x-frame-options': _never, ...open } = SECURE
const FRAMED = { ...open, 'content-security-policy': SECURE['content-security-policy']!.replace("frame-ancestors 'none'", 'frame-ancestors *').replace(" frame-src 'self';", '') }
const packable = (type: string) => /^(text\/|application\/(json|javascript|manifest)|image\/svg)/.test(type)

// Pages and open answers are the same for everybody. While many ask for the same one, it is made and packed once and shared for a moment.
type Packs = Map<string, Promise<Buffer>>
interface Shared { until: number; reply: Promise<Exclude<Reply, string | void> | null>; packs: Packs }
const shared = new Map<string, Shared>()
/** Something was written: nobody gets a page from before it. */
export const fresh = () => shared.clear()
const same = (r: Exclude<Reply, string | void>) => (r.status ?? 200) === 200 && !!r.body && (r.type === undefined || !!r.cache?.startsWith('public'))
const pack = (packs: Packs | undefined, how: string, make: () => Promise<Buffer>) => { let p = packs?.get(how); if (!p) { p = make(); packs?.set(how, p) } return p }

async function send(req: IncomingMessage, res: ServerResponse, r: Exclude<Reply, string | void>, packs?: Packs) {
  const type = r.type ?? 'text/html; charset=utf-8'
  let body = typeof r.body === 'string' ? Buffer.from(r.body) : r.body ?? Buffer.alloc(0)
  const h: Record<string, string | number> = { ...(r.framed ? FRAMED : SECURE), 'content-type': type, 'cache-control': r.cache ?? 'no-cache', ...r.headers }
  if (packable(type) && body.length > 900 && !h['content-encoding']) {
    const takes = String(req.headers['accept-encoding'] ?? '')
    h.vary = 'accept-encoding'
    if (/\bbr\b/.test(takes)) { const raw = body; body = await pack(packs, 'br', () => br(raw, { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } })); h['content-encoding'] = 'br' }
    else if (/\bgzip\b/.test(takes)) { const raw = body; body = await pack(packs, 'gzip', () => gz(raw, { level: 5 })); h['content-encoding'] = 'gzip' }
  }
  h['content-length'] = body.length
  res.writeHead(r.status ?? 200, h as any)
  res.end(req.method === 'HEAD' ? undefined : body)
}
export const json = (v: unknown, status = 200, cache = 'no-store'): Reply => ({ status, type: 'application/json; charset=utf-8', cache, body: JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x)) })
export const go = (to: string, status = 302): Reply => ({ status, headers: { location: to }, body: '', type: 'text/plain' })

export async function readBody(req: IncomingMessage, max: number): Promise<Buffer> {
  const parts: Buffer[] = []
  let n = 0
  for await (const p of req) { n += p.length; if (n > max) throw new Refused('That is too large.', 413); parts.push(p) }
  return Buffer.concat(parts)
}
export async function readJson(a: Ask, max = 40_000): Promise<any> {
  if (!/^application\/json/.test(String(a.req.headers['content-type'] ?? ''))) throw new Refused('Please send JSON.', 415)
  try { const v = JSON.parse((await readBody(a.req, max)).toString('utf8')); if (!v || typeof v !== 'object') throw 0; return v } catch (e) { if (e instanceof Refused) throw e; throw new Refused('That cannot be read.') }
}

// ---------------------------------------------------------------- files

const TYPES: Record<string, string> = { '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json', '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json' }
const PUBLIC = join(root, 'public')
interface File { body: Buffer; packed: Buffer | null; type: string; tag: string; mtime: number }
const files = new Map<string, File>()
export function file(path: string): File | null {
  const full = normalize(join(PUBLIC, path))
  if (!full.startsWith(PUBLIC + '/') || !TYPES[extname(full)] || !existsSync(full)) return null
  const s = statSync(full), have = files.get(full)
  if (!s.isFile()) return null
  if (have && have.mtime === s.mtimeMs) return have
  let body = readFileSync(full)
  const type = TYPES[extname(full)]!
  // a script names the others it needs together with the mark of their content, so an old one is never mixed with a new one
  if (full.endsWith('.js')) body = Buffer.from(body.toString('utf8').replace(/from '\.\/(\w+)\.js'/g, (_m, n) => `from './${n}.js?v=${file(`js/${n}.js`)?.tag ?? '0'}'`))
  const f = { body, type, packed: packable(type) ? brotliCompressSync(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 9 } }) : null, tag: createHash('sha256').update(body).digest('hex').slice(0, 12), mtime: s.mtimeMs }
  files.set(full, f)
  return f
}
/** Address of a file with a mark of its content, so it can be kept for ever and still changes when the file does. */
export const asset = (path: string) => `/${path}?v=${file(path)?.tag ?? '0'}`

function giveFile(a: Ask): boolean {
  if (a.method !== 'GET' && a.method !== 'HEAD') return false
  let p: string
  try { p = decodeURIComponent(a.path) } catch { return false }
  const f = /^\/(css|js|fonts|photos|tokens|logo\.svg|icon-\d+\.png)/.test(p) ? file(p.slice(1)) : null
  if (!f) return false
  const h: Record<string, string> = { etag: `"${f.tag}"` }
  const cache = a.query.has('v') || p.startsWith('/fonts/') ? 'public, max-age=31536000, immutable' : 'public, max-age=3600'
  if (a.req.headers['if-none-match'] === h.etag) { a.res.writeHead(304, { ...h, 'cache-control': cache }); a.res.end(); return true }
  const packed = f.packed && /\bbr\b/.test(String(a.req.headers['accept-encoding'] ?? ''))
  if (packed) { h['content-encoding'] = 'br'; h.vary = 'accept-encoding' }
  void send(a.req, a.res, { body: packed ? f.packed! : f.body, type: f.type, cache, headers: h })
  return true
}

// ---------------------------------------------------------------- serving

let onError: (a: Ask, status: number, text: string) => Reply = (_a, status, text) => ({ status, body: text, type: 'text/plain; charset=utf-8' })
export const errorPage = (f: typeof onError) => { onError = f }
const count = { served: 0, failed: 0, refused: 0 }
export const served = () => ({ ...count })

export async function handle(req: IncomingMessage, res: ServerResponse) {
  let a: Ask | null = null, api = false
  try {
    const u = new URL(req.url ?? '/', 'http://here')
    a = { method: req.method ?? 'GET', path: u.pathname, query: u.searchParams, who: visitor(req), req, res, params: [] }
    count.served++
    if (giveFile(a)) return
    const path = a.path.length > 1 ? a.path.replace(/\/+$/, '') : a.path
    api = /^\/(api|act|burn|key)\//.test(path)
    let other = false
    for (const r of routes) {
      const m = r.test.exec(path)
      if (!m) continue
      if (r.method !== a.method && !(r.method === 'GET' && a.method === 'HEAD')) { other = true; continue }
      if (!limits.take(a.who, r.kind, allowance[r.kind])) { count.refused++; throw new Refused('That was a lot at once. Please wait a moment and try again.', 429) }
      a.params = m.slice(1).map(x => { try { return decodeURIComponent(x) } catch { throw new Refused('Not found.', 404) } })
      const ms = config.limits.sharePageMs
      if (ms && r.method === 'GET' && (r.kind === 'page' || r.kind === 'api')) {
        const k = `${req.headers.host} ${req.url}`, t = Date.now()
        let x = shared.get(k)
        if (!x || x.until < t) {
          if (shared.size > 400) for (const [n, v] of shared) if (v.until < t || shared.size > 800) shared.delete(n)
          const mine: Shared = x = { until: t + 30_000, packs: new Map(), reply: (async () => { const o = await r.run(a!); return typeof o === 'string' ? { body: o } : o ?? null })() }
          shared.set(k, mine)
          // the moment counts from when it is ready; what may not be shared, and what went wrong, is forgotten at once
          mine.reply.then(o => { if (o && same(o)) mine.until = Date.now() + ms; else if (shared.get(k) === mine) shared.delete(k) }, () => { if (shared.get(k) === mine) shared.delete(k) })
        }
        return await send(req, res, (await x.reply) ?? { status: 204, body: '' }, x.packs)
      }
      const out = await r.run(a)
      if (r.method !== 'GET') fresh()
      if (res.headersSent || res.writableEnded) return
      return await send(req, res, typeof out === 'string' ? { body: out } : out ?? { status: 204, body: '' })
    }
    throw new Refused(other ? 'That does not work here.' : 'Not found.', other ? 405 : 404)
  } catch (e) {
    if (res.headersSent) { res.end(); return }
    const known = e instanceof Refused, status = known ? e.status : 500, text = known ? e.message : 'Something went wrong on our side. Please try again in a moment.'
    if (!known) { count.failed++; console.error(new Date().toISOString(), req.method, req.url?.slice(0, 200), e instanceof Error ? e.stack ?? e.message : e) }
    const r = api || !a ? json({ error: text }, status) : onError(a, status, text)
    const more = status === 429 ? { 'retry-after': '10' } : undefined
    await send(req, res, typeof r === 'string' ? { status, body: r } : { ...(r ?? {}), status, headers: { ...(r as any)?.headers, ...more } }).catch(() => res.end())
  }
}

export function serve(port: number, host?: string) {
  const s = createServer((q, r) => void handle(q, r))
  s.requestTimeout = 30_000
  s.headersTimeout = 15_000
  s.keepAliveTimeout = 65_000
  s.maxHeadersCount = 100
  return new Promise<typeof s>(done => s.listen({ port, host, backlog: 4096 }, () => done(s)))
}
