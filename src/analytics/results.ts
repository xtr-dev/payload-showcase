import type { Payload, PayloadRequest, Where } from 'payload'

import { DEMO_DATA_FIELD } from '@/access/viewer'
import { EVENTS_SLUG, FLAGS_SLUG } from '@/lib/experiments'

import { sqliteAggregator } from './sqlite'
import {
  checkSplit,
  compareVariants,
  relativeLift,
  wilsonInterval,
  type Comparison,
  type Interval,
  type SplitCheck,
} from './stats'
import type {
  DailyCounts,
  EventFilter,
  ExperimentAggregator,
  ExperimentSpan,
  Period,
  VariantCounts,
} from './types'

/**
 * Builds what the experiment results view and its endpoint show: the counts from the database
 * (./types.ts), the flag's configuration, and the statistics (./stats.ts) in one plain object
 * that can be rendered or sent as JSON.
 */

const DAY_MS = 86_400_000

/** The periods the view offers: the last 7 or 30 UTC days including today, or everything. */
export const RANGES = ['7', '30', 'all'] as const
export type Range = (typeof RANGES)[number]
/**
 * The whole experiment is the default, because that is what a verdict should rest on: a window
 * of 30 days silently drops the first visitors of an experiment that has run for longer, and the
 * verdict then changes from one day to the next without any new data.
 */
export const DEFAULT_RANGE: Range = 'all'

export const isRange = (value: unknown): value is Range =>
  typeof value === 'string' && (RANGES as readonly string[]).includes(value)

/** `YYYY-MM-DD` of a moment, in UTC. */
const utcDay = (date: Date): string => date.toISOString().slice(0, 10)

/** The first millisecond of a `YYYY-MM-DD` UTC day. */
const dayStart = (day: string): number => Date.parse(`${day}T00:00:00.000Z`)

/**
 * The period of a range that ends at `now`. A range of N days starts at midnight UTC N-1 days
 * before today, so it covers whole days and today so far.
 */
export const periodOf = (range: Range, now: Date): Period => {
  if (range === 'all') return {}
  return { from: new Date(dayStart(utcDay(now)) - (Number(range) - 1) * DAY_MS).toISOString() }
}

/**
 * Which events a request may count, taken from the read access of the events collection, so the
 * results follow the same rule as the collection's list: an admin counts every event, the
 * read-only viewer the seeded ones, and anyone the collection refuses gets null.
 *
 * A read rule this function does not recognise also gives null. Counting under an arbitrary
 * `Where` would need the database adapter's query builder; refusing is the safe answer until a
 * rule like that exists.
 */
export const eventFilterFor = async (req: PayloadRequest): Promise<EventFilter | null> => {
  if (!req.user) return null
  const read = req.payload.collections[EVENTS_SLUG].config.access.read
  const answer: boolean | Where = await read({ req })
  if (answer === true) return { demoDataOnly: false }
  if (answer === false) return null
  const keys = Object.keys(answer)
  const marker = answer[DEMO_DATA_FIELD]
  const onlyDemoData =
    keys.length === 1 &&
    typeof marker === 'object' &&
    marker !== null &&
    JSON.stringify(marker) === JSON.stringify({ equals: true })
  return onlyDemoData ? { demoDataOnly: true } : null
}

export interface VariantReport {
  variant: string
  /** The label from the flag's variant metadata, when it has one. */
  label: string | null
  /** Configured share of the traffic, 0..1; null for a variant the flag no longer lists. */
  configuredShare: number | null
  /** Share of the period's visitors that saw this variant, 0..1; null without visitors. */
  observedShare: number | null
  exposures: number
  visitors: number
  conversions: number
  /** Conversions per visitor, 0..1; null without visitors. */
  rate: number | null
  /** 95% Wilson interval on `rate`. */
  rateInterval: Interval | null
}

/**
 * What the view leads with for an experiment, in the order these are checked:
 *
 * - `empty`: no exposure in the period.
 * - `single`: fewer than two configured variants, so there is nothing to compare.
 * - `mismatch`: the split check failed. It comes before any comparison, because rates from
 *   broken tracking or assignment mean nothing.
 * - otherwise the kind of the comparison of the first treatment with the control
 *   (`Comparison` in ./stats.ts). An experiment with more than two variants has one comparison
 *   per treatment in `comparisons`; the headline is about the first.
 */
