/**
 * Runs in the container before the server starts (see docker/entrypoint.sh) and makes sure the
 * data directory holds a database the server in this image can use.
 *
 * Why this exists: the site has no migrations. Payload creates and alters tables in development
 * mode only, so the production server neither creates a missing database nor adds a column that
 * a newer version of the site expects. It would start and answer 500 on every page.
 *
 * The image therefore ships a template: the database and media files produced by `pnpm seed`
 * while the image was built (SEED_DIR). This script
 *
 * - copies the template when the data directory has no database yet (first start);
 * - leaves an existing database alone when its tables, columns and indexes are the ones in the
 *   template (every later start);
 * - adds the columns a newer version of the site introduced, when they can be added without
 *   touching a stored row: optional columns of tables the database already has (payload-ecommerce
 *   0.6 added `carts_items.title` this way). Not with ON_SCHEMA_CHANGE=ignore;
 * - lists the differences that remain and follows ON_SCHEMA_CHANGE:
 *     fail    (default) exit without starting the server, so the data is untouched and the
 *             problem is visible instead of every page failing;
 *     reseed  move the old database and media to `before-reseed/` in the data directory and
 *             start from the template;
 *     ignore  start anyway, for a database whose schema was changed by hand on purpose.
 *
 * RESEED_ON_START=true replaces the database and media with the template on every start, without
 * a backup.
 */
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const SEED_DIR = process.env.SEED_DIR || '/app/seed'
const SEED_DB = path.join(SEED_DIR, 'kiln.db')
const SEED_MEDIA = path.join(SEED_DIR, 'media')
/** Files SQLite keeps next to a database: write-ahead log, its index, and a rollback journal. */
const SIDE_FILES = ['-wal', '-shm', '-journal']
const SCHEMA_CHANGE_MODES = ['fail', 'reseed', 'ignore']
/** The value `.env.example` ships with; a container started with it has no real secret. */
const PLACEHOLDER_SECRET = 'change-me-to-a-long-random-string'

const log = (message) => console.log(`[data] ${message}`)

/** Stops the container before the server starts. */
const fail = (message) => {
  console.error(`[data] ERROR: ${message}`)
  process.exit(1)
}

/**
 * Everything about a database's schema that a query can depend on, as a map from a readable
 * name ("column carts.checkout_claimed_at") to a description of its definition. Read from
 * SQLite's own catalogue instead of comparing `CREATE` statements, whose formatting may differ
 * between versions of the tool that wrote them.
 */
const readSchema = (file) => {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    const schema = new Map()
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all()
    const columnsOf = db.prepare('SELECT * FROM pragma_table_info(?)')
    const indexesOf = db.prepare('SELECT * FROM pragma_index_list(?)')
    const indexColumnsOf = db.prepare('SELECT name FROM pragma_index_info(?) ORDER BY seqno')

    for (const { name: table } of tables) {
      schema.set(`table ${table}`, 'table')
      for (const column of columnsOf.all(table)) {
        const definition = [
          column.type || 'no type',
          column.notnull ? 'not null' : 'nullable',
          column.dflt_value === null ? 'no default' : `default ${column.dflt_value}`,
          column.pk ? 'primary key' : '',
        ]
        schema.set(`column ${table}.${column.name}`, definition.filter(Boolean).join(', '))
      }
      for (const index of indexesOf.all(table)) {
        // Origin "c" is an index made with CREATE INDEX. The others back a primary key or a
        // UNIQUE constraint and have generated names; their columns are compared above.
        if (index.origin !== 'c') continue
        const columns = indexColumnsOf.all(index.name).map((column) => column.name ?? 'expression')
        schema.set(
          `index ${index.name}`,
          `${index.unique ? 'unique ' : ''}on ${table} (${columns.join(', ')})`,
        )
      }
    }
    return schema
  } finally {
    db.close()
  }
}

