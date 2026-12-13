import { spawnSync } from 'child_process'
import fs from 'fs'
import { DatabaseSync } from 'node:sqlite'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { nextNewsletterDate as seedNewsletterDate } from '@/seed/mailing'

import { nextNewsletterDate, shiftDemoDates, wholeDaysBetween } from '../../docker/shift-dates.mjs'

/**
 * docker/shift-dates.mjs, which moves the dates of the demo data to the day the container
 * installs it, and the part of docker/prepare-data.mjs that calls it. Both run against a small
 * hand-made database with one row of each kind of date the seed writes. The same shift on a
 * database made by the real seed is in docker-dates-seed.int.spec.ts.
 */

const DAY_MS = 86_400_000
/** A Saturday evening. The first session is three days later, on Tuesday 15 December. */
const SEEDED_AT = new Date('2026-12-12T19:02:20.000Z')

const DEMO_DATA = `
  CREATE TABLE sessions (id integer PRIMARY KEY, starts_at text NOT NULL, label text, seats numeric);
  INSERT INTO sessions VALUES
    (1, '2026-12-15T17:00:00.000Z', 'Wheel Throwing — 2026-12-15 17:00', 8),
    (2, '2026-12-22T17:00:00.000Z', 'Wheel Throwing — 2026-12-22 17:00', 8);

  CREATE TABLE notifications (id integer PRIMARY KEY, message text, created_at text);
  INSERT INTO notifications VALUES
    (1, '{"text":"See you on Tue 15 Dec at 18:00, and again on Tue 22 Dec."}', '2026-12-09T19:02:19.700Z');

  CREATE TABLE emails (id integer PRIMARY KEY, subject text, variables text, scheduled_at text);
  INSERT INTO emails VALUES
    (1, 'Booked: Wheel Throwing on Tuesday 15 December (KC-1)',
        '{"startsAt":"2026-12-15T17:00:00.000Z","sessionDate":"Tuesday 15 December"}', NULL),
    (2, 'Studio notes for 1 January 2027', '{"issueDate":"2027-01-01T08:00:00.000Z"}',
        '2027-01-01T08:00:00.000Z');

  CREATE TABLE payload_jobs (id integer PRIMARY KEY, wait_until text);
  INSERT INTO payload_jobs VALUES (1, '2027-01-01T08:00:00.000Z'), (2, '2026-12-14T17:00:00.000Z');

  CREATE TABLE invoices (id integer PRIMARY KEY, number text, created_at text);
  INSERT INTO invoices VALUES (1, 'INV-1797102139174-611', '2026-11-12T19:02:19.285Z');
  CREATE TABLE invoices_items (id text PRIMARY KEY, _parent_id integer, description text);
  INSERT INTO invoices_items VALUES ('a1', 1, 'Studio Member membership, November 2026');
  CREATE TABLE payments (id integer PRIMARY KEY, description text, provider_data text, created_at text);
  INSERT INTO payments VALUES
    (1, 'Studio Member membership, November 2026',
        '{"raw":{"description":"Studio Member membership, November 2026"},"timestamp":"2026-12-12T19:02:19.294Z"}',
        '2026-11-12T19:02:19.285Z');

  CREATE TABLE email_templates (id integer PRIMARY KEY, sample_variables text, created_at text);
  INSERT INTO email_templates VALUES
    (1, '{"startsAt":"2026-12-15T17:00:00.000Z","sessionDate":"Tuesday 15 December"}', '2026-12-12T19:02:19.328Z');
`

let dir: string

const createDatabase = (file: string, sql: string) => {
  const db = new DatabaseSync(file)
  db.exec(sql)
  db.close()
}

