<p align="center"><a href="https://censusscreener.fun"><picture><source media="(prefers-color-scheme: light)" srcset="docs/img/home-light.webp"><img src="docs/img/home-dark.webp" alt="The homepage of Census. An old house front with lit and dark windows, and the words: Every token. And who still runs it." width="100%"></picture></a></p>

<p align="center"><a href="https://censusscreener.fun"><b>censusscreener.fun</b></a> &nbsp;·&nbsp; <a href="https://x.com/CensusScreener">X</a></p>

**Census is a token screener for six chains that also shows who runs each token's page.** Price, chart, trades, holders and checks are free for every token. The full page with logo, text and links comes on when $CENSUS is burned for it. When a developer has sold everything, the page goes to the holders, and they vote on who runs it next.

<p align="center">
<a href="#three-kinds-of-page">Three kinds of page</a> &nbsp;·&nbsp;
<a href="#the-screener">The screener</a> &nbsp;·&nbsp;
<a href="#the-burn">The burn</a> &nbsp;·&nbsp;
<a href="#the-takeover">The takeover</a> &nbsp;·&nbsp;
<a href="#questions-and-calls">Questions and calls</a> &nbsp;·&nbsp;
<a href="#api-client-and-mcp">API, client and MCP</a> &nbsp;·&nbsp;
<a href="#33-ways-to-cheat">33 ways to cheat</a> &nbsp;·&nbsp;
<a href="#run-it">Run it</a>
</p>

