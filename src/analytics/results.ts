import type { Payload, PayloadRequest, Where } from 'payload'

import { DEMO_DATA_FIELD } from '@/access/viewer'
import { EVENTS_SLUG, FLAGS_SLUG } from '@/lib/experiments'

import { sqliteAggregator } from './sqlite'
import {
  checkSplit,
  compareVariants,
  wilsonInterval,
  type Comparison,
  type Interval,
  type SplitCheck,
} from './stats'
import type { EventFilter, ExperimentAggregator, Period } from './types'

/**
 * Builds what the experiment results view and its endpoint show: the counts from the database
 * (./types.ts), the flag's configuration, and the statistics (./stats.ts) in one plain object
 * that can be rendered or sent as JSON.
 */

const DAY_MS = 86_400_000

/** The periods the view offers: the last 7 or 30 UTC days including today, or everything. */
export const RANGES = ['7', '30', 'all'] as const
export type Range = (typeof RANGES)[number]
export const DEFAULT_RANGE: Range = '30'

export const isRange = (value: unknown): value is Range =>
  typeof value === 'string' && (RANGES as readonly string[]).includes(value)

/** `YYYY-MM-DD` of a moment, in UTC. */
const utcDay = (date: Date): string => date.toISOString().slice(0, 10)

/**
 * The period of a range that ends at `now`. A range of N days starts at midnight UTC N-1 days
 * before today, so it covers whole days and today so far.
 */
export const periodOf = (range: Range, now: Date): Period => {
  if (range === 'all') return {}
  const today = Date.parse(`${utcDay(now)}T00:00:00.000Z`)
  return { from: new Date(today - (Number(range) - 1) * DAY_MS).toISOString() }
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

export interface ExperimentReport {
  experiment: string
  description: string | null
  /** Whether a flag of this name exists and is switched on. */
  running: boolean
  range: Range
  /** The UTC days of the period, oldest first. Empty when there is no event to date it from. */
  days: string[]
  /** Configured variants in the flag's order (the first is the control), then any others. */
  variants: VariantReport[]
  /** Per variant, in the order of `variants`: the count for each entry of `days`. */
  series: Array<{ variant: string; exposures: number[]; conversions: number[] }>
  /** Every other configured variant against the control. */
  comparisons: Array<{ control: string; treatment: string; comparison: Comparison }>
  /** The observed split of visitors over the configured variants against their weights. */
  split: SplitCheck
  totals: { exposures: number; visitors: number; conversions: number }
}

type StoredFlag = {
  name: string
  description?: string | null
  enabled?: boolean | null
  variants?: Array<{ name: string; weight: number; metadata?: unknown }> | null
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
  const configured = flags.filter((flag) => (flag.variants?.length ?? 0) > 0).map((f) => f.name)
  return [...new Set([...configured, ...withEvents])].sort()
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
  const [flags, summary, daily] = await Promise.all([
    readFlags(payload),
    aggregator.getExperimentSummary(query),
    aggregator.getDailySeries(query),
  ])
  const flag = flags.find((candidate) => candidate.name === experiment)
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

  // The days run from the start of the period (or the first day with an event) up to today,
  // with the days nothing happened on included, so the chart's time axis has no holes.
  const firstDay = period.from ? utcDay(new Date(period.from)) : daily[0]?.day
  const days: string[] = []
  if (firstDay) {
    const last = Date.parse(`${utcDay(now)}T00:00:00.000Z`)
    for (let at = Date.parse(`${firstDay}T00:00:00.000Z`); at <= last; at += DAY_MS) {
      days.push(utcDay(new Date(at)))
    }
  }
  const dayIndex = new Map(days.map((day, i) => [day, i]))
  const series = names.map((variant) => {
    const exposures = days.map(() => 0)
    const conversions = days.map(() => 0)
    for (const row of daily) {
      const i = dayIndex.get(row.day)
      if (row.variant !== variant || i === undefined) continue
      exposures[i] = row.exposures
      conversions[i] = row.conversions
    }
    return { variant, exposures, conversions }
  })

  const inSplit = variants.filter((variant) => variant.configuredShare !== null)
  const [control, ...treatments] = inSplit
  return {
    experiment,
    description: flag?.description ?? null,
    running: Boolean(flag?.enabled),
    range,
    days,
    variants,
    series,
    comparisons: control
      ? treatments.map((treatment) => ({
          control: control.variant,
          treatment: treatment.variant,
          comparison: compareVariants(control, treatment),
        }))
      : [],
    split: checkSplit(
      inSplit.map((variant) => variant.visitors),
      inSplit.map((variant) => variant.configuredShare ?? 0),
    ),
    totals,
  }
}
