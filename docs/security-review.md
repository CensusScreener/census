# Security review

Written by the people who built it. Nobody from outside has looked at the code yet. Read it as a list of what was checked and what is left, not as a promise.

## The burn contract

`contracts/src/CensusBurner.sol`, one file, no libraries, compiled with Solidity 0.8.28.

### What it can and cannot do
- It has no owner, no pause, no upgrade and no function that changes a price, a route or a receiver.
- It never keeps money between transactions. An invariant test with random orders checks that after every step.
- Bought $CENSUS goes to `0x…dEaD`, which nobody has a key to. What counts as burned is the change of that wallet's balance, so a transfer tax cannot make a burn look larger than it was.
- What is not spent goes back in the same transaction. If the refund fails, everything is undone.

### What was looked at
| Point | Result |
|---|---|
| Entering a second time through the coin, the portal or the refund | One flag for the whole contract. Tested with a coin and a portal that try it |
| Price moved between looking and paying | `minOut` and `deadline` in every order. When less is spent than was sent, the same rate is asked for the smaller amount, rounded up |
| Two last parts at once | The second pays only what is missing. A page can never be paid beyond its price (invariant) |
| Fake pool | The pool is taken from the Flap portal, checked to be a pair of $CENSUS and wrapped OKB, and then kept for good |
| Pair fee | The contract tries the known fees from low to high. The pair itself refuses an output that is too high. An unknown fee reverts and the money stays with the payer |
| Arithmetic | Checked by the compiler. A huge `minOut` overflows and reverts |
| Tokens that return nothing or false | Both handled |
| Large return data on refunds | Not copied |
| Naming somebody else as payer | Allowed, because a payment from another chain is delivered by somebody else. The event has both, `sender` and `payer`, and readers must not take the name as proof. The site does not |

### What stays
1. **Flap can change its portal.** As long as $CENSUS is on the curve, burns go through the portal, which is Flap's contract and can be upgraded by Flap. If it changed its interface, burns would fail and nobody would lose money. Once the coin is in its pool and the first burn after that has gone through, the portal is not used any more.
2. **Pools that are not a plain pair.** If the coin moved to another kind of pool, burns keep going through the portal for as long as Flap supports that.
3. **Up to 3 percent can be taken by somebody who trades around a burn.** That is the slippage the site puts into orders.
4. **Small parts can annoy.** Somebody can pay the smallest part right before a payment from another chain, which then does not fit any more and is returned. It costs them that part each time.
5. **OKB or tokens forced into the contract** stay there for ever. They change no number.

## The second key

`contracts/src/SecondKey.sol`, one file, no libraries. It has no owner, no pause, no upgrade, and it takes no money.

| Point | Result |
|---|---|
| A stolen wallet tries to change a page | Refused. The site asks the contract before it writes, and the contract knows only what the key has signed |
| A stolen wallet names a wallet of its own, then uses that one | Naming a wallet needs the key as well |
| A stolen wallet replaces the key | A second key cannot be added over the first. Removing needs the key, or seven days in which the key can say stop |
| A signature is used twice | Every number that is signed contains the chain, the contract, the wallet and a counter that goes up each time |
| A signature for one change is used for another | The key signs the SHA-256 of the whole text. One letter more is another change |
| Somebody puts a key on a wallet that is not theirs | The wallet signs the key it adds, and the key signs the wallet |
| X Layer does not answer | Nothing is written. There is no way around it |
| A wrong signature costs the site money | Each call is tried out first and only sent when it would go through, with a limit for each visitor and a highest price |

### What stays
1. **The browser page that makes the key comes from this site.** Somebody who took over the site could serve another one. The code is open and a key can be made with any SLH-DSA tool.
2. **The wallet's own signature is not quantum-safe**, and neither are its tokens. The second key protects the page.
3. **The seven days can be used by a thief when the owner does not look.** The page shows it all that time.
4. **The chain's built-in function is trusted.** It was tested with right and wrong signatures, and its answers match an independent library.

## The site

| Point | Result |
|---|---|
| Foreign text | Names, texts, links and questions are escaped everywhere. The page allows only its own scripts, no inline ones, and cannot be framed |
| Pictures | Decoded and written new, size limits before decoding, worked on in a separate thread. Nothing a visitor uploads is served as it came |
| Fetching for others | The server only asks addresses from the config and fixed gateways. It never opens an address a visitor typed |
| Signatures | Plain text with the action, token, chain, wallet, time and a fingerprint of the content. Valid for minutes, used once. No approval and no transaction is ever hidden in one |
| Accounts | None. No cookies, no sessions, no passwords |
| Payments | Prepared by the server, tried out as a read-only call, shown, then signed in the wallet. The chain decides whether something was paid, never the browser |
| Database | Every value is bound, no text is put into a query |
| Too many requests | Limits per visitor on reading, writing, pictures and streams. No limit that one visitor could use up for all |
| Files | Only names inside the public folder |
| Packages | Six, pinned, no install scripts. `npm audit` found nothing on 31 December 2026 |
| Secrets | The server needs none. The deploy script asks for a key, uses it once and does not write it anywhere |

### What stays
1. A flood from many addresses has to be stopped by the host in front.
2. `TRUST_PROXY` has to match the host. Too low, and all visitors share one limit. Too high, and a visitor can invent addresses.
3. Contract wallets cannot sign on the site, because only plain wallet signatures are checked. They can pay.
4. The picture filter is a small model. It misses things, and it was tested with harmless pictures only.
5. The site trusts the public nodes it reads. Several are asked in turn, but their answers are not compared with each other. Own nodes can be set.
6. The database is one file on one machine. A copy is made every day, and what is on the chain can be read again.