/** One line per difference between the database on the volume and the image's template. */
const schemaDifferences = (dataFile) => {
  const expected = readSchema(SEED_DB)
  const actual = readSchema(dataFile)
  const lines = []
  for (const [name, definition] of expected) {
    if (!actual.has(name)) {
      // A missing table's columns and indexes would only repeat the line about the table.
      const table = name.startsWith('table ') ? null : name.split(' ')[1].split('.')[0]
      const tableMissing =
        table !== null && name.startsWith('column ') && !actual.has(`table ${table}`)
      if (!tableMissing)
        lines.push(`missing: ${name}${name.startsWith('table ') ? '' : ` (${definition})`}`)
    } else if (actual.get(name) !== definition) {
      lines.push(
        `different: ${name} is "${actual.get(name)}", this version expects "${definition}"`,
      )
    }
  }
  for (const name of actual.keys()) {
    if (expected.has(name)) continue
    const table = name.startsWith('column ') ? name.split(' ')[1].split('.')[0] : null
    if (table !== null && !expected.has(`table ${table}`)) continue
    lines.push(`no longer used: ${name}`)
  }
  return lines
}

const quoteIdentifier = (name) => `"${name.replaceAll('"', '""')}"`

/**
 * Adds the columns that the template has and the database on the volume lacks, where that cannot
 * lose or invalidate data: the table exists, and the column is optional (nullable, not part of
 * the primary key) and no foreign key. Existing rows get the column's default, or no value. This
 * is what Payload's own schema push does for a new optional field, which the production server
 * never runs.
 *
 * Anything else (a new table, a required column, a relationship, an index, a changed or dropped
 * column) is left for `schemaDifferences` to report. All columns are added in one transaction;
 * when a statement fails nothing is changed and the differences are reported as they were.
 * Returns the names of the added columns as "table.column".
 */
const addOptionalColumns = (dataFile) => {
  const template = new DatabaseSync(SEED_DB, { readOnly: true })
  const statements = []
  try {
    const expected = readSchema(SEED_DB)
    const actual = readSchema(dataFile)
    const columnsOf = template.prepare('SELECT * FROM pragma_table_info(?)')
    const foreignKeysOf = template.prepare('SELECT "from" FROM pragma_foreign_key_list(?)')
    for (const name of expected.keys()) {
      if (!name.startsWith('column ') || actual.has(name)) continue
      const [table, columnName] = name.slice('column '.length).split('.')
      if (!actual.has(`table ${table}`)) continue
      const column = columnsOf.all(table).find((candidate) => candidate.name === columnName)
      const isForeignKey = foreignKeysOf.all(table).some((key) => key.from === columnName)
      if (!column || column.notnull || column.pk || isForeignKey) continue
      statements.push({
        name: `${table}.${columnName}`,
        sql:
          `ALTER TABLE ${quoteIdentifier(table)} ADD COLUMN ${quoteIdentifier(columnName)}` +
          (column.type ? ` ${column.type}` : '') +
          (column.dflt_value === null ? '' : ` DEFAULT ${column.dflt_value}`),
      })
    }
  } finally {
    template.close()
  }
  if (statements.length === 0) return []

  const db = new DatabaseSync(dataFile)
  try {
    db.exec('BEGIN')
    try {
      for (const { sql } of statements) db.exec(sql)
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      log(`Could not add the new optional columns (${error.message}); nothing was changed.`)
      return []
    }
  } finally {
    db.close()
  }
  return statements.map((statement) => statement.name)
}

const databaseFiles = (file) => [file, ...SIDE_FILES.map((suffix) => file + suffix)]

/** Empties a directory but keeps the directory itself, which may be a mount point. */
const emptyDirectory = (directory) => {
  for (const entry of fs.readdirSync(directory)) {
    fs.rmSync(path.join(directory, entry), { recursive: true, force: true })
  }
}

/** Copies the template database and media into place, replacing whatever is there. */
const installTemplate = (dataFile, mediaDir) => {
  for (const file of databaseFiles(dataFile)) fs.rmSync(file, { force: true })
  // Copy under another name and rename, so a container stopped halfway never leaves a partial
  // file that the next start would take for a database.
  const partial = `${dataFile}.partial`
  fs.copyFileSync(SEED_DB, partial)
  fs.renameSync(partial, dataFile)

  emptyDirectory(mediaDir)
  fs.cpSync(SEED_MEDIA, mediaDir, { recursive: true })

  const seededAt = new Date(fs.readFileSync(path.join(SEED_DIR, 'seeded-at'), 'utf8').trim())
  const days = Math.floor((Date.now() - seededAt.getTime()) / 86_400_000)
  log(`Installed the demo data generated on ${seededAt.toISOString().slice(0, 10)}.`)
  if (days >= 3) {
    // The seed plans the first workshop session three days after the day it ran.
    log(
      `WARNING: that is ${days} days ago, and workshop sessions are dated from that day, so ` +
        'some or all of them are in the past. Use a newer image for an up-to-date calendar.',
    )
  }
}