/** Every row of `table` in the database at `file`, ordered by its first column. */
const rowsOf = (file: string, table: string) => {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    return db
      .prepare(`SELECT * FROM ${table} ORDER BY 1`)
      .all()
      .map((row) => ({ ...row }))
  } finally {
    db.close()
  }
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiln-dates-'))
})

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('shiftDemoDates', () => {
  let file: string
  /** Ten days and some hours after the seed: a whole-day shift of ten. */
  const shiftTenDays = () =>
    shiftDemoDates(file, { from: SEEDED_AT, to: new Date('2026-12-23T07:30:00.000Z') })

  beforeEach(() => {
    file = path.join(dir, 'kiln.db')
    createDatabase(file, DEMO_DATA)
  })

  it('rounds the shift down to whole days and keeps the time of day', () => {
    const result = shiftTenDays()
    expect(result.days).toBe(10)
    expect(result.datedFrom.toISOString()).toBe('2026-12-22T19:02:20.000Z')
    expect(rowsOf(file, 'sessions').map((session) => session.starts_at)).toEqual([
      '2026-12-25T17:00:00.000Z',
      '2027-01-01T17:00:00.000Z',
    ])
    expect(result.changed.get('sessions.starts_at')).toBe(2)
  })

  it('rewrites the session dates written out in text, each one once', () => {
    shiftTenDays()
    // 15 December moves to Friday 25 December and 22 December to Friday 1 January. The weekday
    // moves with the date: the seed counts days from the seed day, it does not pick weekdays.
    expect(rowsOf(file, 'sessions').map((session) => session.label)).toEqual([
      'Wheel Throwing — 2026-12-25 17:00',
      'Wheel Throwing — 2027-01-01 17:00',
    ])
    expect(rowsOf(file, 'notifications')[0]).toEqual({
      id: 1,
      message: '{"text":"See you on Fri 25 Dec at 18:00, and again on Fri 1 Jan."}',
      created_at: '2026-12-19T19:02:19.700Z',
    })
    expect(rowsOf(file, 'emails')[0]).toEqual({
      id: 1,
      subject: 'Booked: Wheel Throwing on Friday 25 December (KC-1)',
      variables: '{"startsAt":"2026-12-25T17:00:00.000Z","sessionDate":"Friday 25 December"}',
      scheduled_at: null,
    })
  })

  it('does not move a session twice when its new date is another session’s old date', () => {
    shiftDemoDates(file, { from: SEEDED_AT, to: new Date(SEEDED_AT.getTime() + 7 * DAY_MS) })
    expect(rowsOf(file, 'notifications')[0].message).toBe(
      '{"text":"See you on Tue 22 Dec at 18:00, and again on Tue 29 Dec."}',
    )
    expect(rowsOf(file, 'sessions').map((session) => session.label)).toEqual([
      'Wheel Throwing — 2026-12-22 17:00',
      'Wheel Throwing — 2026-12-29 17:00',
    ])
  })

  it('keeps the newsletter on the first day of the month after the new seed day', () => {
    // 25 days later the seed day is 6 January, so the next issue is that of 1 February.
    shiftDemoDates(file, { from: SEEDED_AT, to: new Date(SEEDED_AT.getTime() + 25 * DAY_MS) })
    expect(rowsOf(file, 'emails')[1]).toEqual({
      id: 2,
      subject: 'Studio notes for 1 February 2027',
      variables: '{"issueDate":"2027-02-01T08:00:00.000Z"}',
      scheduled_at: '2027-02-01T08:00:00.000Z',
    })
    expect(rowsOf(file, 'payload_jobs').map((job) => job.wait_until)).toEqual([
      '2027-02-01T08:00:00.000Z',
      '2027-01-08T17:00:00.000Z',
    ])
  })

  it('schedules the newsletter by the same rule as the seed', () => {
    for (const now of [
      SEEDED_AT,
      new Date('2027-01-31T23:59:59.000Z'),
      new Date('2028-02-29T00:00:00.000Z'),
    ]) {
      expect(nextNewsletterDate(now)).toEqual(seedNewsletterDate(now))
    }
  })

  it('names the month a membership payment falls in after the shift', () => {
    // 12 November plus 25 days is 7 December.
    shiftDemoDates(file, { from: SEEDED_AT, to: new Date(SEEDED_AT.getTime() + 25 * DAY_MS) })
    expect(rowsOf(file, 'payments')[0]).toEqual({
      id: 1,
      description: 'Studio Member membership, December 2026',
      provider_data:
        '{"raw":{"description":"Studio Member membership, December 2026"},"timestamp":"2027-01-06T19:02:19.294Z"}',
      created_at: '2026-12-07T19:02:19.285Z',
    })
    expect(rowsOf(file, 'invoices_items')[0].description).toBe(
      'Studio Member membership, December 2026',
    )
    // An invoice number contains the time it was made, but it is an identifier.
    expect(rowsOf(file, 'invoices')[0].number).toBe('INV-1797102139174-611')
  })

  it('leaves the sample values of email templates and values that are no dates', () => {
    shiftTenDays()
    expect(rowsOf(file, 'email_templates')[0]).toEqual({
      id: 1,
      sample_variables:
        '{"startsAt":"2026-12-15T17:00:00.000Z","sessionDate":"Tuesday 15 December"}',
      created_at: '2026-12-22T19:02:19.328Z',
    })
    expect(rowsOf(file, 'sessions').map((session) => session.seats)).toEqual([8, 8])
  })

  it('changes nothing when less than a day has passed', () => {
    const before = fs.readFileSync(file)
    const result = shiftDemoDates(file, {
      from: SEEDED_AT,
      to: new Date(SEEDED_AT.getTime() + DAY_MS - 1),
    })
    expect(result.days).toBe(0)
    expect(result.datedFrom).toEqual(SEEDED_AT)
    expect(result.changed.size).toBe(0)
    expect(fs.readFileSync(file).equals(before)).toBe(true)
  })

  it('moves the dates back and restores them', () => {
    const before = Object.fromEntries(
      ['sessions', 'notifications', 'emails', 'payload_jobs', 'payments', 'invoices_items'].map(
        (table) => [table, rowsOf(file, table)],
      ),
    )
    const later = new Date(SEEDED_AT.getTime() + 45 * DAY_MS)
    shiftDemoDates(file, { from: SEEDED_AT, to: later })
    const back = shiftDemoDates(file, { from: later, to: SEEDED_AT })
    expect(back.days).toBe(-45)
    for (const [table, rows] of Object.entries(before)) expect(rowsOf(file, table)).toEqual(rows)
  })

  it('counts whole days, rounded down', () => {
    expect(wholeDaysBetween(SEEDED_AT, new Date(SEEDED_AT.getTime() + 3 * DAY_MS - 1))).toBe(2)
    expect(wholeDaysBetween(SEEDED_AT, new Date(SEEDED_AT.getTime() + 3 * DAY_MS))).toBe(3)
    expect(wholeDaysBetween(SEEDED_AT, new Date(SEEDED_AT.getTime() - 1))).toBe(-1)
  })
})

