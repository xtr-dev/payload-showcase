/**
 * Moves the dates in a copy of the demo database by a whole number of days, so that data seeded
 * when the image was built reads as if it was seeded on the day the container installs it.
 * docker/prepare-data.mjs calls this on the template it copies into the data directory.
 *
 * The seed (src/seed) dates everything from the moment it runs: workshop sessions 3 to 40 days
 * ahead, payments and notifications some days back, reminder emails a day before a session. All
 * of it moves by the same number of days, which keeps every time of day and every distance
 * between two dates. The seed places sessions a number of days after the seed day and not on a
 * weekday, so a shift that is not a multiple of seven gives the weekdays a seed run on the new
 * day gives too.
 *
 * What moves:
 *
 * - every timestamp Payload's SQLite adapter wrote (`2026-12-15T17:00:00.000Z`), in every column
 *   of every table, whether it is the whole value or sits inside JSON or text. That covers
 *   version tables, queued jobs and the provider snapshots of payments;
 * - the dates of workshop sessions written out in text, in the three forms the site stores:
 *   `Tue 15 Dec`, `Tuesday 15 December` and `2026-12-15 17:00` (the session's admin label);
 * - the month a membership payment names (`Studio Member membership, September 2026`) and the
 *   send date in a scheduled email's subject (`Studio notes for 1 January 2027`).
 *
 * What does not move:
 *
 * - `email_templates.sample_variables`: preview values typed into the seed, dated from nothing;
 * - the newsletter's send time is not moved by days. It is the first day of the month after the
 *   seed, so it becomes the first day of the month after the new seed day;
 * - a time of day in text (`at 18:00`). The clock time in the studio's time zone changes when a
 *   shift crosses a daylight-saving change, and the emails and notifications already written
 *   keep the hour they were written with;
 * - identifiers that happen to contain a timestamp, such as invoice numbers.
 */
import { DatabaseSync } from 'node:sqlite'

const DAY_MS = 86_400_000

/** The zone the site shows dates in (STUDIO_TIME_ZONE in src/lib/format.ts). */
const STUDIO_TIME_ZONE = 'Europe/Amsterdam'

/** A date as Payload's SQLite adapter stores it: UTC, with milliseconds. */
const STORED_TIMESTAMP = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g

/** Columns whose timestamps are fixed text in the seed, as "table.column". */
const FIXED_COLUMNS = new Set(['email_templates.sample_variables'])

const format = (options) => {
  const formatter = new Intl.DateTimeFormat('en-GB', options)
  return (date) => formatter.format(date)
}

/** `Tue 15 Dec`: formatDate in src/lib/format.ts, used in notifications and payment lines. */
const shortDate = format({
  timeZone: STUDIO_TIME_ZONE,
  weekday: 'short',
  day: 'numeric',
  month: 'short',
})
/** `Tuesday 15 December`: sessionDateLabel in src/lib/mailing.ts, used in emails. */
const longDate = format({
  timeZone: STUDIO_TIME_ZONE,
  weekday: 'long',
  day: 'numeric',
  month: 'long',
})
/** `2026-12-15 17:00`, in UTC: the label hook in src/collections/Sessions.ts. */
const sessionLabelDate = (date) => date.toISOString().slice(0, 16).replace('T', ' ')
/** `1 January 2027`: the mailing plugin's `formatDate: "long"` filter in an email subject. */
const dateWithYear = format({
  timeZone: STUDIO_TIME_ZONE,
  day: 'numeric',
  month: 'long',
  year: 'numeric',
})
/** `September 2026`: the month in a membership payment's description (src/lib/checkout.ts). */
const monthWithYear = format({ timeZone: 'UTC', month: 'long', year: 'numeric' })

/**
 * Text that names one row's own date. `anchor` is an SQL expression for the stored timestamp
 * the text was written from; `phrase` writes a date the way the text has it.
 */
const ROW_PHRASES = [
  {
    table: 'payments',
    anchor: 'created_at',
    columns: ['description', 'provider_data'],
    phrase: monthWithYear,
  },
  {
    table: 'invoices_items',
    anchor: '(SELECT created_at FROM invoices WHERE invoices.id = invoices_items._parent_id)',
    columns: ['description'],
    phrase: monthWithYear,
  },
  {
    table: 'emails',
    anchor: 'scheduled_at',
    columns: ['subject', 'html', 'text'],
    phrase: dateWithYear,
  },
]

/**
 * When the seed schedules the newsletter, for a seed run at `now`: 08:00 UTC on the first day
 * of the next month. The same rule as nextNewsletterDate in src/seed/mailing.ts, which this
 * script cannot import: the image ships no TypeScript.
 */
export const nextNewsletterDate = (now) =>
  new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1, 8, 0, 0))

/**
 * The whole days from `from` to `to`, rounded down. Rounding down keeps the moved seed moment
 * at or before `to`, so nothing that the seed wrote as "now" ends up in the future.
 */
export const wholeDaysBetween = (from, to) => Math.floor((to.getTime() - from.getTime()) / DAY_MS)

const quoteIdentifier = (name) => `"${name.replaceAll('"', '""')}"`

const escapeForRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Replaces every key of `phrases` in `text` with its value, in one pass. One pass matters: the
 * new date of one session is often the old date of another, and replacing them one after the
 * other would move the first session twice. A phrase only matches when no letter or digit
 * touches it, so `1 January 2027` is not found inside `21 January 2027`.
 */
const replacePhrases = (text, phrases) => {
  if (phrases.size === 0) return text
  const longestFirst = [...phrases.keys()].sort((a, b) => b.length - a.length)
  const pattern = new RegExp(
    `(?<![\\p{L}\\p{N}])(?:${longestFirst.map(escapeForRegExp).join('|')})(?![\\p{L}\\p{N}])`,
    'gu',
  )
  return text.replace(pattern, (match) => phrases.get(match))
}

/**
 * Moves the dates in the SQLite database at `file` by the whole days from `from` to `to`.
 *
 * `from` is when the database was seeded and `to` is the moment it should appear to be seeded;
 * `to` may be earlier than `from`, which moves the dates back. All changes are made in one
 * transaction: when anything fails the file is left as it was and the error is thrown.
 *
 * Returns `days`, the number of days the dates moved; `datedFrom`, the moved seed moment
 * (`from` plus `days`); and `changed`, the number of changed values per "table.column".
 * With less than a day between `from` and `to` the file is not opened for writing.
 *
 * Call it once on a file: it does not record that it ran, and a second call moves the dates
 * again.
 */
export const shiftDemoDates = (file, { from, to }) => {
  const days = wholeDaysBetween(from, to)
  const datedFrom = new Date(from.getTime() + days * DAY_MS)
  const changed = new Map()
  if (days === 0) return { days, datedFrom, changed }

  const newsletterBefore = nextNewsletterDate(from).getTime()
  const newsletterAfter = nextNewsletterDate(datedFrom).getTime()
  const shiftDate = (date) =>
    new Date(date.getTime() === newsletterBefore ? newsletterAfter : date.getTime() + days * DAY_MS)
  const shiftTimestamps = (text) =>
    text.replace(STORED_TIMESTAMP, (stored) => {
      const date = new Date(stored)
      return Number.isNaN(date.getTime()) ? stored : shiftDate(date).toISOString()
    })

  const db = new DatabaseSync(file)
  try {
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all()
      .map((table) => table.name)
    const columnsOf = (table) =>
      db
        .prepare('SELECT name FROM pragma_table_info(?)')
        .all(table)
        .map((column) => column.name)

    // Read before anything is written: both the session dates and the dates the row phrases are
    // anchored to are themselves moved below.
    const sessionPhrases = new Map()
    if (tables.includes('sessions') && columnsOf('sessions').includes('starts_at')) {
      const rows = db.prepare('SELECT DISTINCT starts_at FROM sessions').all()
      for (const { starts_at: startsAt } of rows) {
        const before = new Date(startsAt)
        if (typeof startsAt !== 'string' || Number.isNaN(before.getTime())) continue
        const after = shiftDate(before)
        for (const phrase of [shortDate, longDate, sessionLabelDate]) {
          sessionPhrases.set(phrase(before), phrase(after))
        }
      }
    }
    /** Per "table.column": the phrases to replace in each row, by rowid. */
    const rowPhrases = new Map()
    for (const rule of ROW_PHRASES) {
      if (!tables.includes(rule.table)) continue
      let rows
      try {
        rows = db
          .prepare(
            `SELECT rowid AS row, ${rule.anchor} AS anchor FROM ${quoteIdentifier(rule.table)}`,
          )
          .all()
      } catch {
        // A version of the site without the anchor's column has no such text to move.
        continue
      }
      const byRow = new Map()
      for (const { row, anchor } of rows) {
        const before = new Date(anchor)
        if (typeof anchor !== 'string' || Number.isNaN(before.getTime())) continue
        byRow.set(row, new Map([[rule.phrase(before), rule.phrase(shiftDate(before))]]))
      }
      for (const column of rule.columns) rowPhrases.set(`${rule.table}.${column}`, byRow)
    }

    db.exec('BEGIN')
    try {
      for (const table of tables) {
        const columns = columnsOf(table)
        const rows = db
          .prepare(`SELECT rowid AS "rowid:row", * FROM ${quoteIdentifier(table)}`)
          .all()
        for (const row of rows) {
          for (const column of columns) {
            const before = row[column]
            if (typeof before !== 'string') continue
            const name = `${table}.${column}`
            if (FIXED_COLUMNS.has(name)) continue
            let after = shiftTimestamps(before)
            after = replacePhrases(after, sessionPhrases)
            const ownPhrases = rowPhrases.get(name)?.get(row['rowid:row'])
            if (ownPhrases) after = replacePhrases(after, ownPhrases)
            if (after === before) continue
            db.prepare(
              `UPDATE ${quoteIdentifier(table)} SET ${quoteIdentifier(column)} = ? WHERE rowid = ?`,
            ).run(after, row['rowid:row'])
            changed.set(name, (changed.get(name) ?? 0) + 1)
          }
        }
      }
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  } finally {
    db.close()
  }
  return { days, datedFrom, changed }
}
