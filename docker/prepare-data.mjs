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
 *   0.6 added `carts_items.title` this way). It does so whatever ON_SCHEMA_CHANGE says;
 * - adds the indexes a newer version introduced, when they cannot fail on the stored rows:
 *   indexes that are not unique, on columns the database has by then (the experiment results
 *   view added one on `experiment_events` this way). Also whatever ON_SCHEMA_CHANGE says;
 * - drops the tables that this version of the site no longer uses, when they hold no row
 *   (payload-mailing 0.14 left `emails_rels` behind this way). Also whatever ON_SCHEMA_CHANGE
 *   says. A table that is no longer used and has rows is kept and counts as a difference: the
 *   rows may be data that somebody wants to move or export first;
 * - drops the columns that this version of the site no longer uses, when no row has a value in
 *   them, and the columns in RETIRED_COLUMNS whatever they hold (the site settings lost their
 *   `contact` group this way). Also whatever ON_SCHEMA_CHANGE says. Any other unused column
 *   that holds values is kept and counts as a difference, like a table with rows;
 * - lists the differences that remain and follows ON_SCHEMA_CHANGE:
 *     fail    (default) exit without starting the server, so the data is untouched and the
 *             problem is visible instead of every page failing;
 *     reseed  move the old database and media to `before-reseed/` in the data directory and
 *             start from the template;
 *     ignore  start anyway, for a database whose schema was changed by hand on purpose. Pages
 *             that use what is still missing answer 500.
 *
 * RESEED_ON_START=true replaces the database and media with the template on every start, without
 * a backup.
 *
 * The seed dates its data from the day it ran: workshop sessions start three days later. So each
 * time the template is copied, its dates are moved forward by the whole days since the image was
 * built (docker/shift-dates.mjs), and the calendar starts on the day of the copy. The moment the
 * data is dated from is written to `demo-data-dated-from` next to the database. A database that
 * is kept is never moved: its dates may be somebody's own bookings and orders.
 */
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { shiftDemoDates, wholeDaysBetween } from './shift-dates.mjs'

const SEED_DIR = process.env.SEED_DIR || '/app/seed'
const SEED_DB = path.join(SEED_DIR, 'kiln.db')
const SEED_MEDIA = path.join(SEED_DIR, 'media')
/** Files SQLite keeps next to a database: write-ahead log, its index, and a rollback journal. */
const SIDE_FILES = ['-wal', '-shm', '-journal']
const SCHEMA_CHANGE_MODES = ['fail', 'reseed', 'ignore']
/**
 * File next to the database that holds the moment its demo data is dated from, as an ISO
 * timestamp. Written when the template is installed, moved away with the database on a reseed.
 */
const DATED_FROM_FILE = 'demo-data-dated-from'
/**
 * Age in days from which demo data that was never reset gets a warning. The seed plans the
 * first workshop session three days after the day the data is dated from, so on the fourth day
 * at least one session is over.
 */
const STALE_AFTER_DAYS = 4
/** The value `.env.example` ships with; a container started with it has no real secret. */
const PLACEHOLDER_SECRET = 'change-me-to-a-long-random-string'

/**
 * Columns that a version of the site removed together with what they held, as "table.column".
 * They are dropped from a kept database even when a row has a value in them; the values are
 * written to the log first, so they are not lost without a trace.
 *
 * The three here were the `contact` group of the site settings: the email address, phone number
 * and postal address that the footer printed for the fictional studio. The site stopped showing
 * contact details for a studio that does not exist and the fields went with them. A kept
 * database still has the seeded values in these columns. Stopping the container for them, as
 * for any other unused column with values, would stop every kept volume at this upgrade for
 * data whose removal is the point of the upgrade.
 */
