// Puts a daily copy into a new, empty database. Stop the site first.
// DATA_DIR=/data node scripts/restore.ts /data/backups/census-2027-01-02.db
import { restore } from '../src/backup.ts'
import { db } from '../src/db.ts'

const from = process.argv[2]
if (!from) { console.error('Name the file: node scripts/restore.ts <copy>'); process.exit(1) }
try {
  const n = restore(from)
  console.log(JSON.stringify(n))
  db.close()
} catch (e) { console.error(e instanceof Error ? e.message : e); process.exit(1) }
