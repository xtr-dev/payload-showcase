import { sql } from '@payloadcms/db-sqlite'
import type { Payload } from 'payload'

/**
 * Demo history for the experiment results view in the admin panel: four experiments, each with
 * an outcome the view words differently (`SEEDED_EXPERIMENTS`). Only `home-hero` runs on a page
 * of the site; the other three exist as flags and as this history, and say so in their
 * descriptions (./featureFlags.ts).
 *
 * The events are generated, not recorded, and always the same: a fixed-seed random generator
 * decides how many visitors a day had, which variant each one saw and who clicked. Only the
 * dates depend on when the seed runs. The seed marks them as demo data like everything else it
 * makes, so the read-only viewer sees them, and the public /showcase page leaves them out of
 * its "real visits" table.
 */

const DAY_MS = 86_400_000

/** Prefix of every generated visitor id. Real visitor ids are random UUIDs. */
export const SEEDED_VISITOR_PREFIX = 'demo-visitor-'

/**
 * Visitors per day relative to the average, by the number of days before the seed day modulo
 * seven. It gives the charts a weekly rhythm. It is keyed on the distance to the seed day and
 * not on the weekday, so the history looks the same whichever day the seed runs (the Docker
 * image moves the dates of a template that was seeded on another day, docker/shift-dates.mjs).
 */
const WEEKLY_RHYTHM = [1.3, 1.45, 1.1, 0.85, 0.8, 0.9, 1.0]

/** A small deterministic random generator (mulberry32): the same seed gives the same numbers. */
const randomGenerator = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

/** How the history of one experiment is generated. */
export interface SeededExperiment {
  /** Name of the flag in ./featureFlags.ts whose variants and weights this history follows. */
  name: string
  /** Number of whole UTC days with events. */
  days: number
  /**
   * How many days before the seed day the last day with events lies: 1 (yesterday) for an
   * experiment that still runs, more for one that was stopped.
   */
  lastDayAgo: number
  /** Average number of visitors on a day, over all variants. */
  visitorsPerDay: number
  /**
   * Per variant, the share of the visitors it is assigned (the flag's weights) and the
   * conversion rate its visitors are drawn with.
   */
  variants: Array<{ name: 'a' | 'b'; share: number; rate: number }>
  /**
   * A tracking fault: from the `fromDay`th day of the history on (1 is the first day), this
   * share of the variant's visitors who do not convert leave no exposure event, as if the
   * exposure were only sent once a slow part of the page had loaded. It skews the split and
   * inflates the variant's recorded conversion rate.
   */
  lostExposures?: { variant: 'a' | 'b'; fromDay: number; share: number }
  /** Seed of this experiment's random generator. */
  randomSeed: number
}

/**
 * The four seeded experiments, one for each thing the results view can say:
 *
 * - `home-hero`: a difference whose 95% interval lies clear of zero. Four weeks at 60 visitors a
 *   day, with variant b drawn 5 points above the control.
 * - `booking-button-label`: no difference can be shown. Three weeks at 30 visitors a day with
 *   the variants drawn one point apart, far less than this much traffic can tell from zero.
 * - `gift-card-amounts`: too young to compare. Four days at 18 visitors a day leave each variant
 *   well under the 100 visitors the view asks for.
 * - `membership-price-table`: a split mismatch. Configured 50/50 and drawn with the same rate
 *   for both variants, but from its sixth day variant b lost 70% of the exposures of visitors
 *   who did not convert. Its split comes out near 61/39 and b's recorded rate at about twice
 *   the control's, which a comparison would report as a clear gain. The experiment stopped
 *   three days before the seed day.
 */
