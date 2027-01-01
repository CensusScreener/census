// A typed client for the public API of Census. It only reads. No dependencies, works in Node 20+ and in browsers.

export type Chain = 'xlayer' | 'solana' | 'robinhood' | 'ethereum' | 'base' | 'bnb'
export type List = 'trending' | 'new' | 'curve' | 'top'
export type Step = 60 | 300 | 900 | 3600 | 14400 | 86400
/** Amounts in the smallest unit are text, dollars are numbers, times are Unix seconds. */
export interface Token {
  id: number; chain: Chain; chain_id: number; address: string; name: string; symbol: string; decimals: number; supply: string; burned: string; created_at: number | null
  launchpad: string | null; on_curve: boolean; curve_progress: number | null
  price_usd: number | null; price_at: number | null; change_5m: number | null; change_1h: number | null; change_6h: number | null; change_24h: number | null
  volume_24h_usd: number; buys_24h: number; sells_24h: number; traders_24h: number; liquidity_usd: number | null; market_cap_usd: number | null; holders: number | null; top10_percent: number | null
  page: { full: boolean; status: string }; source: 'chain' | 'jupiter' | 'geckoterminal'; url: string
}
export interface ChainInfo { chain: Chain; id: number; name: string; coin: string; read_from: 'chain' | 'jupiter' | 'geckoterminal' }
export interface Trade { at: number; side: 'buy' | 'sell'; usd: number; amount: string; price_usd: number; wallet: string | null; tx: string; url: string }
export interface Candles { step: Step; candles: [time: number, open: number, high: number, low: number, close: number, volume: number][]; /** Older ones are on their way. Ask again in a few seconds. */ more: boolean }
export interface Holders { holders: number | null; top10_percent: number | null; counted_by: 'census' | 'public source' | null; biggest: { wallet: string; amount?: string; percent: number | null }[] }
export interface Check { id: string; title: string; mark: string; text: string; more: string | null }
export interface Checks { read_at: number; checks: Check[] }
export interface DeveloperMove { kind: string; amount: string; from: string; to: string | null; at: number | null; tx: string }
export interface Developer {
  wallet: string | null; state: string; found_from?: string | null; wallets_followed?: string[]; state_since?: number | null; held_at_most?: string; holds?: string; sold?: string; burned?: string; in_contracts?: string
  whole_history_read?: boolean; moves?: DeveloperMove[]
}
export interface PageInfo {
  full: boolean; on_since: number | null; paid_by: 'dev' | 'holders' | 'community' | null; okb_burned: string; okb_needed: string | null; run_by: string; runner: string | null; released_at: number | null
  content: { text: string; logo: string | null; banner: string | null; links: { kind: string; url: string }[]; written_by: string | null; role: string; at: number } | null
  vote: { state: 'open' | 'won' | 'none'; opened: number; stand_until: number; closes: number; block: number | null; candidates: { wallet: string; words: string; wallets: number; weight: string }[] } | null
  parts: { payer: string; proven: boolean; held_the_token: boolean | null; okb: string; tx: string; at: number }[]
}
export interface Question { id: number; asker: string; question: string | null; removed: string | null; asked_at: number; tx: string; answer: { text: string; by: string; role: string; at: number; signed_text: string; signature: string } | null }
export interface Call { id: number; chain: Chain; token: string; caller: string; at: number; block: number; entry_usd: number | null; liquidity_usd: number | null; result_first: number | null; result: number | null; own_token: boolean; counts: boolean; why_not: string | null; tx: string }
export interface Caller { wallet: string; calls: number; measured: number; tokens: number; average_percent: number | null; above_entry: number; best_percent: number | null; worst_percent: number | null; ranked: boolean }
export interface Event { at: number; kind: string; text: string; wallet: string | null; tx: string | null }
export interface Burn { id: string; for: 'page' | 'question' | 'call'; chain: string; token: string; payer: string; payer_proven: boolean; okb: string; burned: string; usd: number | null; tx: string; block: number; at: number }
export interface Burns { coin: string | null; contract: string | null; burned: string; okb: string; count: number; wallets: number; burns: Burn[] }

export interface TokenQuery {
  list?: List; chain?: Chain; sort?: string; order?: 'asc' | 'desc'; limit?: number; page?: number
  min_liquidity?: number; min_volume?: number; min_holders?: number; /** seconds */ max_age?: number; launchpad?: string; full_page?: boolean
}

export class CensusError extends Error {
  status: number
  /** Seconds to wait, when there were too many requests. */
  retryAfter: number | null
  constructor(message: string, status: number, retryAfter: number | null) { super(message); this.name = 'CensusError'; this.status = status; this.retryAfter = retryAfter }
}
export interface Options { /** Milliseconds until a request is given up. 20 seconds if left out. */ timeout?: number; /** How often a busy answer is tried again. Twice if left out. */ retries?: number; fetch?: typeof fetch }

