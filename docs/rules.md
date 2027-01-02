# The rules

Every number here comes from `config/census.json`. The site reads the same file, so the text on the site and the rules cannot drift apart.

## What is free and what is not

- Price, chart, trades, volume, liquidity, market cap, holders, checks, search, lists, filters, watchlist and alerts are free for every token.
- A burn switches on the full page of a token: logo, banner, text and links.
- A question to the developer costs a small burn. So does a call.
- Nothing else costs anything. Paying never changes a token's place in a list, its checks, its history or its numbers.

## Prices

| What | OKB |
|---|---|
| Full page | 1, by one wallet or by many together |
| Smallest part | 0.01 |
| Question | 0.02 |
| Call | 0.02 |

The OKB buys $CENSUS and the same transaction delivers what was bought to the dead wallet. The coin's trading tax applies to this buy as to any other. A burn cannot be taken back, also not a part of a page that nobody finishes. The prices are fixed in the contract. A new price means a new contract, and pages half paid on the old one can still be finished there.

If two people pay the last part at the same moment, the second one pays only what is still missing and gets the rest back. If nothing is missing, their transaction fails and only the network fee is gone.

## Who paid

- **Dev paid**: wallets of the developer burned the whole price.
- **Holders paid**: wallets that held the token when they paid burned at least two thirds of it.
- **Community paid**: everybody else.

A wallet counts as the payer when it sent the transaction, or when it signed for the payment before it was sent from another chain. A name somebody else wrote into a transaction is shown as unproven and earns no label.

## Who writes on a page

1. The wallet that made the token. It can name more wallets, and each of them has to sign too.
2. If the developer never writes anything, somebody who paid a part can propose a page. It goes live when at least 5 holders accept it within 24 hours and more votes are for it than against.
3. After a takeover, the runner the holders chose.

Paying does not give the right to write. Every version stays in the public history. Words and pictures go through a filter first: links that try to trick, invitations to private chats, private data, abuse and nude pictures are refused.

## The second key

- The wallet that runs a page can add a second key. It is an SLH-DSA-SHA2-128s key (FIPS 205), made in the browser and saved by its owner. Census never gets it.
- From then on a changed page, an answer, and naming another wallet count only when the wallet and the key have both signed. Wallets the developer has named need the developer's key too.
- The key signs the SHA-256 of the whole signed text. `SecondKey.sol` on X Layer checks the signature with the chain's built-in function at `0x786C617965720000000000000000000000000101` and keeps the result. Only then is anything written.
- One key covers every page of that wallet on the five EVM chains. Solana wallets cannot have one, because the contract checks the signature of an EVM wallet.
- A lost key is removed seven days after the wallet has asked for it. The page says so all the time, and the key can stop it.
- When X Layer does not answer, a page with a second key stays as it is.
- When a developer has sold everything, the page goes to the holders as always, and the developer's key has no say any more. A runner can add one of their own.

## When a developer has sold everything

- The developer's wallets are the one that made the token and, when it moved a meaningful part to fresh wallets, those wallets too, up to three steps away. Moving tokens is not selling.
- It counts as sold out when its wallets once held at least 0.5 percent of the supply, now hold at most 2 percent of the most they held and at most 0.05 percent of the supply, and at least 80 percent of what left was sold.
- That has to stay so for an hour. Then the page is released and a vote opens.
- Burned, given away or put into a contract is not selling. A page is not released for that.

## The vote

- Any holder can stand for 48 hours. Voting ends after 72 hours. Both are free signatures and no token leaves a wallet.
- A vote weighs what the wallet held at the block of the release and 24 hours before it, whichever is less.
- No wallet counts for more than 1 percent of the supply.
- Pools, contracts and the developer's wallets have no vote.
- At least 10 wallets have to vote. The winner needs more than half of the counted votes and at least 5 wallets.
- If nobody wins, the page stays readable and holders can open another vote after 7 days.
- After 30 days, 10 holders together can ask for a new vote. A runner who sells out loses the page the way the developer did.

On Solana and BNB Chain old balances cannot be read for free. There the balance is taken when the vote is cast and checked again at the end.

## Questions

A question has 10 to 280 characters, is shown at once and stays, answered or not. The developer's wallet or the runner answers with a signature, and the signed text can be checked by anybody. A question that breaks the rules is replaced by a line that says why, and the receipt of its burn stays.

## Calls

- A call counts when the token has at least $5,000 of liquidity, is an hour old and has 30 holders. The site says so before anything is paid.
- The entry price is the higher one of the price at that block and the average of the half hour before.
- The result is measured after 24 hours and after 7 days, each time on the average of half an hour, and the two are averaged. The highest point in between does not count.
- A gain counts for at most 300 percent. When the liquidity has more than halved, there is no gain. When it is practically gone, the call lost everything.
- The same wallet can call the same token once in 24 hours. Calls on one's own token are shown but do not count.
- Nothing can be edited or removed. The ranking shows wallets with at least 5 measured calls on 3 tokens and pulls short records towards zero.

## Reports

Three wallets that hold the token, or have burned here before, can hide a picture or a link of its page for 72 hours, until it has been looked at. Numbers, checks, questions, calls and history cannot be hidden by a report.