export const SEEDED_EXPERIMENTS: SeededExperiment[] = [
  {
    name: 'home-hero',
    days: 28,
    lastDayAgo: 1,
    visitorsPerDay: 60,
    variants: [
      { name: 'a', share: 0.6, rate: 0.1 },
      { name: 'b', share: 0.4, rate: 0.15 },
    ],
    randomSeed: 20261212,
  },
  {
    name: 'booking-button-label',
    days: 21,
    lastDayAgo: 1,
    visitorsPerDay: 30,
    variants: [
      { name: 'a', share: 0.5, rate: 0.18 },
      { name: 'b', share: 0.5, rate: 0.19 },
    ],
    randomSeed: 20261213,
  },
  {
    name: 'gift-card-amounts',
    days: 4,
    lastDayAgo: 1,
    visitorsPerDay: 18,
    variants: [
      { name: 'a', share: 0.5, rate: 0.12 },
      { name: 'b', share: 0.5, rate: 0.12 },
    ],
    randomSeed: 20261214,
  },
  {
    name: 'membership-price-table',
    days: 14,
    lastDayAgo: 3,
    visitorsPerDay: 32,
    variants: [
      { name: 'a', share: 0.5, rate: 0.12 },
      { name: 'b', share: 0.5, rate: 0.12 },
    ],
    lostExposures: { variant: 'b', fromDay: 6, share: 0.7 },
    randomSeed: 20261217,
  },
]

/** The longest seeded history reaches this many days back from the seed day. */
export const SEEDED_EXPERIMENT_DAYS = Math.max(
  ...SEEDED_EXPERIMENTS.map((experiment) => experiment.days + experiment.lastDayAgo - 1),
)

export interface SeededExperimentEvent {
  experiment: string
  variant: 'a' | 'b'
  type: 'exposure' | 'conversion'
  visitorId: string
  createdAt: string
}

/**
 * The demo events for a seed run at `now`. Every event lies on a whole UTC day before the day of
 * `now`, between 08:00 and 22:10 UTC, so none is in the future and a conversion is on the same
 * UTC day as its exposure. Each visitor has one exposure and at most one conversion, a few
 * minutes later, and belongs to one experiment.
 */
export const seededExperimentEvents = (now: Date): SeededExperimentEvent[] => {
  const today = Date.parse(`${now.toISOString().slice(0, 10)}T00:00:00.000Z`)
  const events: SeededExperimentEvent[] = []
  let visitor = 0
  for (const experiment of SEEDED_EXPERIMENTS) {
    const random = randomGenerator(experiment.randomSeed)
    const [first, second] = experiment.variants
    const lost = experiment.lostExposures
    for (let day = 1; day <= experiment.days; day++) {
      const daysAgo = experiment.lastDayAgo + experiment.days - day
      const dayStart = today - daysAgo * DAY_MS
      const visitors = Math.round(
        experiment.visitorsPerDay * WEEKLY_RHYTHM[daysAgo % 7] * (0.85 + 0.3 * random()),
      )
      for (let i = 0; i < visitors; i++) {
        visitor += 1
        const visitorId = `${SEEDED_VISITOR_PREFIX}${String(visitor).padStart(4, '0')}`
        const { name: variant, rate } = random() < first.share ? first : second
        const seenAt = dayStart + Math.floor((8 + 14 * random()) * 3_600_000)
        const converts = random() < rate
        const clickedAfter = 20_000 + Math.floor(random() * 240_000)
        // Drawn for every visitor, so that a history without a fault uses the same numbers as
        // it would with one.
        const exposureLost = random() < (lost?.share ?? 0)
        if (lost && lost.variant === variant && day >= lost.fromDay && !converts && exposureLost) {
          continue
        }
        events.push({
          experiment: experiment.name,
          variant,
          type: 'exposure',
          visitorId,
          createdAt: new Date(seenAt).toISOString(),
        })
        if (converts) {
          events.push({
            experiment: experiment.name,
            variant,
            type: 'conversion',
            visitorId,
            createdAt: new Date(seenAt + clickedAfter).toISOString(),
          })
        }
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
 * 3,000 documents one by one through Payload would take the seed, and every test file that
 * seeds, several seconds longer; the collection has no hooks that the inserts would skip. The
 * rows are inserted with the demo data marker set. The seed marks everything else it made when
 * it is done (`markDemoData` in src/access/viewer.ts), and leaves rows that are marked already
 * alone: the database adapter updates them one by one, which took some 30 seconds for these
 * rows and made tests that seed time out on a busy machine.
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
          sql`(${event.experiment}, ${event.variant}, ${event.type}, ${event.visitorId}, 1, ${event.createdAt}, ${event.createdAt})`,
      )
    await db.drizzle.all(
      sql`INSERT INTO experiment_events (experiment, variant, type, visitor_id, demo_data, created_at, updated_at) VALUES ${sql.join(rows, sql`, `)}`,
    )
  }
  return events.length
}