export type Verdict = 'empty' | 'single' | 'mismatch' | Comparison['kind']

/** An experiment's state, totals and statistics over a range, without its numbers per day. */
export interface ExperimentSummary {
  experiment: string
  description: string | null
  /** The flag's tags. The showcase marks an experiment no page shows with `demo-history`. */
  tags: string[]
  /** Whether a flag of this name exists and is switched on. */
  running: boolean
  range: Range
  /** UTC day of the first exposure the reader may count, in any period; null without one. */
  startedOn: string | null
  /** UTC day of the last event the reader may count, in any period; null without one. */
  lastEventOn: string | null
  /**
   * Days from `startedOn` up to today for a running experiment, or up to `lastEventOn` for a
   * stopped one, counting both ends. Null without events.
   */
  daysRunning: number | null
  /** Configured variants in the flag's order (the first is the control), then any others. */
  variants: VariantReport[]
  /**
   * Every other configured variant against the control. `lift` is the relative change in
   * conversion rate with its interval (`relativeLift` in ./stats.ts), and null unless the
   * comparison found a difference.
   */
  comparisons: Array<{
    control: string
    treatment: string
    comparison: Comparison
    lift: (Interval & { lift: number }) | null
  }>
  /** The observed split of visitors over the configured variants against their weights. */
  split: SplitCheck
  totals: { exposures: number; visitors: number; conversions: number }
  verdict: Verdict
}

/** A variant's running totals at the end of one day, and the rate they give. */
export interface CumulativePoint {
  /** Visitors of the period first exposed on or before this day. */
  visitors: number
  /** Of those, the ones who converted on or before this day. */
  conversions: number
  /** `conversions / visitors`, 0..1; null while there is no visitor. */
  rate: number | null
  /** 95% Wilson interval on `rate`. */
  interval: Interval | null
}

export interface ExperimentReport extends ExperimentSummary {
  /**
   * The UTC days the series cover, oldest first: from the start of the period, or from the
   * experiment's first exposure when that is later, up to today, or up to the last event of a
   * stopped experiment. Empty when the reader may count no event of the experiment.
   */
  days: string[]
  /** The UTC day the report was made on. When it is the last of `days`, that day is not over. */
  today: string
  /** Per variant, in the order of `variants`: the counts for each entry of `days`. */
  series: Array<{
    variant: string
    exposures: number[]
    /** Visitors first exposed on the day. */
    visitors: number[]
    conversions: number[]
  }>
  /**
   * Per variant, in the order of `variants`: the totals from the first of `days` up to each
   * day. The last point holds the numbers of `variants`.
   */
  cumulative: Array<{ variant: string; points: CumulativePoint[] }>
}

type StoredFlag = {
  name: string
  description?: string | null
  enabled?: boolean | null
  variants?: Array<{ name: string; weight: number; metadata?: unknown }> | null
  tags?: Array<{ tag?: string | null }> | null
}

const variantLabel = (metadata: unknown): string | null =>
  metadata && typeof metadata === 'object' && 'label' in metadata && metadata.label
    ? String(metadata.label)
    : null

const readFlags = async (payload: Payload): Promise<StoredFlag[]> => {
  const { docs } = await payload.find({ collection: FLAGS_SLUG, limit: 200, depth: 0 })
  return docs as StoredFlag[]
}

export interface ResultsOptions {
  filter: EventFilter
  range?: Range
  /** The moment the period ends; defaults to the current time. For tests. */
  now?: Date
  /** The database implementation; defaults to SQLite, the showcase's database. */
  aggregator?: ExperimentAggregator
}

/**
 * The experiments there is something to show for: every flag with variants, and every name that
 * has events (a flag can be deleted while its events stay). Sorted by name.
 */