> [!NOTE]
> $CENSUS is live on [Flap](https://flap.sh/xlayer/0x8d6AeD4F909a28292D4793E14d59D0569fab7777) on X Layer.
> Coin `0x8d6AeD4F909a28292D4793E14d59D0569fab7777`
> Burn contract [`0xf8b2cc2cba57d987aaead0bb5b4d6b324a1b3cab`](https://www.oklink.com/x-layer/address/0xf8b2cc2cba57d987aaead0bb5b4d6b324a1b3cab)

## Three kinds of page

<picture><source media="(prefers-color-scheme: light)" srcset="docs/img/states-light.webp"><img src="docs/img/states-dark.webp" alt="A closed door for the basic page, a lit window for the full page, and an open door with light falling out for a page that was taken over" width="100%"></picture>

A page says who paid for it: **Dev paid**, **Holders paid** or **Community paid**. Paying does not give the right to write on it, and it never changes a token's place in a list, its checks or its numbers. All rules are in plain English in **[docs/rules.md](docs/rules.md)**, and every number in them comes from one file, [`config/census.json`](config/census.json).

## The screener

<picture><source media="(prefers-color-scheme: light)" srcset="docs/img/board-light.webp"><img src="docs/img/board-dark.webp" alt="The screener with tokens of all six chains" width="100%"></picture>

| Chain | Where the numbers come from |
|:--|:--|
| X Layer | read from the chain, with the coins still on the curves of Flap and Xeno |
| Robinhood Chain, Ethereum, Base | read from the chain |
| Solana | lists, prices, holders and charts by Jupiter, Pump.fun curves and developer wallets read from the chain |
| BNB Chain | prices from the trading pools every few seconds, lists, volume and charts by GeckoTerminal |

Holders are counted by Census for every token it has seen from the first transfer. For older tokens the number comes from Jupiter, GoPlus or GeckoTerminal.

Trending is ranked by how many different wallets trade a token. Volume counts only as far as the liquidity carries it, and a buy and sell in one transaction counts as nothing.

<picture><source media="(prefers-color-scheme: light)" srcset="docs/img/token-light.webp"><img src="docs/img/token-dark.webp" alt="The page of one token with chart, trades and checks" width="100%"></picture>

<details><summary><b>The six checks on every page</b></summary>

&nbsp;

| Check | How it is done |
|:--|:--|
| Can it be sold | a test sale against the live chain, which spends nothing |
| Tax | measured in the same test, for buying and for selling |
| Liquidity | how much there is, and whether it is burned, locked or can be taken out |
| Developer | every wallet of the developer, three steps deep, and what left it |
| Holders | how many, and how much the biggest ten hold |
| Contract | whether the code can be replaced, and whether more tokens can be made |

What cannot be read is called not known.

</details>

## The burn

<picture><source media="(prefers-color-scheme: light)" srcset="docs/img/burn-light.webp"><img src="docs/img/burn-dark.webp" alt="One transaction: the wallet sends OKB, CensusBurner buys on Flap, and what was bought goes to the dead wallet" width="100%"></picture>

One contract, [`CensusBurner.sol`](contracts/src/CensusBurner.sol), with no owner, no pause and no upgrade. It keeps no money between transactions, and an invariant test with random orders checks that after every step.

| What | Price | |
|:--|:--|:--|
| Full page | 1 OKB | by one wallet, or in parts from 0.01 OKB by many |
| Question to the developer | 0.02 OKB | |
| Call | 0.02 OKB | |

```solidity
Order memory o = Order({
    kind: 1,                  // a page. 2 is a question, 3 is a call
    chain: 196,               // the chain the token lives on
    token: bytes32(uint256(uint160(token))),
    ref: 0, payer: 0, refundTo: address(0), exact: false,
    minOut: minOut,           // below this everything is undone
    deadline: uint64(block.timestamp + 600)
});
(uint256 id, uint256 burned) = burner.burn{value: 1 ether}(o);
```

Somebody with money on another chain can pay too. [Relay](https://relay.link) brings it over and the same contract burns it. The price counts as burned only when the tokens have arrived at the dead wallet, so the coin's own trading tax cannot make a burn look larger than it was.

## The takeover

<picture><source media="(prefers-color-scheme: light)" srcset="docs/img/takeover-light.webp"><img src="docs/img/takeover-dark.webp" alt="From the developer to the runner: sold out, the vote opens, 72 hours later the holders have chosen" width="100%"></picture>

Moving tokens to a fresh wallet is not selling, and that wallet is followed. Burning, locking or giving tokens away does not release a page either. Votes are free signatures. They weigh what a wallet held before the release, count for at most 1 percent of the supply, and leave out pools, contracts and the developer.

<details><summary><b>When exactly is a developer sold out</b></summary>

&nbsp;

All of this has to be true for an hour:

- the wallets once held at least 0.5 percent of the supply
- they now hold at most 2 percent of the most they ever held, and at most 0.05 percent of the supply
- at least 80 percent of what left them was sold

The code is in [`src/token/dev.ts`](src/token/dev.ts) and [`src/page/takeover.ts`](src/page/takeover.ts).

</details>

## The second key

<picture><source media="(prefers-color-scheme: light)" srcset="docs/img/second-light.webp"><img src="docs/img/second-dark.webp" alt="The wallet and the second key sign, the contract SecondKey on X Layer checks it, and only then the page changes" width="100%"></picture>

Whoever holds a developer's wallet can change what the page says. A thief, or one day a quantum computer that works out the key behind a signature. So a wallet can add a second key at [/keys](https://censusscreener.fun/keys), and from then on both have to sign.

| | The wallet | The second key |
|---|---|---|
| Signature | ECDSA on secp256k1 | SLH-DSA-SHA2-128s, FIPS 205 |
| Rests on | elliptic curves | hash functions |
| Size of a signature | 65 bytes | 7,856 bytes |
| Lives | in the wallet | in a file its owner keeps |
| Checked by | the site | X Layer, in `SecondKey.sol` |

The contract calls the signature check that X Layer has built in at `0x786C617965720000000000000000000000000101`. It is at [`0xab25…0947`](https://www.oklink.com/x-layer/address/0xab25d20a761ea50fcbf192d31e7c21d34e6e0947), has no owner and keeps no money. What a key has signed can be read at `/api/v1/keys/:wallet`, with the full text behind every hash, so anybody can do the check again:

```bash
node scripts/check-seal.ts 0xTheTransaction
```

## Questions and calls

**A question** costs a small burn and stays on the page, answered or not. The answer is signed by the developer's wallet or by the runner, and the signed text contains the question, so it cannot be moved under another one.

**A call** says that a token will go up. Census saves the price at that block and measures it after 24 hours and after 7 days, each time on the average of half an hour. Good and bad calls stay on the record of the wallet.

| | |
|:--|:--|
| Entry price | the higher one of now and the average of the last half hour |
| A gain | counts for 300 percent at most, and not at all when the liquidity has more than halved |
| The ranking | needs 5 measured calls on 3 tokens |

## A live chart on any website

One line of HTML puts the chart of a token on another site, with its price, market cap, liquidity, volume and holders, live. [censusscreener.fun/embed](https://censusscreener.fun/embed) writes the line.

```html
<iframe src="https://censusscreener.fun/embed/xlayer/0xToken?theme=dark" title="Live price chart"
        width="100%" height="520" style="border:0;border-radius:8px" loading="lazy"></iframe>
```

| Option | Values |
|:--|:--|
| `theme` | `dark`, `light`, or `auto`, which follows the visitor's device |
| `view` | `chart`, or `bar` for a slim price bar with `height="76"` |

The frame is the only page of Census that other sites can frame. It has no wallet code, no forms and no cookies, and its links open in a new tab. The code is in [`src/web/embed.ts`](src/web/embed.ts).

## API, client and MCP

Everything the pages show can be read without an account.

```sh
curl "https://censusscreener.fun/api/v1/tokens?list=trending&chain=xlayer&limit=5"
curl "https://censusscreener.fun/api/v1/tokens/xlayer/0xToken/checks"
```

<details><summary><b>All paths</b></summary>

&nbsp;

| Path under `/api/v1` | Gives |
|:--|:--|
| `/chains` | the six chains |
| `/tokens` | the lists: trending, new, curve, top |
| `/search?q=` | tokens by name, ticker or address |
| `/tokens/:chain/:address` | one token |
| `…/trades` `…/candles` `…/holders` | what its page shows |
| `…/checks` `…/developer` | the six checks, and every move of the developer |
| `…/page` `…/questions` `…/calls` `…/history` | who paid, who writes, what was asked and said |
| `/burns` `/burns/:tx` | totals and receipts |
| `/calls` `/callers` `/callers/:wallet` | calls and records |

</details>

**[census-client](https://www.npmjs.com/package/census-client)** is a typed client without dependencies. Its code is in [packages/client](packages/client).

```sh
npm install census-client
```

```ts
import { Census } from 'census-client'

const census = new Census()
const [first] = await census.tokens({ list: 'trending', chain: 'xlayer' })
const { checks } = await census.checks(first.chain, first.address)
```

**[census-client-mcp](https://www.npmjs.com/package/census-client-mcp)** is an MCP server with twelve tools, so an AI assistant can look a token up, read its checks and see what the developer did. It holds no key and cannot send anything. Its code is in [packages/mcp](packages/mcp).

```sh
npx census-client-mcp
```

## 33 ways to cheat

Each of these is a test that tries the trick. The numbers are the names of the tests in [`test/`](test).

| The trick | What happens | Test |
|:--|:--|:--|
| Move everything to a fresh wallet and say "I never sold" | the wallet is followed | `cheat 1` |
| Sell through a second and a third wallet | it counts as the developer's sale | `cheat 2` |
| Keep a crumb so the page is never released | a crumb counts as nothing | `cheat 3` |
| Write the developer's name into somebody else's payment | the name shows as unproven and earns no label | `cheat 6` |
| Pay for a token's page and put a scam link on it | paying gives no right to write | `cheat 9` |
| Vote, move the tokens, vote again | the weight is the balance at a block in the past | `cheat 15` |
| Decide a vote with one huge wallet | 1 percent of the supply at most, and ten wallets have to vote | `cheat 17` |
| Win the vote, then sell out | the runner loses the page the same way | `cheat 19` |
| Move a good answer under a bad question | the signature contains the question | `cheat 23` |
| Call a token right after it jumped | the worse of two prices counts | `cheat 25` |
| Trade with oneself until the token trends | wallets count, and volume is capped by liquidity | `cheat 30` |
| Write code into a token's name | it is shown as text | `cheat 32` |

<details><summary><b>And on the burn contract</b></summary>

&nbsp;

| The trick | Test |
|:--|:--|
| Trade around a burn to take a part of it | `test_sandwich_is_refused`, `test_sandwich_on_the_real_pool` |
| Two people pay the last part at once | `test_two_last_parts_at_once_keep_their_rate_protection` |
| Enter a second time through the coin or the portal | `test_reentering_through_the_coin`, `test_reentering_through_the_portal` |
| Use up somebody's payment number | `test_a_reference_counts_once_per_payer` |
| Put a wrong pool in place of the real one | `test_pool_that_is_not_our_pair_is_never_stored` |
| Leave money in the contract | `test_okb_cannot_be_left_here`, `invariant_holds_nothing` |

`contracts/test/Fork.t.sol` runs the whole life of a coin on the real Flap contracts, from the curve to the pool.

</details>

What was looked at and what stays open is written down in **[docs/security-review.md](docs/security-review.md)**.

## Run it

Node 24 or newer. There is no build step.

```sh
git clone https://github.com/CensusScreener/census && cd census
npm ci --ignore-scripts
npm start                    # http://localhost:3800
```

The first start reads the last 24 hours of each chain, which takes some minutes.

<picture><source media="(prefers-color-scheme: light)" srcset="docs/img/system-light.webp"><img src="docs/img/system-dark.webp" alt="Six chains go into one Node process with one SQLite file, which serves the site, the API, the client and the MCP server" width="100%"></picture>

<details><summary><b>Where things are</b></summary>

&nbsp;

| Folder | What is in it |
|:--|:--|
| [`src/chain`](src/chain) [`src/source`](src/source) | readers for the chains and for the public sources |
| [`src/market`](src/market) | pools, trades, candles and the lists |
| [`src/token`](src/token) | holders, checks and what a developer did |
| [`src/burn`](src/burn) | quotes, receipts and payments from other chains |
| [`src/page`](src/page) | page texts, pictures, votes, questions, calls and the filter |
| [`src/web`](src/web) [`public`](public) | the site, the API and the pictures in shared links |
| [`contracts`](contracts) | the burn contract and its tests |
| [`packages`](packages) | the client and the MCP server |

</details>

```sh
npm run check && npm test          # types, and 111 tests
cd contracts && forge test         # 39 tests, some on a copy of X Layer
```

Hosting, daily copies and how the burn contract is deployed are in **[docs/running.md](docs/running.md)**.

## Licence

[MIT](LICENSE). The typeface is Overused Grotesk under the [SIL Open Font License](public/fonts/LICENSE.txt), and the picture model has [its own licence](models/pictures/LICENSE). Solana is powered by [Jupiter](https://jup.ag), and the lists of BNB Chain by [GeckoTerminal](https://www.geckoterminal.com).

Tokens can lose all their value. You trade at your own risk.