const RETIRED_COLUMNS = [
  'site_settings.contact_email',
  'site_settings.contact_phone',
  'site_settings.contact_address',
]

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
  const rowsOfUnused = new Map(unusedTables(dataFile).map(({ table, rows }) => [table, rows]))
  const valuesOfUnused = new Map(unusedColumns(dataFile).map(({ name, rows }) => [name, rows]))
  const unusedTableOfIndex = (definition) =>
    [...rowsOfUnused.keys()].find((table) => definition.includes(`on ${table} (`))
  for (const [name, definition] of actual) {
    if (expected.has(name)) continue
    const table = name.startsWith('column ') ? name.split(' ')[1].split('.')[0] : null
    if (table !== null && !expected.has(`table ${table}`)) continue
    // The indexes of a table that is no longer used go with the table: one line for all.
    if (name.startsWith('index ') && unusedTableOfIndex(definition) !== undefined) continue
    if (name.startsWith('table ')) {
      const rows = rowsOfUnused.get(name.slice('table '.length))
      lines.push(
        `no longer used: ${name}, which has ${rows} ${rows === 1 ? 'row' : 'rows'}. ` +
          'Export what you need of it, then drop the table.',
      )
      continue
    }
    if (name.startsWith('column ')) {
      const rows = valuesOfUnused.get(name.slice('column '.length))
      lines.push(
        `no longer used: ${name}, which has a value in ${rows} ${rows === 1 ? 'row' : 'rows'}. ` +
          'Export what you need of it, then drop the column.',
      )
      continue
    }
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
 * Anything else (a new table, a required column, a relationship, a changed or dropped column)
 * is left for `schemaDifferences` to report; indexes are `addPlainIndexes`' job. All columns are added in one transaction;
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

/**
 * Creates the indexes that the template has and the database on the volume lacks, where that
 * cannot fail or change what a query returns: the index is not unique (a unique index is refused
 * by rows that already repeat a value, and from then on refuses writes the old version allowed),
 * its table exists, and every column it names exists. An index only makes queries faster, and
 * building one reads the rows without changing them. This is what Payload's schema push does for
 * a new `index: true` or `indexes` entry, which the production server never runs.
 *
 * Call it after `addOptionalColumns`, so an index on a column that was just added is created
 * too. The statements are the template's own `CREATE INDEX` text. All indexes are created in one
 * transaction; when a statement fails nothing is changed and the differences are reported as
 * they were. Returns the names of the created indexes.
 */
const addPlainIndexes = (dataFile) => {
  const template = new DatabaseSync(SEED_DB, { readOnly: true })
  const statements = []
  try {
    const actual = readSchema(dataFile)
    const indexes = template
      .prepare(
        "SELECT name, tbl_name, sql FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL",
      )
      .all()
    const indexesOf = template.prepare('SELECT * FROM pragma_index_list(?)')
    const indexColumnsOf = template.prepare('SELECT name FROM pragma_index_info(?) ORDER BY seqno')
    for (const { name, tbl_name: table, sql } of indexes) {
      if (actual.has(`index ${name}`) || !actual.has(`table ${table}`)) continue
      const listed = indexesOf.all(table).find((index) => index.name === name)
      if (!listed || listed.unique || listed.partial) continue
      const columns = indexColumnsOf.all(name).map((column) => column.name)
      // A null name is an index on an expression, which this script does not try to judge.
      if (columns.some((column) => column === null || !actual.has(`column ${table}.${column}`)))
        continue
      statements.push({ name, sql })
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
      log(`Could not create the new indexes (${error.message}); nothing was changed.`)
      return []
    }
  } finally {
    db.close()
  }
  return statements.map((statement) => statement.name)
}

/** The tables of the database on the volume that the template does not have, with their row counts. */
const unusedTables = (dataFile) => {
  const expected = readSchema(SEED_DB)
  const actual = readSchema(dataFile)
  const db = new DatabaseSync(dataFile, { readOnly: true })
  try {
    return [...actual.keys()]
      .filter((name) => name.startsWith('table ') && !expected.has(name))
      .map((name) => name.slice('table '.length))
      .map((table) => ({
        table,
        rows: Number(
          db.prepare(`SELECT count(*) AS rows FROM ${quoteIdentifier(table)}`).get().rows,
        ),
      }))
  } finally {
    db.close()
  }
}

/**
 * Drops the tables that the database on the volume has and the template lacks, when they hold
 * no row. A plugin upgrade that stops using a table leaves it behind, because nothing in
 * production changes the schema. The site never reads such a table, and dropping an empty one
 * loses nothing. Payload's own schema push drops it too, without asking, and asks first only
 * when the table has rows.
 *
 * The table is dropped, not left, for two reasons. The database then has the schema of the
 * template, so later starts compare equal and a real difference is not hidden among lines about
 * leftovers. And a later version that uses the name again, with other columns, finds no old
 * table in its way.
 *
 * A table with rows is never dropped here: `schemaDifferences` reports it with its row count,
 * and ON_SCHEMA_CHANGE decides. All tables are dropped in one transaction, with their indexes;
 * when a statement fails nothing is changed and the tables are reported as differences.
 * Returns the names of the dropped tables.
 */
const dropEmptyUnusedTables = (dataFile) => {
  const empty = unusedTables(dataFile)
    .filter(({ rows }) => rows === 0)
    .map(({ table }) => table)
  if (empty.length === 0) return []

  const db = new DatabaseSync(dataFile)
  try {
    db.exec('BEGIN')
    try {
      for (const table of empty) db.exec(`DROP TABLE ${quoteIdentifier(table)}`)
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      log(
        `Could not drop the empty tables that are no longer used (${error.message}); nothing was changed.`,
      )
      return []
    }
  } finally {
    db.close()
  }
  return empty
}

/**
 * The columns of the database on the volume that the template's table of the same name does not
 * have, as "table.column", each with the number of rows that have a value in it and up to five
 * of those values. Columns of a table that the template lacks altogether are not listed: they
 * go, or stay, with their table.
 */
const unusedColumns = (dataFile) => {
  const expected = readSchema(SEED_DB)
  const actual = readSchema(dataFile)
  const db = new DatabaseSync(dataFile, { readOnly: true })
  try {
    return [...actual.keys()]
      .filter((name) => name.startsWith('column ') && !expected.has(name))
      .map((name) => name.slice('column '.length))
      .filter((name) => expected.has(`table ${name.split('.')[0]}`))
      .map((name) => {
        const [table, column] = name.split('.').map(quoteIdentifier)
        const filled = `FROM ${table} WHERE ${column} IS NOT NULL`
        return {
          name,
          rows: Number(db.prepare(`SELECT count(*) AS rows ${filled}`).get().rows),
          values: db
            .prepare(`SELECT DISTINCT ${column} AS value ${filled} LIMIT 5`)
            .all()
            .map((row) => row.value),
        }
      })
  } finally {
    db.close()
  }
}

/**
 * Drops the columns that the database on the volume has and the template's table lacks, when no
 * row has a value in them, and the columns named in RETIRED_COLUMNS whatever they hold. A field
 * that is removed from the site leaves its column behind, because nothing in production changes
 * the schema. The site never reads such a column: its queries name the columns they want. The
 * column is dropped, not left, for the reasons given at `dropEmptyUnusedTables`.
 *
 * Any other unused column with values is never dropped here: `schemaDifferences` reports it
 * with the number of rows that have a value, and ON_SCHEMA_CHANGE decides.
 *
 * SQLite refuses to drop a column that an index names, so the indexes on the volume that name
 * the column and that the template does not have are dropped first. It also refuses a column
 * that is part of the primary key, unique, or named by a foreign key, a view or a trigger; then
 * the statement fails. All columns are dropped in one transaction; when a statement fails
 * nothing is changed and the columns are reported as differences.
 *
 * Returns the dropped columns as "table.column", each with the values it held (up to five), so
 * the caller can write those of a retired column to the log.
 */
const dropUnusedColumns = (dataFile) => {
  const droppable = unusedColumns(dataFile).filter(
    ({ name, rows }) => rows === 0 || RETIRED_COLUMNS.includes(name),
  )
  if (droppable.length === 0) return []

  const expected = readSchema(SEED_DB)
  const db = new DatabaseSync(dataFile)
  try {
    const indexesOf = db.prepare("SELECT name FROM pragma_index_list(?) WHERE origin = 'c'")
    const indexColumnsOf = db.prepare('SELECT name FROM pragma_index_info(?)')
    db.exec('BEGIN')
    try {
      for (const { name } of droppable) {
        const [table, column] = name.split('.')
        for (const index of indexesOf.all(table)) {
          const namesColumn = indexColumnsOf.all(index.name).some((part) => part.name === column)
          if (namesColumn && !expected.has(`index ${index.name}`)) {
            db.exec(`DROP INDEX ${quoteIdentifier(index.name)}`)
          }
        }
        db.exec(`ALTER TABLE ${quoteIdentifier(table)} DROP COLUMN ${quoteIdentifier(column)}`)
      }
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      log(
        `Could not drop the columns that are no longer used (${error.message}); nothing was changed.`,
      )
      return []
    }
  } finally {
    db.close()
  }
  return droppable
}

const databaseFiles = (file) => [file, ...SIDE_FILES.map((suffix) => file + suffix)]

/** Empties a directory but keeps the directory itself, which may be a mount point. */
const emptyDirectory = (directory) => {
  for (const entry of fs.readdirSync(directory)) {
    fs.rmSync(path.join(directory, entry), { recursive: true, force: true })
  }
}

const day = (date) => date.toISOString().slice(0, 10)

/**
 * Moves the dates in the copy of the template at `file` forward to today and returns the moment
 * the data is then dated from. Returns the moment the template was seeded when there is nothing
 * to move or the dates could not be moved, and null when the template does not say when it was
 * seeded.
 */
const moveDatesToToday = (file) => {
  let seededAt
  try {
    seededAt = new Date(fs.readFileSync(path.join(SEED_DIR, 'seeded-at'), 'utf8').trim())
  } catch {
    seededAt = new Date(NaN)
  }
  if (Number.isNaN(seededAt.getTime())) {
    log(
      'WARNING: the image does not say when its demo data was generated, so the dates in it are left as they are.',
    )
    return null
  }
  const now = new Date()
  // A clock that is behind the build machine's must not move the calendar into the past.
  if (wholeDaysBetween(seededAt, now) <= 0) return seededAt
  try {
    const { days, datedFrom, changed } = shiftDemoDates(file, { from: seededAt, to: now })
    const values = [...changed.values()].reduce((sum, count) => sum + count, 0)
    log(
      `The demo data was generated on ${day(seededAt)}, ${days} ${days === 1 ? 'day' : 'days'} ago: ` +
        `moved its dates ${days} ${days === 1 ? 'day' : 'days'} forward (${values} values in ${changed.size} columns).`,
    )
    return datedFrom
  } catch (error) {
    log(
      `WARNING: could not move the dates in the demo data (${error.message}). It is installed as ` +
        `generated on ${day(seededAt)}, so workshop sessions before today are in the past.`,
    )
    return seededAt
  }
}

/**
 * Copies the template database and media into place, replacing whatever is there, and moves the
 * dates in the copy forward to today.
 */
const installTemplate = (dataFile, mediaDir) => {
  const datedFromFile = path.join(path.dirname(dataFile), DATED_FROM_FILE)
  for (const file of [...databaseFiles(dataFile), datedFromFile]) fs.rmSync(file, { force: true })
  // Copy under another name, move the dates there and rename, so a container stopped halfway
  // never leaves a partial file, or one with old dates, that the next start would take for the
  // database.
  const partial = `${dataFile}.partial`
  for (const file of databaseFiles(partial)) fs.rmSync(file, { force: true })
  fs.copyFileSync(SEED_DB, partial)
  const datedFrom = moveDatesToToday(partial)
  fs.renameSync(partial, dataFile)

  emptyDirectory(mediaDir)
  fs.cpSync(SEED_MEDIA, mediaDir, { recursive: true })

  if (datedFrom) {
    fs.writeFileSync(datedFromFile, `${datedFrom.toISOString()}\n`)
    log(`Installed the demo data: demo data dated from ${day(datedFrom)}.`)
  } else {
    log('Installed the demo data.')
  }
}

/**
 * Says which day the kept database's demo data is dated from, and warns when that is long
 * enough ago for workshop sessions to be over. Says nothing for a database that was installed
 * by a version of the image that did not record the date.
 */
const reportDatedFrom = (dataFile) => {
  let datedFrom
  try {
    const file = path.join(path.dirname(dataFile), DATED_FROM_FILE)
    datedFrom = new Date(fs.readFileSync(file, 'utf8').trim())
  } catch {
    return
  }
  if (Number.isNaN(datedFrom.getTime())) return
  log(`Demo data dated from ${day(datedFrom)}.`)
  const days = wholeDaysBetween(datedFrom, new Date())
  if (days >= STALE_AFTER_DAYS) {
    log(
      `WARNING: the demo data was installed ${days} days ago and has not been reset since, so ` +
        'its workshop sessions before today are in the past. For a calendar that starts today, ' +
        'start the container once with RESEED_ON_START=true, which deletes the database and the uploads.',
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
  const datedFromFile = path.join(path.dirname(dataFile), DATED_FROM_FILE)
  if (fs.existsSync(datedFromFile)) {
    fs.renameSync(datedFromFile, path.join(backupDir, DATED_FROM_FILE))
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
    const added = [
      ...addOptionalColumns(dataFile).map((name) => `column ${name}`),
      ...addPlainIndexes(dataFile).map((name) => `index ${name}`),
    ]
    if (added.length > 0) {
      log(`Added to ${dataFile} what this version of the site introduced: ${added.join(', ')}.`)
    }
    const dropped = dropEmptyUnusedTables(dataFile)
    if (dropped.length > 0) {
      log(
        `Dropped from ${dataFile} what this version of the site no longer uses and held no row: ` +
          `${dropped.map((table) => `table ${table}`).join(', ')}.`,
      )
    }
    const droppedColumns = dropUnusedColumns(dataFile)
    const emptied = droppedColumns.filter(({ rows }) => rows === 0)
    if (emptied.length > 0) {
      log(
        `Dropped from ${dataFile} what this version of the site no longer uses and held no value: ` +
          `${emptied.map(({ name }) => `column ${name}`).join(', ')}.`,
      )
    }
    for (const { name, rows, values } of droppedColumns.filter(({ rows }) => rows > 0)) {
      log(
        `Dropped from ${dataFile} column ${name}, which this version of the site removed with ` +
          `what it held: a value in ${rows} ${rows === 1 ? 'row' : 'rows'} ` +
          `(${values.map((value) => JSON.stringify(value)).join(', ')}).`,
      )
    }
    differences = schemaDifferences(dataFile)
  } catch (error) {
    fail(`${dataFile} cannot be read as a SQLite database: ${error.message}`)
  }
  if (differences.length === 0) {
    log(`Keeping the database at ${dataFile}: its schema matches this version of the site.`)
    reportDatedFrom(dataFile)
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
      'WARNING: ON_SCHEMA_CHANGE=ignore: starting anyway. Pages that use what is listed as missing or different will fail.',
    )
  } else if (differences.every((line) => /^no longer used: (table|column) /.test(line))) {
    // Nothing the site reads is missing, so it would run. It stops all the same, because the
    // rows are the only copy of something an earlier version stored, and a start that says
    // nothing would leave them forgotten in the file.
    fail(
      'Not starting: the database holds data in tables or columns that this version of the ' +
        'site does not use. The data is untouched. Either export what you need and drop them by ' +
        'hand, or set ON_SCHEMA_CHANGE=ignore to start as it is (the site does not read them, ' +
        'so every page works), or ON_SCHEMA_CHANGE=reseed to start again from the demo data ' +
        '(the old database is kept in before-reseed/).',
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
