import { sql } from '@payloadcms/db-sqlite'
import type { Payload } from 'payload'

/**
 * Demo history for the homepage hero experiment: four weeks of exposures and conversions, so
 * the experiment results view in the admin panel has something to chart on a fresh install.
 *
 * The events are generated, not recorded, and always the same: a fixed-seed random generator
 * decides how many visitors a day had, which variant each one saw and who clicked. Only the
 * dates depend on when the seed runs. The seed marks them as demo data like everything else it
 * makes, so the read-only viewer sees them, and the public /showcase page leaves them out of
 * its "real visits" table.
 */

const DAY_MS = 86_400_000

/** Number of whole UTC days of history, ending yesterday. */
export const SEEDED_EXPERIMENT_DAYS = 28

/** Prefix of every generated visitor id. Real visitor ids are random UUIDs. */
export const SEEDED_VISITOR_PREFIX = 'demo-visitor-'

/** Share of the visitors that gets each variant: the weights of the seeded `home-hero` flag. */
const SHARE_OF_A = 0.6

/**
 * The conversion rates the events are drawn from. Variant b, the beginner pitch, is set a few
 * points above the control: a difference of the size a change of headline plausibly makes, and
 * small enough that four weeks of this traffic do not settle it.
 */
const TRUE_RATE = { a: 0.11, b: 0.14 } as const

/**
 * Visitors per day relative to the average, by the number of days before the seed day modulo
 * seven. It gives the chart a weekly rhythm. It is keyed on the distance to the seed day and not
 * on the weekday, so the history looks the same whichever day the seed runs (the Docker image
 * moves the dates of a template that was seeded on another day, docker/shift-dates.mjs).
 */
const WEEKLY_RHYTHM = [1.3, 1.45, 1.1, 0.85, 0.8, 0.9, 1.0]

/** Average number of visitors on a day. */
const VISITORS_PER_DAY = 45

/** A small deterministic random generator (mulberry32): the same seed gives the same numbers. */
const randomGenerator = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

export interface SeededExperimentEvent {
  experiment: 'home-hero'
  variant: 'a' | 'b'
  type: 'exposure' | 'conversion'
  visitorId: string
  createdAt: string
}

/**
 * The demo events for a seed run at `now`. Every event lies on one of the
 * `SEEDED_EXPERIMENT_DAYS` whole UTC days before the day of `now`, between 08:00 and 22:10 UTC,
 * so none is in the future and a conversion is on the same UTC day as its exposure. Each visitor
 * has one exposure and at most one conversion, a few minutes later.
 */
export const seededExperimentEvents = (now: Date): SeededExperimentEvent[] => {
  const random = randomGenerator(20261212)
  const today = Date.parse(`${now.toISOString().slice(0, 10)}T00:00:00.000Z`)
  const events: SeededExperimentEvent[] = []
  let visitor = 0
  for (let daysAgo = SEEDED_EXPERIMENT_DAYS; daysAgo >= 1; daysAgo--) {
    const dayStart = today - daysAgo * DAY_MS
    const visitors = Math.round(
      VISITORS_PER_DAY * WEEKLY_RHYTHM[daysAgo % 7] * (0.85 + 0.3 * random()),
    )
    for (let i = 0; i < visitors; i++) {
      visitor += 1
      const visitorId = `${SEEDED_VISITOR_PREFIX}${String(visitor).padStart(4, '0')}`
      const variant = random() < SHARE_OF_A ? 'a' : 'b'
      const seenAt = dayStart + Math.floor((8 + 14 * random()) * 3_600_000)
      events.push({
        experiment: 'home-hero',
        variant,
        type: 'exposure',
        visitorId,
        createdAt: new Date(seenAt).toISOString(),
      })
      const converts = random() < TRUE_RATE[variant]
      const clickedAfter = 20_000 + Math.floor(random() * 240_000)
      if (converts) {
        events.push({
          experiment: 'home-hero',
          variant,
          type: 'conversion',
          visitorId,
          createdAt: new Date(seenAt + clickedAfter).toISOString(),
        })
      }
    }
  }
  return events
}

/**
 * Stores the demo events, unless the database already has generated ones (a seed without
 * `reset` on a database that was seeded before).
 *
 * The rows are written with a few multi-row inserts straight to the SQLite table. Creating some
 * 1,400 documents one by one through Payload would take the seed, and every test file that
 * seeds, several seconds longer; the collection has no hooks that the inserts would skip. The
 * demo data marker is not set here: the seed marks everything it made when it is done.
 */
export const seedExperimentEvents = async (payload: Payload, now = new Date()): Promise<number> => {
  const db = payload.db as unknown as {
    drizzle: { all: <Row>(query: ReturnType<typeof sql>) => Promise<Row[]> }
  }
  const [{ count }] = await db.drizzle.all<{ count: number }>(
    sql`SELECT COUNT(*) AS count FROM experiment_events WHERE visitor_id LIKE ${`${SEEDED_VISITOR_PREFIX}%`}`,
  )
  if (Number(count) > 0) return 0

  const events = seededExperimentEvents(now)
  const BATCH = 200
  for (let start = 0; start < events.length; start += BATCH) {
    const rows = events
      .slice(start, start + BATCH)
      .map(
        (event) =>
          sql`(${event.experiment}, ${event.variant}, ${event.type}, ${event.visitorId}, ${event.createdAt}, ${event.createdAt})`,
      )
    await db.drizzle.all(
      sql`INSERT INTO experiment_events (experiment, variant, type, visitor_id, created_at, updated_at) VALUES ${sql.join(rows, sql`, `)}`,
    )
  }
  return events.length
}
