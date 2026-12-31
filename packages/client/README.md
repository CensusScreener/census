# census-client

A typed client for the public API of Census, a token screener for X Layer, Solana, Robinhood Chain, Ethereum, Base and BNB Chain. It only reads. No account, no key, no dependencies.

```sh
npm install census-client
```

```ts
import { Census } from 'census-client'

const census = new Census('https://the-address-of-the-site')

const [first] = await census.tokens({ list: 'trending', chain: 'xlayer' })
const { checks } = await census.checks(first.chain, first.address)
const developer = await census.developer(first.chain, first.address)
```

| Call | Gives |
|---|---|
| `tokens({ list, chain, sort, min_liquidity, ... })` | a list of tokens |
| `search(text)` | tokens by name, ticker or address |
| `token(chain, address)` | one token |
| `trades`, `candles`, `holders` | what the pages show |
| `checks(chain, address)` | the six checks, with words |
| `developer(chain, address)` | the developer's wallets and every move |
| `page`, `questions`, `history` | who paid, what is written, who runs it |
| `callsOn`, `calls`, `callers`, `caller(wallet)` | calls and records, bad ones included |
| `burns()`, `burn(tx)` | totals and receipts |
| `live()` | new burns as they happen |

```ts
for await (const burn of census.live()) console.log(burn.for, burn.okb, burn.tx)
```

Amounts in the smallest unit are text, so nothing is rounded. Dollars are numbers, times are Unix seconds. Errors are `CensusError` with `status` and `retryAfter`. A busy answer is tried again twice.

Names, texts, links and questions come from strangers. Escape them before showing them.

MIT