export const listExperiments = async (
  payload: Payload,
  { filter, aggregator = sqliteAggregator(payload) }: ResultsOptions,
): Promise<string[]> => {
  const [flags, withEvents] = await Promise.all([
    readFlags(payload),
    aggregator.listExperiments(filter),
  ])
  return experimentNames(flags, withEvents)
}

const experimentNames = (flags: StoredFlag[], withEvents: string[]): string[] => {
  const configured = flags.filter((flag) => (flag.variants?.length ?? 0) > 0).map((f) => f.name)
  return [...new Set([...configured, ...withEvents])].sort()
}

/** The summary of one experiment from its flag, its totals per variant and its span. */
const summarise = (
  experiment: string,
  flag: StoredFlag | undefined,
  summary: VariantCounts[],
  span: ExperimentSpan | null,
  range: Range,
  now: Date,
): ExperimentSummary => {
  const configured = flag?.variants ?? []
  const weightSum = configured.reduce((sum, variant) => sum + variant.weight, 0)
  const names = [
    ...configured.map((variant) => variant.name),
    ...summary.map((row) => row.variant).filter((name) => !configured.some((v) => v.name === name)),
  ]
  const totals = summary.reduce(
    (sum, row) => ({
      exposures: sum.exposures + row.exposures,
      visitors: sum.visitors + row.visitors,
      conversions: sum.conversions + row.conversions,
    }),
    { exposures: 0, visitors: 0, conversions: 0 },
  )

  const variants = names.map((name): VariantReport => {
    const counts = summary.find((row) => row.variant === name)
    const config = configured.find((variant) => variant.name === name)
    const visitors = counts?.visitors ?? 0
    const conversions = counts?.conversions ?? 0
    return {
      variant: name,
      label: variantLabel(config?.metadata),
      configuredShare: config && weightSum > 0 ? config.weight / weightSum : null,
      observedShare: totals.visitors > 0 ? visitors / totals.visitors : null,
      exposures: counts?.exposures ?? 0,
      visitors,
      conversions,
      rate: visitors > 0 ? conversions / visitors : null,
      rateInterval: wilsonInterval(conversions, visitors),
    }
  })

  const inSplit = variants.filter((variant) => variant.configuredShare !== null)
  const [control, ...treatments] = inSplit
  const comparisons = control
    ? treatments.map((treatment) => {
        const comparison = compareVariants(control, treatment)
        const differs = comparison.kind === 'higher' || comparison.kind === 'lower'
        return {
          control: control.variant,
          treatment: treatment.variant,
          comparison,
          lift: differs ? relativeLift(control, treatment) : null,
        }
      })
    : []
  const split = checkSplit(
    inSplit.map((variant) => variant.visitors),
    inSplit.map((variant) => variant.configuredShare ?? 0),
  )
  const running = Boolean(flag?.enabled)
  const startedOn = span ? span.firstExposureAt.slice(0, 10) : null
  const lastEventOn = span ? span.lastEventAt.slice(0, 10) : null
  const lastDay = running ? utcDay(now) : lastEventOn
  const verdict: Verdict =
    totals.exposures === 0
      ? 'empty'
      : comparisons.length === 0
        ? 'single'
        : split.kind === 'mismatch'
          ? 'mismatch'
          : comparisons[0].comparison.kind

  return {
    experiment,
    description: flag?.description ?? null,
    tags: (flag?.tags ?? []).flatMap((entry) => (entry.tag ? [entry.tag] : [])),
    running,
    range,
    startedOn,
    lastEventOn,
    daysRunning:
      startedOn && lastDay
        ? Math.max(1, Math.round((dayStart(lastDay) - dayStart(startedOn)) / DAY_MS) + 1)
        : null,
    variants,
    comparisons,
    split,
    totals,
    verdict,
  }
}

/**
 * The days a report covers (`days` of `ExperimentReport`). The first is the start of the period
 * or the experiment's first exposure, whichever is later: a window that opens before the
 * experiment began would put empty days in front of the charts and make the same history start
 * on another date in every period.
 */
