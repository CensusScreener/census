// Speed and load, against a site that is already running and reading real chains.
//   node test/live/load.ts http://127.0.0.1:3852 [visitors] [seconds]
// Start the site with TRUST_PROXY=1, so that every made up visitor counts as one of its own.
const site = process.argv[2]!, visitors = Number(process.argv[3] ?? 300), seconds = Number(process.argv[4] ?? 30)
const get = (path: string, n: number, init: RequestInit = {}) => fetch(site + path, { ...init, headers: { 'x-forwarded-for': `10.${n >> 16 & 255}.${n >> 8 & 255}.${n & 255}`, 'accept-encoding': 'gzip', ...init.headers } })
const pct = (l: number[], p: number) => l.length ? l.sort((a, b) => a - b)[Math.min(l.length - 1, Math.floor(l.length * p))]! : 0
const tokens = ((await (await get('/api/v1/tokens?limit=100', 1)).json()) as any).tokens as any[]
const local = tokens.filter(t => t.source === 'chain'), pick = <T>(l: T[]) => l[Math.floor(Math.random() * l.length)]!

console.log('one at a time, in milliseconds')
for (const p of ['/', '/board', '/board?tab=new', '/search?q=dog', local[0]?.url ?? '/burns', '/takeover', '/api/v1/tokens?limit=100', '/css/site.css']) {
  const l: number[] = []
  let size = 0
  for (let i = 0; i < 15; i++) { const a = performance.now(), r = await get(p, 2 + i); size = (await r.arrayBuffer()).byteLength; l.push(performance.now() - a); if (!r.ok) throw new Error(p + ' ' + r.status) }
  console.log(`  ${p.slice(0, 40).padEnd(42)} middle ${pct(l, 0.5).toFixed(0).padStart(4)}   slowest ${pct(l, 1).toFixed(0).padStart(4)}   ${(size / 1024).toFixed(0)} kB`)
}

console.log(`${visitors} visitors for ${seconds} seconds, each with a live stream, opening something about every 3 seconds`)
const times: number[] = [], charts: number[] = [], codes = new Map<number | string, number>(), end = Date.now() + seconds * 1000, streams = new AbortController()
let news = 0, open = 0
await Promise.all(Array.from({ length: visitors }, async (_, n) => {
  await new Promise(r => setTimeout(r, Math.random() * 3000))
  const ids = Array.from({ length: 30 }, () => pick(tokens).id).join(',')
  void get('/live?ids=' + ids, 1000 + n, { signal: streams.signal }).then(async r => { open++; for await (const c of r.body as any) news += c.length }).catch(() => {})
  while (Date.now() < end) {
    const t = pick(local.length ? local : tokens), at = pick(['/board', '/board', '/board?tab=new', '/', `/t/${t.chain}/${t.address}`, `/t/${t.chain}/${t.address}`, `/api/v1/tokens/${t.chain}/${t.address}/candles?step=60`, '/search?q=' + t.symbol.slice(0, 3)]), a = performance.now()
    try { const r = await get(at, 1000 + n, { signal: AbortSignal.timeout(15_000) }); await r.arrayBuffer(); (/candles|search/.test(at) ? charts : times).push(performance.now() - a); codes.set(r.status, (codes.get(r.status) ?? 0) + 1) } catch (e) { const why = (e as any).cause?.code ?? (e as Error).name; codes.set(why, (codes.get(why) ?? 0) + 1) }
    await new Promise(r => setTimeout(r, 1500 + Math.random() * 3000))
  }
}))
const h = (await (await get('/health', 1)).json()) as any
console.log(`  ${times.length} pages, ${(times.length / seconds).toFixed(0)} a second. middle ${pct(times, 0.5).toFixed(0)}, 95 of 100 under ${pct(times, 0.95).toFixed(0)}, slowest ${pct(times, 1).toFixed(0)}`)
console.log(`  ${charts.length} charts and searches, some of them asked from a public source first. middle ${pct(charts, 0.5).toFixed(0)}, 95 of 100 under ${pct(charts, 0.95).toFixed(0)}`)
console.log('  answers', Object.fromEntries(codes), 'streams', open, 'news', Math.round(news / 1024), 'kB')
console.log('  memory', h.memory_mb, 'MB, behind', h.chains.map((c: any) => `${c.chain} ${c.seconds_behind}`).join(', '))
streams.abort()
process.exit(0)