export class Census {
  readonly url: string
  private o: Options
  /** `url` is the address of the site, for example the one you read this on. */
  constructor(url: string, options: Options = {}) {
    if (!/^https?:\/\//.test(url ?? '')) throw new TypeError('Please give the address of the site, starting with https://')
    this.url = url.replace(/\/+$/, '')
    this.o = options
  }

  private async get<T>(path: string, query: object = {}): Promise<T> {
    const q = new URLSearchParams()
    for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null) q.set(k, String(v))
    const at = `${this.url}/api/v1${path}${q.size ? '?' + q : ''}`
    for (let i = 0; ; i++) {
      const r = await (this.o.fetch ?? fetch)(at, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(this.o.timeout ?? 20_000) })
      const body = (await r.json().catch(() => null)) as any
      if (r.ok && body !== null) return body as T
      const wait = Number(r.headers.get('retry-after')) || null
      if ((r.status === 429 || r.status === 503) && i < (this.o.retries ?? 2) && (wait ?? 1) <= 30) { await new Promise(done => setTimeout(done, (wait ?? 1 + i) * 1000)); continue }
      throw new CensusError(body?.error ?? `The site answered with ${r.status}`, r.status, wait)
    }
  }
  private of(chain: string, address: string, what = '') { return `/tokens/${encodeURIComponent(chain)}/${encodeURIComponent(address)}${what}` }

  chains() { return this.get<ChainInfo[]>('/chains') }
  async tokens(q: TokenQuery = {}) { return (await this.get<{ tokens: Token[] }>('/tokens', q)).tokens }
  async search(q: string, o: { chain?: Chain; limit?: number } = {}) { return (await this.get<{ tokens: Token[] }>('/search', { q, ...o })).tokens }
  token(chain: Chain, address: string) { return this.get<Token>(this.of(chain, address)) }
  async trades(chain: Chain, address: string, limit?: number) { return (await this.get<{ trades: Trade[] }>(this.of(chain, address, '/trades'), { limit })).trades }
  candles(chain: Chain, address: string, step: Step = 300, limit?: number) { return this.get<Candles>(this.of(chain, address, '/candles'), { step, limit }) }
  holders(chain: Chain, address: string, limit?: number) { return this.get<Holders>(this.of(chain, address, '/holders'), { limit }) }
  checks(chain: Chain, address: string) { return this.get<Checks>(this.of(chain, address, '/checks')) }
  developer(chain: Chain, address: string) { return this.get<Developer>(this.of(chain, address, '/developer')) }
  page(chain: Chain, address: string) { return this.get<PageInfo>(this.of(chain, address, '/page')) }
  async questions(chain: Chain, address: string) { return (await this.get<{ questions: Question[] }>(this.of(chain, address, '/questions'))).questions }
  async callsOn(chain: Chain, address: string) { return (await this.get<{ calls: Call[] }>(this.of(chain, address, '/calls'))).calls }
  async history(chain: Chain, address: string) { return (await this.get<{ history: Event[] }>(this.of(chain, address, '/history'))).history }
  burns(limit?: number) { return this.get<Burns>('/burns', { limit }) }
  async burn(tx: string) { return (await this.get<{ burns: Burn[] }>('/burns/' + encodeURIComponent(tx))).burns }
  async callers(limit?: number) { return (await this.get<{ callers: Caller[] }>('/callers', { limit })).callers }
  caller(wallet: string) { return this.get<Caller & { list: Call[] }>('/callers/' + encodeURIComponent(wallet)) }
  async calls(limit?: number) { return (await this.get<{ calls: Call[] }>('/calls', { limit })).calls }

  /** New burns as they happen. Runs until `signal` stops it, and connects again by itself. */
  async *live(signal?: AbortSignal): AsyncGenerator<Burn> {
    for (let pause = 1000; !signal?.aborted; pause = Math.min(pause * 2, 30_000)) {
      try {
        const r = await (this.o.fetch ?? fetch)(this.url + '/live?burns', { headers: { accept: 'text/event-stream' }, signal: signal ?? null })
        if (!r.ok || !r.body) throw new CensusError(`The site answered with ${r.status}`, r.status, null)
        const reader = r.body.pipeThrough(new TextDecoderStream()).getReader()
        let text = ''
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          text += value
          for (let i; (i = text.indexOf('\n\n')) >= 0; text = text.slice(i + 2)) {
            const block = text.slice(0, i), name = /^event: ?(.*)$/m.exec(block)?.[1], data = /^data: ?(.*)$/m.exec(block)?.[1]
            pause = 1000
            if (name === 'burn' && data) yield JSON.parse(data) as Burn
          }
        }
      } catch (e) { if (signal?.aborted) return; if (e instanceof CensusError && e.status < 500 && e.status !== 429) throw e }
      await new Promise(done => setTimeout(done, pause))
    }
  }
}