const reportDays = (summary: ExperimentSummary, period: Period, now: Date): string[] => {
  if (!summary.startedOn || !summary.lastEventOn) return []
  const today = utcDay(now)
  const periodStart = period.from ? utcDay(new Date(period.from)) : summary.startedOn
  const firstDay = periodStart > summary.startedOn ? periodStart : summary.startedOn
  // A stopped experiment ends at its last event, unless that lies before the period: then the
  // period is shown whole and empty.
  const lastDay = summary.running || summary.lastEventOn < firstDay ? today : summary.lastEventOn
  const days: string[] = []
  for (let at = dayStart(firstDay); at <= dayStart(lastDay); at += DAY_MS) {
    days.push(utcDay(new Date(at)))
  }
  return days
}

/**
 * Adds a variant's days up into running totals, with the rate and its interval at each day.
 * This is the one place where numbers are added outside the database: the counting rules
 * (./types.ts) make the days of a period sum to its totals, so the last point equals the
 * database's own summary.
 */
const cumulate = (visitors: number[], conversions: number[]): CumulativePoint[] => {
  let seen = 0
  let converted = 0
  return visitors.map((count, i) => {
    seen += count
    converted += conversions[i]
    return {
      visitors: seen,
      conversions: converted,
      rate: seen > 0 ? converted / seen : null,
      interval: wilsonInterval(converted, seen),
    }
  })
}

/** The report of one experiment over a range. Works for a name without flag or events too. */
export const getExperimentReport = async (
  payload: Payload,
  experiment: string,
  {
    filter,
    range = DEFAULT_RANGE,
    now = new Date(),
    aggregator = sqliteAggregator(payload),
  }: ResultsOptions,
): Promise<ExperimentReport> => {
  const period = periodOf(range, now)
  const query = { experiment, period, filter }
  const [flags, counts, daily, span] = await Promise.all([
    readFlags(payload),
    aggregator.getExperimentSummary(query),
    aggregator.getDailySeries(query),
    aggregator.getExperimentSpan(experiment, filter),
  ])
  const flag = flags.find((candidate) => candidate.name === experiment)
  const summary = summarise(experiment, flag, counts, span, range, now)
  const days = reportDays(summary, period, now)
  const dayIndex = new Map(days.map((day, i) => [day, i]))
  const series = summary.variants.map(({ variant }) => {
    const line = {
      variant,
      exposures: days.map(() => 0),
      visitors: days.map(() => 0),
      conversions: days.map(() => 0),
    }
    for (const row of daily as DailyCounts[]) {
      const i = dayIndex.get(row.day)
      if (row.variant !== variant || i === undefined) continue
      line.exposures[i] = row.exposures
      line.visitors[i] = row.visitors
      line.conversions[i] = row.conversions
    }
    return line
  })

  return {
    ...summary,
    days,
    today: utcDay(now),
    series,
    cumulative: series.map((line) => ({
      variant: line.variant,
      points: cumulate(line.visitors, line.conversions),
    })),
  }
}

/**
 * The summary of every experiment over a range, for the list at the top of the view. Running
 * experiments come first, then the one with the most visitors: the first entry is the one the
 * view opens with. It costs two grouped queries per experiment and reads the flags once.
 */
export const getExperimentOverview = async (
  payload: Payload,
  {
    filter,
    range = DEFAULT_RANGE,
    now = new Date(),
    aggregator = sqliteAggregator(payload),
  }: ResultsOptions,
): Promise<ExperimentSummary[]> => {
  const period = periodOf(range, now)
  const [flags, withEvents] = await Promise.all([
    readFlags(payload),
    aggregator.listExperiments(filter),
  ])
  const summaries = await Promise.all(
    experimentNames(flags, withEvents).map(async (experiment) => {
      const [counts, span] = await Promise.all([
        aggregator.getExperimentSummary({ experiment, period, filter }),
        aggregator.getExperimentSpan(experiment, filter),
      ])
      const flag = flags.find((candidate) => candidate.name === experiment)
      return summarise(experiment, flag, counts, span, range, now)
    }),
  )
  return summaries.sort(
    (a, b) =>
      Number(b.running) - Number(a.running) ||
      b.totals.visitors - a.totals.visitors ||
      a.experiment.localeCompare(b.experiment),
  )
}