/** Moves the current database and media into `before-reseed/`, replacing an earlier backup. */
const backUp = (dataFile, mediaDir) => {
  const backupDir = path.join(path.dirname(dataFile), 'before-reseed')
  fs.rmSync(backupDir, { recursive: true, force: true })
  fs.mkdirSync(backupDir, { recursive: true })
  for (const file of databaseFiles(dataFile)) {
    if (fs.existsSync(file)) fs.renameSync(file, path.join(backupDir, path.basename(file)))
  }
  // Copied, not renamed: the media directory may be a mount of its own.
  fs.cpSync(mediaDir, path.join(backupDir, 'media'), { recursive: true })
  log(`Moved the previous database and media to ${backupDir}.`)
}

const main = () => {
  const secret = process.env.PAYLOAD_SECRET?.trim()
  if (!secret || secret === PLACEHOLDER_SECRET) {
    fail(
      'PAYLOAD_SECRET is not set. It signs logins and order links and is not part of the ' +
        'image: pass a long random value, for example `-e PAYLOAD_SECRET="$(openssl rand -hex 32)"`, ' +
        'and keep it the same across restarts.',
    )
  }

  const mode = process.env.ON_SCHEMA_CHANGE?.trim() || 'fail'
  if (!SCHEMA_CHANGE_MODES.includes(mode)) {
    fail(`ON_SCHEMA_CHANGE is "${mode}"; use one of: ${SCHEMA_CHANGE_MODES.join(', ')}.`)
  }

  const url = process.env.DATABASE_URL || 'file:./kiln.db'
  if (!url.startsWith('file:')) {
    log(
      'DATABASE_URL is not a local file, so the database is left to you: no seed, no schema check.',
    )
    return
  }
  const dataFile = path.resolve(url.slice('file:'.length))
  // The same rule as the media collection (src/collections/Media.ts).
  const mediaDir = path.resolve(process.env.MEDIA_DIR || 'media')

  for (const directory of [path.dirname(dataFile), mediaDir]) {
    try {
      fs.mkdirSync(directory, { recursive: true })
      fs.accessSync(directory, fs.constants.W_OK)
    } catch {
      fail(
        `${directory} is not writable by uid ${process.getuid()}. With a bind mount, give the ` +
          `host directory to that user (chown ${process.getuid()}) or use a named volume.`,
      )
    }
  }

  if (!fs.existsSync(dataFile)) {
    log(`No database at ${dataFile}: first start.`)
    installTemplate(dataFile, mediaDir)
    return
  }

  if (process.env.RESEED_ON_START === 'true') {
    log('RESEED_ON_START=true: replacing the database and media with the demo data.')
    installTemplate(dataFile, mediaDir)
    return
  }

  let differences
  try {
    if (mode !== 'ignore') {
      const added = addOptionalColumns(dataFile)
      if (added.length > 0) {
        log(
          `Added to ${dataFile} what this version of the site introduced: column ${added.join(', column ')}.`,
        )
      }
    }
    differences = schemaDifferences(dataFile)
  } catch (error) {
    fail(`${dataFile} cannot be read as a SQLite database: ${error.message}`)
  }
  if (differences.length === 0) {
    log(`Keeping the database at ${dataFile}: its schema matches this version of the site.`)
    return
  }

  log(`The database at ${dataFile} was made by another version of the site. Its schema differs:`)
  for (const line of differences) log(`  ${line}`)

  if (mode === 'reseed') {
    log('ON_SCHEMA_CHANGE=reseed: starting again from the demo data.')
    backUp(dataFile, mediaDir)
    installTemplate(dataFile, mediaDir)
  } else if (mode === 'ignore') {
    log(
      'WARNING: ON_SCHEMA_CHANGE=ignore: starting anyway. Pages that use what is missing will fail.',
    )
  } else {
    fail(
      'Not starting: the site would answer 500 wherever it uses what is missing. The data is ' +
        'untouched. Either change the schema by hand (the lines above say what to add), or set ' +
        'ON_SCHEMA_CHANGE=reseed to start again from the demo data (the old database is kept in ' +
        'before-reseed/), or ON_SCHEMA_CHANGE=ignore to start as it is.',
    )
  }
}

main()
