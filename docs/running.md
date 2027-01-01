# Running Census

Node 24 or newer. No build step.

```sh
npm ci --omit=dev --ignore-scripts
DATA_DIR=/data TRUST_PROXY=1 npm start
```

Or with the `Dockerfile`: one container, one volume on `/data`, one instance. The database is a single file, so two instances on the same volume do not work. Two gigabytes of memory are right, one is too little.

`.env.example` lists every setting. `/health` says how far behind each chain is and answers for the host's own check.

The first start reads the last 24 hours of each chain. That takes some minutes, and the lists of GeckoTerminal stand in meanwhile.

## The coin

After $CENSUS has been launched on Flap on X Layer, one command deploys the burn contract and writes both addresses into `config/census.json`:

```sh
node scripts/deploy.ts 0xTheCoin
```

It asks for the key of the paying wallet, shows the cost and the prices, and checks the coin first. The prices in the contract are the ones in the config at that moment, for good. Restart the site afterwards. `coin.buyUrl` is where the Buy button leads.

The coin's tax waits in a contract of Flap until somebody calls `dispatch()` on it. With `PAYOUT_KEY` set, the site looks every ten minutes and does it once 0.05 OKB has come together. That wallet needs a little OKB for network fees and should hold nothing else. Where the money goes was fixed at launch and does not depend on who calls.

To change prices later: change them in the config and run the same command again. The new contract is added, the old one stays readable, and pages half paid on it can be finished there.

## Every day

| What | How |
|---|---|
| Reports | `DATA_DIR=/data node scripts/review.ts` |
| Copies | made once a day into `/data/backups`, the last 14 are kept |
| Bringing one back | stop the site, `DATA_DIR=/data node scripts/restore.ts /data/backups/<file>` into an empty database |

Copies hold what no chain can give back: page texts, pictures, votes, questions, calls and reports. Burns and prices are read again.

## Tests

```sh
npm run check
npm test
cd contracts && forge test
PATH=$PATH:~/.foundry/bin node test/live/trial.ts     # the whole life of a coin on a local copy of X Layer
node test/live/load.ts http://127.0.0.1:3800          # speed and load of a running site
```
