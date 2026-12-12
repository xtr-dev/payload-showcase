/**
 * Image build step, run right after `pnpm seed`: turns the freshly seeded database into a single
 * read-only template file.
 *
 * The seed leaves the database in write-ahead-log mode, with recent writes in `kiln.db-wal`. The
 * template is copied as one file and opened from a directory the server's user cannot write to,
 * and SQLite cannot open a WAL database there. So the log is folded into the main file and the
 * file is switched back to a rollback journal; the site turns WAL on again when it connects.
 *
 * Usage: node docker/seal-seed.mjs <seed directory>
 */
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const seedDir = process.argv[2]
if (!seedDir) throw new Error('Usage: node docker/seal-seed.mjs <seed directory>')

const file = path.join(seedDir, 'kiln.db')
const db = new DatabaseSync(file)
db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
db.exec('PRAGMA journal_mode = DELETE')
db.exec('VACUUM')
const { users } = db.prepare('SELECT count(*) AS users FROM users').get()
db.close()

if (users === 0) throw new Error(`${file} has no users: the seed did not run`)
for (const suffix of ['-wal', '-shm']) fs.rmSync(file + suffix, { force: true })
fs.mkdirSync(path.join(seedDir, 'media'), { recursive: true })

// The seed dates workshop sessions, payments and emails relative to the moment it ran.
// prepare-data.mjs moves those dates forward by the days between this moment and the start of
// the container, each time it copies the template.
fs.writeFileSync(path.join(seedDir, 'seeded-at'), new Date().toISOString())
console.log(`Sealed ${file}: ${users} users, ${fs.statSync(file).size} bytes`)