describe('docker/prepare-data.mjs with a template from an older image', () => {
  const SCRIPT = path.resolve('docker/prepare-data.mjs')
  /** The template is 30 days and one hour old when the container starts. */
  const AGE_DAYS = 30
  let seededAt: Date
  let dataFile: string
  let datedFromFile: string

  const prepareData = (env: Record<string, string> = {}) =>
    spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', SCRIPT], {
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        NODE_ENV: 'production',
        PAYLOAD_SECRET: 'a-secret-for-this-test-only',
        SEED_DIR: path.join(dir, 'seed'),
        DATABASE_URL: `file:${dataFile}`,
        MEDIA_DIR: path.join(dir, 'data', 'media'),
        ...env,
      },
    })

  const firstSession = () => new Date(String(rowsOf(dataFile, 'sessions')[0].starts_at))
  /**
   * The day the data is dated from when the template is installed now. The dates move by whole
   * days, so the data keeps the time of day of the seed (19:02:20 UTC): earlier in the day than
   * that, it is dated from yesterday evening and this is not today's date.
   */
  const datedFromDay = () =>
    new Date(seededAt.getTime() + wholeDaysBetween(seededAt, new Date()) * DAY_MS)
      .toISOString()
      .slice(0, 10)

  beforeEach(() => {
    fs.mkdirSync(path.join(dir, 'seed', 'media'), { recursive: true })
    fs.mkdirSync(path.join(dir, 'data'))
    dataFile = path.join(dir, 'data', 'kiln.db')
    datedFromFile = path.join(dir, 'data', 'demo-data-dated-from')

    // The hand-made data is dated from SEEDED_AT. Move it so that it is dated from 30 days and
    // one hour before the test runs, whenever that is.
    seededAt = new Date(Date.now() - AGE_DAYS * DAY_MS - 3_600_000)
    const template = path.join(dir, 'seed', 'kiln.db')
    createDatabase(template, DEMO_DATA)
    const aligned = shiftDemoDates(template, { from: SEEDED_AT, to: seededAt })
    // Keep the seed's time of day, as the shift does.
    seededAt = aligned.datedFrom
    fs.writeFileSync(path.join(dir, 'seed', 'seeded-at'), seededAt.toISOString())
  })

  it('moves the dates forward on the first start and records the day', () => {
    expect(
      new Date(
        String(rowsOf(path.join(dir, 'seed', 'kiln.db'), 'sessions')[0].starts_at),
      ).getTime(),
    ).toBeLessThan(Date.now())

    const result = prepareData()
    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
    const days = wholeDaysBetween(seededAt, new Date())
    expect(days).toBeGreaterThanOrEqual(AGE_DAYS)
    expect(result.stdout).toContain(`moved its dates ${days} days forward`)
    expect(result.stdout).toContain(`demo data dated from ${datedFromDay()}`)
    expect(result.stdout).not.toContain('WARNING')

    const datedFrom = new Date(fs.readFileSync(datedFromFile, 'utf8').trim())
    expect(datedFrom.getTime()).toBe(seededAt.getTime() + days * DAY_MS)
    // The first session starts at 17:00:00 three days after the seed day, and the seed ran at
    // 19:02:20: three days minus 2 hours, 2 minutes and 20 seconds after that moment.
    expect(firstSession().getTime()).toBe(datedFrom.getTime() + 3 * DAY_MS - 7_340_000)
    expect(firstSession().getTime()).toBeGreaterThan(Date.now())
    // The template itself is not written to.
    expect(
      new Date(
        String(rowsOf(path.join(dir, 'seed', 'kiln.db'), 'sessions')[0].starts_at),
      ).getTime(),
    ).toBeLessThan(Date.now())
  })

  it('does not move the dates again on a restart', () => {
    prepareData()
    const session = firstSession()
    const database = fs.readFileSync(dataFile)

    const restart = prepareData()
    expect(restart.status).toBe(0)
    expect(restart.stdout).toContain('Keeping the database')
    expect(restart.stdout).toContain(`Demo data dated from ${datedFromDay()}.`)
    expect(restart.stdout).not.toContain('moved its dates')
    expect(restart.stdout).not.toContain('WARNING')
    expect(firstSession()).toEqual(session)
    expect(fs.readFileSync(dataFile).equals(database)).toBe(true)
  })

  it('warns on a restart when the data was installed days ago, and leaves it alone', () => {
    prepareData()
    const database = fs.readFileSync(dataFile)
    const installed = new Date(Date.now() - 9 * DAY_MS - 60_000)
    fs.writeFileSync(datedFromFile, installed.toISOString())

    const restart = prepareData()
    expect(restart.status).toBe(0)
    expect(restart.stdout).toContain(
      `Demo data dated from ${installed.toISOString().slice(0, 10)}.`,
    )
    expect(restart.stdout).toContain('WARNING: the demo data was installed 9 days ago')
    expect(restart.stdout).toContain('RESEED_ON_START=true')
    expect(fs.readFileSync(dataFile).equals(database)).toBe(true)
    expect(fs.readFileSync(datedFromFile, 'utf8')).toBe(installed.toISOString())
  })

  it('says nothing about dates for a database without a recorded day', () => {
    prepareData()
    fs.rmSync(datedFromFile)
    const database = fs.readFileSync(dataFile)

    const restart = prepareData()
    expect(restart.stdout).toContain('Keeping the database')
    expect(restart.stdout).not.toContain('ated from')
    expect(fs.existsSync(datedFromFile)).toBe(false)
    expect(fs.readFileSync(dataFile).equals(database)).toBe(true)
  })

  it('dates the data from today again with RESEED_ON_START=true', () => {
    prepareData()
    // As if the first start was nine days ago: the sessions and the record are nine days behind.
    const earlier = new Date(Date.now() - 9 * DAY_MS)
    shiftDemoDates(dataFile, { from: new Date(), to: earlier })
    fs.writeFileSync(datedFromFile, earlier.toISOString())

    const reseed = prepareData({ RESEED_ON_START: 'true' })
    expect(reseed.status).toBe(0)
    expect(reseed.stdout).toContain(`demo data dated from ${datedFromDay()}`)
    expect(reseed.stdout).not.toContain('WARNING')
    expect(firstSession().getTime()).toBeGreaterThan(Date.now())
    expect(fs.readFileSync(datedFromFile, 'utf8').slice(0, 10)).toBe(datedFromDay())
  })

  it('keeps the record of the old data with its backup on ON_SCHEMA_CHANGE=reseed', () => {
    prepareData()
    const recorded = fs.readFileSync(datedFromFile, 'utf8')
    const db = new DatabaseSync(dataFile)
    db.exec('DROP TABLE payload_jobs')
    db.close()

    const reseed = prepareData({ ON_SCHEMA_CHANGE: 'reseed' })
    expect(reseed.status).toBe(0)
    expect(reseed.stdout).toContain('missing: table payload_jobs')
    expect(reseed.stdout).toContain(`demo data dated from ${datedFromDay()}`)
    expect(
      fs.readFileSync(path.join(dir, 'data', 'before-reseed', 'demo-data-dated-from'), 'utf8'),
    ).toBe(recorded)
    expect(firstSession().getTime()).toBeGreaterThan(Date.now())
  })

  it('installs the data as it is when the image does not say when it was seeded', () => {
    fs.rmSync(path.join(dir, 'seed', 'seeded-at'))
    const result = prepareData()
    expect(result.status).toBe(0)
    expect(result.stdout).toContain(
      'WARNING: the image does not say when its demo data was generated',
    )
    expect(fs.existsSync(datedFromFile)).toBe(false)
    expect(firstSession().getTime()).toBeLessThan(Date.now())
  })

  it('does not move the dates of a template from the future', () => {
    // The clock of the machine that runs the container is behind the one that built the image.
    const ahead = new Date(Date.now() + 2 * DAY_MS)
    fs.writeFileSync(path.join(dir, 'seed', 'seeded-at'), ahead.toISOString())
    const template = fs.readFileSync(path.join(dir, 'seed', 'kiln.db'))

    const result = prepareData()
    expect(result.status).toBe(0)
    expect(result.stdout).not.toContain('moved its dates')
    expect(fs.readFileSync(dataFile).equals(template)).toBe(true)
  })
})
