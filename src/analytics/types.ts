/**
 * The contract between the experiment results and the database that counts the events. The view,
 * the endpoint and the statistics only see these types; `sqliteAggregator` in ./sqlite.ts is the
 * one implementation the showcase needs. A Postgres or MongoDB implementation of
 * `ExperimentAggregator` slots in without touching anything else (docs/analytics-plugin-notes.md
 * says what each would need).
 *
 * How things are counted, for every implementation:
 *
 * - An **exposure** is one stored event of type `exposure`. Two exposure events of one visitor
 *   are two exposures.
 * - A **visitor** is one visitor id with at least one exposure to the variant, counted once in
 *   the period of its first exposure. A visitor first exposed before the period is not a
 *   visitor of the period, however often it came back in it.
 * - A **conversion** is a visitor of the period with at least one conversion event for the same
 *   variant inside the period. It counts once, on the day of the first such event; later
 *   conversion events of the same visitor add nothing. A conversion event of a visitor that was
 *   never exposed, or first exposed before the period, is not counted.
 * - A **day** is a UTC calendar day. See `sqliteAggregator` for why it is not the site's zone.
 *
 * So conversions never exceed visitors, the conversion rate is conversions over visitors, and
 * the per-day numbers of a period add up to its summary. That last property is what lets the
 * report add the days up into a running total (`cumulative` in ./results.ts).
 */

/** Which events are counted. The rule comes from the caller's read access, see ./results.ts. */
export interface EventFilter {
  /**
   * Count only events that carry the demo data marker (src/access/viewer.ts). The read-only
   * viewer gets this, so its numbers cannot reveal how many real visitors there were.
   */
  demoDataOnly: boolean
}

/** A period as stored timestamps (ISO 8601, UTC). A missing end means "no limit". */
export interface Period {
  /** First moment counted. */
  from?: string
  /** First moment no longer counted. */
  to?: string
}

export interface AggregateQuery {
  experiment: string
  period: Period
  filter: EventFilter
}

/** The totals of one variant over a period. */
export interface VariantCounts {
  variant: string
  exposures: number
  visitors: number
  conversions: number
}

/** The counts of one variant on one UTC day. Days and variants without events are left out. */
export interface DailyCounts {
  /** `YYYY-MM-DD`, UTC. */
  day: string
  variant: string
  exposures: number
  /** Visitors of the period whose first exposure to the variant was on this day. */
  visitors: number
  conversions: number
}

/** When an experiment had its first and its last event, whatever the period. */
export interface ExperimentSpan {
  /** Stored timestamp of the first exposure event. */
  firstExposureAt: string
  /** Stored timestamp of the last event of either type. */
  lastEventAt: string
}

/** Counts experiment events inside the database, without loading them. */
export interface ExperimentAggregator {
  /** Names of the experiments that have at least one event the filter lets through, sorted. */
  listExperiments: (filter: EventFilter) => Promise<string[]>
  /** One row per variant that has an exposure in the period, sorted by variant. */
  getExperimentSummary: (query: AggregateQuery) => Promise<VariantCounts[]>
  /** One row per day and variant with an exposure or a conversion, sorted by day, then variant. */
  getDailySeries: (query: AggregateQuery) => Promise<DailyCounts[]>
  /** The first exposure and the last event of an experiment, or null when it has no exposure. */
  getExperimentSpan: (experiment: string, filter: EventFilter) => Promise<ExperimentSpan | null>
}
