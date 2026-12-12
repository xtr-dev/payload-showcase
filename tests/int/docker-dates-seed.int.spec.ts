import fs from 'fs'
import { DatabaseSync } from 'node:sqlite'
import os from 'os'
import path from 'path'
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { seed } from '@/seed'
import { nextNewsletterDate } from '@/seed/mailing'

import { shiftDemoDates } from '../../docker/shift-dates.mjs'
import { getTestPayload, type TestPayload } from '../helpers/payload'

/**
 * docker/shift-dates.mjs on a database made by the real seed, the way the image's template is
 * made. The hand-made database in docker-dates.int.spec.ts only has the kinds of dates that were
 * known when it was written; this test fails when the seed starts to write a date somewhere the
 * shift does not reach.
 */

const DAY_MS = 86_400_000
/**
 * A shift of 1000 days: far enough that no session's new date, written without a year as in
 * `Tue 15 Dec`, is the old date of another session. Text that still names an old date after
 * the shift was therefore missed.
 */
const DAYS = 1000
const STUDIO = { timeZone: 'Europe/Amsterdam' } as const
const shortDate = new Intl.DateTimeFormat('en-GB', {
  ...STUDIO,
  weekday: 'short',
  day: 'numeric',
  month: 'short',
})
const longDate = new Intl.DateTimeFormat('en-GB', {
  ...STUDIO,
  weekday: 'long',
  day: 'numeric',
  month: 'long',
})
const STORED_TIMESTAMP = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g

type Cell = { table: string; column: string; rowid: number; value: string }

/** Every text value in the database, with where it is stored. */
const textCells = (file: string): Cell[] => {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    const cells: Cell[] = []
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all()
    for (const { name: table } of tables) {
      for (const row of db.prepare(`SELECT rowid AS "rowid:row", * FROM "${table}"`).all()) {
        for (const [column, value] of Object.entries(row)) {
          if (typeof value !== 'string') continue
          cells.push({ table: String(table), column, rowid: Number(row['rowid:row']), value })
        }
      }
    }
    return cells
  } finally {
    db.close()
  }
}

let t: TestPayload
let payload: Payload
let dir: string
let file: string
let seededAt: Date
let before: Cell[]
let after: Cell[]

beforeAll(async () => {
  t = await getTestPayload()
  payload = t.payload
  await seed(payload)
  seededAt = new Date()

  // A copy in one file, as docker/seal-seed.mjs makes of the image's template.
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiln-dates-seed-'))
  file = path.join(dir, 'kiln.db')
  const source = String(process.env.DATABASE_URL).slice('file:'.length)
  const db = new DatabaseSync(source)
  db.prepare('VACUUM INTO ?').run(file)
  db.close()

  before = textCells(file)
  shiftDemoDates(file, { from: seededAt, to: new Date(seededAt.getTime() + DAYS * DAY_MS) })
  after = textCells(file)
})

afterAll(async () => {
  await t?.cleanup()
  if (dir) fs.rmSync(dir, { recursive: true, force: true })
})

const column = (cells: Cell[], table: string, name: string) =>
  cells.filter((cell) => cell.table === table && cell.column === name)

describe('shiftDemoDates on the seeded database', () => {
  it('moves every stored timestamp by the same days, apart from the documented two', () => {
    const newsletter = nextNewsletterDate(seededAt).toISOString()
    const movedNewsletter = nextNewsletterDate(
      new Date(seededAt.getTime() + DAYS * DAY_MS),
    ).toISOString()
    let timestamps = 0
    expect(after).toHaveLength(before.length)
    for (const [index, cell] of before.entries()) {
      const old = cell.value.match(STORED_TIMESTAMP) ?? []
      const moved = after[index].value.match(STORED_TIMESTAMP) ?? []
      const where = `${cell.table}.${cell.column}`
      if (where === 'email_templates.sample_variables') {
        expect(after[index].value, where).toBe(cell.value)
        continue
      }
      const expected = old.map((stored) =>
        stored === newsletter
          ? movedNewsletter
          : new Date(new Date(stored).getTime() + DAYS * DAY_MS).toISOString(),
      )
      expect(moved, where).toEqual(expected)
      timestamps += old.length
    }
    // Sessions, payments, emails, notifications and the timestamps of every document.
    expect(timestamps).toBeGreaterThan(300)
  })

  it('leaves no text that names the old date of a session', () => {
    const sessions = column(before, 'sessions', 'starts_at').map((cell) => new Date(cell.value))
    expect(sessions.length).toBeGreaterThan(10)
    const oldPhrases = sessions.flatMap((date) => [
      shortDate.format(date),
      longDate.format(date),
      date.toISOString().slice(0, 16).replace('T', ' '),
    ])
    const stale = after
      .filter((cell) => `${cell.table}.${cell.column}` !== 'email_templates.sample_variables')
      .filter((cell) => oldPhrases.some((phrase) => cell.value.includes(phrase)))
      .map((cell) => `${cell.table}.${cell.column} #${cell.rowid}`)
    expect(stale).toEqual([])
    // The old dates were there to begin with: in emails, notifications and payment lines.
    const named = before.filter((cell) => oldPhrases.some((phrase) => cell.value.includes(phrase)))
    expect(new Set(named.map((cell) => cell.table))).toEqual(
      new Set(['sessions', 'emails', 'mail_outbox', 'notifications', 'payments', 'invoices_items']),
    )
  })

  it('writes each session’s label and each booking email from the moved session date', () => {
    const starts = column(after, 'sessions', 'starts_at')
    for (const label of column(after, 'sessions', 'label')) {
      const startsAt = starts.find((cell) => cell.rowid === label.rowid)!.value
      expect(label.value.endsWith(startsAt.slice(0, 16).replace('T', ' ')), label.value).toBe(true)
    }
    const subjects = column(after, 'emails', 'subject')
    const booked = column(after, 'emails', 'variables')
      .map((cell) => ({ rowid: cell.rowid, variables: JSON.parse(cell.value) }))
      .filter(({ variables }) => variables.startsAt)
    expect(booked.length).toBeGreaterThan(0)
    for (const { rowid, variables } of booked) {
      const date = longDate.format(new Date(variables.startsAt))
      expect(variables.sessionDate).toBe(date)
      const subject = subjects.find((cell) => cell.rowid === rowid)!.value
      if (subject.startsWith('Booked:')) expect(subject).toContain(` on ${date} (`)
    }
  })

  it('names the month of each membership payment after the shift', () => {
    const created = column(after, 'payments', 'created_at')
    const memberships = column(after, 'payments', 'description').filter((cell) =>
      cell.value.includes('membership, '),
    )
    expect(memberships).toHaveLength(3)
    for (const payment of memberships) {
      const at = new Date(created.find((cell) => cell.rowid === payment.rowid)!.value)
      const month = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'UTC',
        month: 'long',
        year: 'numeric',
      }).format(at)
      expect(payment.value.endsWith(`membership, ${month}`), payment.value).toBe(true)
    }
  })
})
