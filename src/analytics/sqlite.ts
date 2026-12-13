import { sql } from '@payloadcms/db-sqlite'
import type { Payload } from 'payload'

import type {
  AggregateQuery,
  DailyCounts,
  EventFilter,
  ExperimentAggregator,
  Period,
  VariantCounts,
} from './types'

/** A fragment of SQL with bound parameters, as drizzle's `sql` tag builds it. */
type Sql = ReturnType<typeof sql>

/** What this file uses of Payload's SQLite adapter: its drizzle client, for raw queries. */
type SqliteDatabase = { drizzle: { all: <Row>(query: Sql) => Promise<Row[]> } }

/**
 * `ExperimentAggregator` for Payload's SQLite adapter. Every number is computed by SQLite with
 * `GROUP BY`; the rows that come back are one per variant, or one per day and variant, never one
 * per event.
 *
 * The queries name the table and columns the adapter derives from the `experiment-events`
 * collection (`experiment_events`, `visitor_id`, `created_at`, `demo_data`).
 *
 * Days are UTC days. The adapter stores `createdAt` as ISO 8601 text in UTC
 * (`2026-12-15T17:00:00.000Z`), so the day is its first ten characters and a period is a plain
 * text comparison, both of which the compound index on (experiment, type, created_at) serves.
 * SQLite has no time zone database: the site's zone (Europe/Amsterdam) could only be
 * approximated with a fixed offset, which is wrong for half the year.
 */
export const sqliteAggregator = (payload: Payload): ExperimentAggregator => {
  const db = payload.db as unknown as SqliteDatabase
  const all = <Row>(query: Sql) => db.drizzle.all<Row>(query)

  const demoOnly = (filter: EventFilter, alias?: string): Sql =>
    filter.demoDataOnly
      ? alias
        ? sql` AND ${sql.raw(alias)}.demo_data = 1`
        : sql` AND demo_data = 1`
      : sql``

  /** Limits `column` (a stored timestamp) to the period. */
  const within = (column: string, period: Period): Sql => {
    const name = sql.raw(column)
    return sql`${period.from ? sql` AND ${name} >= ${period.from}` : sql``}${
      period.to ? sql` AND ${name} < ${period.to}` : sql``
    }`
  }

  /**
   * Two common table expressions the summary and the series share:
   *
   * - `cohort`: per variant, the visitors whose first exposure falls in the period, with the
   *   moment of that exposure;
   * - `converted`: the visitors of `cohort` with a conversion event for the same variant in
   *   the period, with the moment of their first one.
   */
  const cohorts = ({ experiment, period, filter }: AggregateQuery): Sql => sql`
    WITH cohort AS (
      SELECT variant, visitor_id, MIN(created_at) AS first_at
      FROM experiment_events
      WHERE experiment = ${experiment} AND type = 'exposure'${demoOnly(filter)}
      GROUP BY variant, visitor_id
      HAVING 1 = 1${within('MIN(created_at)', period)}
    ),
    converted AS (
      SELECT cohort.variant AS variant, cohort.visitor_id AS visitor_id, MIN(e.created_at) AS first_at
      FROM cohort
      JOIN experiment_events e
        ON e.experiment = ${experiment} AND e.type = 'conversion'
       AND e.variant = cohort.variant AND e.visitor_id = cohort.visitor_id${demoOnly(filter, 'e')}${within('e.created_at', period)}
      GROUP BY cohort.variant, cohort.visitor_id
    )`

  /**
   * Exposure events in the period. `select` and `groupBy` are the same column expressions, the
   * first with the names the rows should carry.
   */
  const exposures = (
    { experiment, period, filter }: AggregateQuery,
    select: string,
    groupBy: string,
  ): Sql => sql`
    SELECT ${sql.raw(select)}, COUNT(*) AS exposures
    FROM experiment_events
    WHERE experiment = ${experiment} AND type = 'exposure'${demoOnly(filter)}${within('created_at', period)}
    GROUP BY ${sql.raw(groupBy)}`

  return {
    listExperiments: async (filter) => {
      const rows = await all<{ experiment: string }>(
        sql`SELECT DISTINCT experiment FROM experiment_events WHERE 1 = 1${demoOnly(filter)} ORDER BY experiment`,
      )
      return rows.map((row) => row.experiment)
    },

    getExperimentSummary: async (query) => {
      const [events, people] = await Promise.all([
        all<{ variant: string; exposures: number }>(exposures(query, 'variant', 'variant')),
        all<{ variant: string; visitors: number; conversions: number }>(sql`
          ${cohorts(query)}
          SELECT cohort.variant AS variant, COUNT(*) AS visitors, COUNT(converted.visitor_id) AS conversions
          FROM cohort
          LEFT JOIN converted
            ON converted.variant = cohort.variant AND converted.visitor_id = cohort.visitor_id
          GROUP BY cohort.variant`),
      ])
      const byVariant = new Map<string, VariantCounts>()
      const row = (variant: string): VariantCounts => {
        const existing = byVariant.get(variant)
        if (existing) return existing
        const created = { variant, exposures: 0, visitors: 0, conversions: 0 }
        byVariant.set(variant, created)
        return created
      }
      for (const { variant, exposures: count } of events) row(variant).exposures = Number(count)
      for (const { variant, visitors, conversions } of people) {
        row(variant).visitors = Number(visitors)
        row(variant).conversions = Number(conversions)
      }
      return [...byVariant.values()].sort((a, b) => a.variant.localeCompare(b.variant))
    },

    getDailySeries: async (query) => {
      const [events, visitors, conversions] = await Promise.all([
        all<{ day: string; variant: string; exposures: number }>(
          exposures(
            query,
            'substr(created_at, 1, 10) AS day, variant',
            'substr(created_at, 1, 10), variant',
          ),
        ),
        all<{ day: string; variant: string; visitors: number }>(sql`
          ${cohorts(query)}
          SELECT substr(first_at, 1, 10) AS day, variant, COUNT(*) AS visitors
          FROM cohort
          GROUP BY substr(first_at, 1, 10), variant`),
        all<{ day: string; variant: string; conversions: number }>(sql`
          ${cohorts(query)}
          SELECT substr(first_at, 1, 10) AS day, variant, COUNT(*) AS conversions
          FROM converted
          GROUP BY substr(first_at, 1, 10), variant`),
      ])
      const byKey = new Map<string, DailyCounts>()
      const row = (day: string, variant: string): DailyCounts => {
        const key = `${day} ${variant}`
        const existing = byKey.get(key)
        if (existing) return existing
        const created = { day, variant, exposures: 0, visitors: 0, conversions: 0 }
        byKey.set(key, created)
        return created
      }
      for (const { day, variant, exposures: count } of events) {
        row(day, variant).exposures = Number(count)
      }
      for (const { day, variant, visitors: count } of visitors) {
        row(day, variant).visitors = Number(count)
      }
      for (const { day, variant, conversions: count } of conversions) {
        row(day, variant).conversions = Number(count)
      }
      return [...byKey.values()].sort(
        (a, b) => a.day.localeCompare(b.day) || a.variant.localeCompare(b.variant),
      )
    },

    getExperimentSpan: async (experiment, filter) => {
      const [row] = await all<{ first: string | null; last: string | null }>(sql`
        SELECT MIN(CASE WHEN type = 'exposure' THEN created_at END) AS first, MAX(created_at) AS last
        FROM experiment_events
        WHERE experiment = ${experiment}${demoOnly(filter)}`)
      return row?.first && row.last ? { firstExposureAt: row.first, lastEventAt: row.last } : null
    },
  }
}
