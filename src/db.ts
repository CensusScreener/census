// One SQLite file. Exact token amounts are TEXT, dollars and prices are REAL.
import { DatabaseSync, type StatementSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { dataDir } from './config.ts'

const schema = `
CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS tokens(
  id INTEGER PRIMARY KEY, chain INTEGER NOT NULL, address TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '', symbol TEXT NOT NULL DEFAULT '', decimals INTEGER NOT NULL DEFAULT 18, supply TEXT NOT NULL DEFAULT '0', gone TEXT NOT NULL DEFAULT '0',
  created_at INTEGER, created_block INTEGER, seen_at INTEGER NOT NULL,
  pad TEXT, pad_state TEXT, pad_progress REAL, pad_meta TEXT, creator TEXT,
  source TEXT NOT NULL DEFAULT 'chain', ledger INTEGER NOT NULL DEFAULT 0,
  pool INTEGER, price REAL, price_at INTEGER, liquidity REAL, mcap REAL, holders INTEGER, top10 REAL,
  ch5m REAL, ch1h REAL, ch6h REAL, ch24h REAL, vol5m REAL DEFAULT 0, vol1h REAL DEFAULT 0, vol6h REAL DEFAULT 0, vol24h REAL DEFAULT 0,
  buys24h INTEGER DEFAULT 0, sells24h INTEGER DEFAULT 0, traders24h INTEGER DEFAULT 0, last_trade INTEGER, stats_at INTEGER DEFAULT 0,
  score REAL DEFAULT 0, spark TEXT, page INTEGER NOT NULL DEFAULT 0,
  UNIQUE(chain, address));
CREATE INDEX IF NOT EXISTS tokens_new ON tokens(chain, created_at DESC);
CREATE INDEX IF NOT EXISTS tokens_new_all ON tokens(created_at DESC);
CREATE INDEX IF NOT EXISTS tokens_score ON tokens(score DESC);
CREATE INDEX IF NOT EXISTS tokens_active ON tokens(chain, last_trade DESC);
CREATE INDEX IF NOT EXISTS tokens_symbol ON tokens(symbol COLLATE NOCASE);
CREATE VIRTUAL TABLE IF NOT EXISTS token_words USING fts5(name, symbol, content='tokens', content_rowid='id', tokenize='unicode61 remove_diacritics 2', prefix='1 2 3');
CREATE TRIGGER IF NOT EXISTS tokens_ai AFTER INSERT ON tokens BEGIN INSERT INTO token_words(rowid,name,symbol) VALUES(new.id,new.name,new.symbol); END;
CREATE TRIGGER IF NOT EXISTS tokens_ad AFTER DELETE ON tokens BEGIN INSERT INTO token_words(token_words,rowid,name,symbol) VALUES('delete',old.id,old.name,old.symbol); END;
CREATE TRIGGER IF NOT EXISTS tokens_au AFTER UPDATE OF name,symbol ON tokens BEGIN
  INSERT INTO token_words(token_words,rowid,name,symbol) VALUES('delete',old.id,old.name,old.symbol);
  INSERT INTO token_words(rowid,name,symbol) VALUES(new.id,new.name,new.symbol); END;

CREATE TABLE IF NOT EXISTS pools(
  id INTEGER PRIMARY KEY, chain INTEGER NOT NULL, key TEXT NOT NULL, kind TEXT NOT NULL, dex TEXT NOT NULL DEFAULT '',
  token INTEGER, token0 TEXT, token1 TEXT, base0 INTEGER, quote TEXT, fee INTEGER, spacing INTEGER, hooks TEXT,
  sqrt REAL, liquidity REAL, liquidity_at INTEGER DEFAULT 0, ticks INTEGER NOT NULL DEFAULT 0, created_at INTEGER, created_block INTEGER, ok INTEGER NOT NULL DEFAULT 1,
  UNIQUE(chain, key));
CREATE INDEX IF NOT EXISTS pools_token ON pools(token);
CREATE TABLE IF NOT EXISTS ticks(pool INTEGER NOT NULL, tick INTEGER NOT NULL, net TEXT NOT NULL, PRIMARY KEY(pool, tick)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS positions(pool INTEGER NOT NULL, owner TEXT NOT NULL, salt TEXT NOT NULL, lower INTEGER, upper INTEGER, amount TEXT NOT NULL, PRIMARY KEY(pool, owner, salt, lower, upper)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS trades(
  token INTEGER NOT NULL, block INTEGER NOT NULL, idx INTEGER NOT NULL, ts INTEGER NOT NULL, tx TEXT NOT NULL, buy INTEGER NOT NULL,
  usd REAL NOT NULL, amount TEXT NOT NULL, price REAL NOT NULL, wallet TEXT, pool INTEGER, PRIMARY KEY(token, block DESC, idx DESC)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS candles(
  token INTEGER NOT NULL, step INTEGER NOT NULL, t INTEGER NOT NULL, o REAL, h REAL, l REAL, c REAL, v REAL NOT NULL DEFAULT 0, buys INTEGER NOT NULL DEFAULT 0, sells INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(token, step, t)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS traders(token INTEGER NOT NULL, wallet TEXT NOT NULL, last INTEGER NOT NULL, PRIMARY KEY(token, wallet)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS balances(token INTEGER NOT NULL, wallet TEXT NOT NULL, amount TEXT NOT NULL, PRIMARY KEY(token, wallet)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS checks(token INTEGER PRIMARY KEY, at INTEGER NOT NULL, data TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS dev_wallets(token INTEGER NOT NULL, wallet TEXT NOT NULL, how TEXT NOT NULL, tx TEXT, depth INTEGER NOT NULL DEFAULT 0, at INTEGER, PRIMARY KEY(token, wallet)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS dev_moves(id INTEGER PRIMARY KEY, token INTEGER NOT NULL, wallet TEXT NOT NULL, kind TEXT NOT NULL, amount TEXT NOT NULL, other TEXT, tx TEXT, block INTEGER, idx INTEGER, ts INTEGER, UNIQUE(token, tx, idx));
CREATE TABLE IF NOT EXISTS devs(
  token INTEGER PRIMARY KEY, creator TEXT, found TEXT, peak TEXT NOT NULL DEFAULT '0', held TEXT NOT NULL DEFAULT '0', sold TEXT NOT NULL DEFAULT '0', burned TEXT NOT NULL DEFAULT '0', locked TEXT NOT NULL DEFAULT '0', unclear TEXT NOT NULL DEFAULT '0',
  state TEXT NOT NULL DEFAULT 'unknown', since INTEGER, scanned INTEGER NOT NULL DEFAULT 0, checked_at INTEGER NOT NULL DEFAULT 0, whole INTEGER NOT NULL DEFAULT 1);

CREATE TABLE IF NOT EXISTS burns(
  contract TEXT NOT NULL, n INTEGER NOT NULL, block INTEGER NOT NULL, idx INTEGER NOT NULL, ts INTEGER NOT NULL, tx TEXT NOT NULL,
  kind INTEGER NOT NULL, chain INTEGER NOT NULL, token TEXT NOT NULL, page TEXT NOT NULL, ref TEXT NOT NULL,
  sender TEXT NOT NULL, payer TEXT NOT NULL, payer_chain INTEGER NOT NULL, proven INTEGER NOT NULL, held INTEGER, okb TEXT NOT NULL, burned TEXT NOT NULL, usd REAL, was TEXT,
  PRIMARY KEY(contract, n)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS burns_ts ON burns(ts DESC);
CREATE INDEX IF NOT EXISTS burns_token ON burns(chain, token);
CREATE INDEX IF NOT EXISTS burns_tx ON burns(tx);
CREATE INDEX IF NOT EXISTS burns_ref ON burns(ref);
CREATE TABLE IF NOT EXISTS intents(id TEXT PRIMARY KEY, kind INTEGER NOT NULL, chain INTEGER NOT NULL, token TEXT NOT NULL, payer TEXT NOT NULL, payer_chain INTEGER NOT NULL, body TEXT NOT NULL DEFAULT '', sig TEXT, at INTEGER NOT NULL, burn TEXT) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS pages(chain INTEGER NOT NULL, token TEXT NOT NULL, contract TEXT NOT NULL DEFAULT '', okb TEXT NOT NULL DEFAULT '0', price TEXT NOT NULL DEFAULT '0', on_at INTEGER, label TEXT, runner TEXT, run_by TEXT NOT NULL DEFAULT 'dev', released_at INTEGER, PRIMARY KEY(chain, token)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS contents(id INTEGER PRIMARY KEY, chain INTEGER NOT NULL, token TEXT NOT NULL, state TEXT NOT NULL, role TEXT NOT NULL, by TEXT NOT NULL, data TEXT NOT NULL, sig TEXT, message TEXT, at INTEGER NOT NULL, ends INTEGER, decided INTEGER, block INTEGER);
CREATE INDEX IF NOT EXISTS contents_token ON contents(chain, token, id DESC);
CREATE TABLE IF NOT EXISTS judges(content INTEGER NOT NULL, wallet TEXT NOT NULL, yes INTEGER NOT NULL, weight TEXT NOT NULL, sig TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(content, wallet)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS links(chain INTEGER NOT NULL, token TEXT NOT NULL, wallet TEXT NOT NULL, by TEXT NOT NULL, state TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(chain, token, wallet)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS images(hash TEXT PRIMARY KEY, mime TEXT NOT NULL, w INTEGER, h INTEGER, bytes BLOB NOT NULL, at INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0, hidden INTEGER NOT NULL DEFAULT 0) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS history(id INTEGER PRIMARY KEY, chain INTEGER NOT NULL, token TEXT NOT NULL, ts INTEGER NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL, who TEXT, tx TEXT, data TEXT);
CREATE INDEX IF NOT EXISTS history_token ON history(chain, token, id DESC);
CREATE TABLE IF NOT EXISTS nonces(sig TEXT PRIMARY KEY, at INTEGER NOT NULL) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS rounds(id INTEGER PRIMARY KEY, chain INTEGER NOT NULL, token TEXT NOT NULL, why TEXT NOT NULL, block INTEGER, block_before INTEGER, snap_at INTEGER NOT NULL, opened INTEGER NOT NULL, stand_until INTEGER NOT NULL, closes INTEGER NOT NULL, supply TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'open', winner TEXT, note TEXT);
CREATE INDEX IF NOT EXISTS rounds_token ON rounds(chain, token, id DESC);
CREATE TABLE IF NOT EXISTS candidates(round INTEGER NOT NULL, wallet TEXT NOT NULL, words TEXT NOT NULL, sig TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(round, wallet)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS ballots(round INTEGER NOT NULL, wallet TEXT NOT NULL, choice TEXT NOT NULL, held TEXT NOT NULL, weight TEXT NOT NULL, sig TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(round, wallet)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS recalls(chain INTEGER NOT NULL, token TEXT NOT NULL, wallet TEXT NOT NULL, held TEXT NOT NULL, sig TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(chain, token, wallet)) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS questions(id INTEGER PRIMARY KEY, chain INTEGER NOT NULL, token TEXT NOT NULL, ref TEXT UNIQUE NOT NULL, asker TEXT NOT NULL, body TEXT NOT NULL, tx TEXT NOT NULL, at INTEGER NOT NULL, removed TEXT, answer TEXT, answer_by TEXT, answer_role TEXT, answer_sig TEXT, answer_message TEXT, answered_at INTEGER);
CREATE INDEX IF NOT EXISTS questions_token ON questions(chain, token, id DESC);
CREATE TABLE IF NOT EXISTS calls(id INTEGER PRIMARY KEY, chain INTEGER NOT NULL, token TEXT NOT NULL, ref TEXT UNIQUE NOT NULL, caller TEXT NOT NULL, tx TEXT NOT NULL, block INTEGER NOT NULL, at INTEGER NOT NULL, spot REAL, entry REAL, liquidity REAL, own INTEGER NOT NULL DEFAULT 0, r1 REAL, r2 REAL, result REAL, void TEXT);
CREATE INDEX IF NOT EXISTS calls_token ON calls(chain, token, id DESC);
CREATE INDEX IF NOT EXISTS calls_caller ON calls(caller, id DESC);
-- second keys, as the contract says, and everything they signed
CREATE TABLE IF NOT EXISTS keys(wallet TEXT PRIMARY KEY, key TEXT NOT NULL, since INTEGER NOT NULL, lost_at INTEGER NOT NULL DEFAULT 0, tx TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS seals(tx TEXT NOT NULL, idx INTEGER NOT NULL, block INTEGER NOT NULL, ts INTEGER NOT NULL, wallet TEXT NOT NULL, page TEXT NOT NULL, content TEXT NOT NULL, key TEXT NOT NULL, PRIMARY KEY(tx, idx)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS seals_ts ON seals(ts DESC);
CREATE INDEX IF NOT EXISTS seals_content ON seals(content);
CREATE INDEX IF NOT EXISTS seals_wallet ON seals(wallet, ts DESC);
CREATE TABLE IF NOT EXISTS sealed(content TEXT PRIMARY KEY, chain INTEGER NOT NULL, token TEXT NOT NULL, page TEXT NOT NULL, action TEXT NOT NULL, body TEXT NOT NULL, at INTEGER NOT NULL) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS sealed_token ON sealed(chain, token, at DESC);
CREATE INDEX IF NOT EXISTS devs_creator ON devs(creator);
CREATE TABLE IF NOT EXISTS reports(id INTEGER PRIMARY KEY, chain INTEGER NOT NULL, token TEXT NOT NULL, what TEXT NOT NULL, target TEXT NOT NULL, reason TEXT NOT NULL, words TEXT NOT NULL, by TEXT NOT NULL, sig TEXT NOT NULL, at INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'open', UNIQUE(chain, token, target, by));
`

export class Db {
  readonly raw: DatabaseSync
  private cache = new Map<string, StatementSync>()
  private depth = 0
  constructor(path: string) {
    this.raw = new DatabaseSync(path)
    this.raw.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=5000; PRAGMA cache_size=-65536; PRAGMA temp_store=MEMORY; PRAGMA journal_size_limit=67108864;')
    this.raw.exec(schema)
  }
  private st(sql: string): StatementSync {
    let s = this.cache.get(sql)
    if (!s) this.cache.set(sql, (s = this.raw.prepare(sql)))
    return s
  }
  get<T = any>(sql: string, ...a: any[]): T | undefined { return this.st(sql).get(...a) as T | undefined }
  all<T = any>(sql: string, ...a: any[]): T[] { return this.st(sql).all(...a) as T[] }
  run(sql: string, ...a: any[]) { return this.st(sql).run(...a) }
  id(sql: string, ...a: any[]): number { return Number(this.st(sql).run(...a).lastInsertRowid) }
  tx<T>(fn: () => T): T {
    if (this.depth) return fn()
    this.raw.exec('BEGIN IMMEDIATE')
    this.depth++
    try {
      const r = fn()
      this.raw.exec('COMMIT')
      return r
    } catch (e) {
      this.raw.exec('ROLLBACK')
      throw e
    } finally {
      this.depth--
    }
  }
  meta(k: string): string | undefined { return this.get<{ v: string }>('SELECT v FROM meta WHERE k=?', k)?.v }
  setMeta(k: string, v: string | number) { this.run('INSERT INTO meta(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v', k, String(v)) }
  close() { this.cache.clear(); this.raw.close() }
}

function openMain(): Db {
  if (process.env.CENSUS_DB) return new Db(process.env.CENSUS_DB)
  mkdirSync(dataDir, { recursive: true })
  return new Db(join(dataDir, 'census.db'))
}
export const db = openMain()
