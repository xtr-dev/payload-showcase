import { sql } from '@payloadcms/db-sqlite'
import { handleEndpoints, type Payload, type PayloadRequest } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { DEMO_DATA_FIELD } from '@/access/viewer'
import {
  eventFilterFor,
  getExperimentOverview,
  getExperimentReport,
  listExperiments,
  periodOf,
  type ExperimentReport,
  type ExperimentSummary,
} from '@/analytics/results'
import { sqliteAggregator } from '@/analytics/sqlite'
import type { ExperimentAggregator } from '@/analytics/types'
import { DEMO_HISTORY_TAG, EVENTS_SLUG, FLAGS_SLUG, getExperimentResults } from '@/lib/experiments'
import { seed, type SeedContext } from '@/seed'
import { SEED_USERS } from '@/seed/data'
import {
  SEEDED_EXPERIMENT_DAYS,
  SEEDED_EXPERIMENTS,
  SEEDED_VISITOR_PREFIX,
  seededExperimentEvents,
  seedExperimentEvents,
} from '@/seed/experimentEvents'
import { FLAG_SEEDS } from '@/seed/featureFlags'

import { getTestPayload, type TestPayload } from '../helpers/payload'

/**
 * The experiment results: the counting in SQLite (src/analytics/sqlite.ts) with known events in
 * and known numbers out, the report and the overview built from it, who may see which events,
 * and the demo history of four experiments the seed generates.
 *
 * The counting tests use an experiment of their own, `glaze-test`, with events at fixed moments
 * around a fixed "now", so they do not depend on the day the tests run or on the seeded history.
 */

const NOW = new Date('2026-06-20T12:00:00.000Z')
const EXPERIMENT = 'glaze-test'
const ALL = { demoDataOnly: false }
const DEMO = { demoDataOnly: true }

/** The experiments the seed makes, by name: the four of src/seed/experimentEvents.ts. */
const SEEDED_NAMES = [
  'booking-button-label',
  'gift-card-amounts',
  'home-hero',
  'membership-price-table',
]
/** Events the seed generates over all four. */
const SEEDED_EVENTS = 3277

let t: TestPayload
let payload: Payload
let ctx: SeedContext
let aggregator: ExperimentAggregator
const jwt: Record<'admin' | 'viewer' | 'member', string> = { admin: '', viewer: '', member: '' }

type Event = [visitorId: string, variant: string, type: 'exposure' | 'conversion', at: string]

/** Stores events of the test experiment through the Local API, the way the site stores them. */
const store = async (events: Event[], experiment = EXPERIMENT) => {
  for (const [visitorId, variant, type, at] of events) {
    await payload.create({
      collection: EVENTS_SLUG,
      data: { experiment, variant, type, visitorId, createdAt: at },
    })
  }
}

const EVENTS: Event[] = [
  // v1: one exposure, one conversion, same day.
  ['v1', 'a', 'exposure', '2026-06-18T09:00:00.000Z'],
  ['v1', 'a', 'conversion', '2026-06-18T09:05:00.000Z'],
  // v2: exposed twice (two events, one visitor), never converts.
  ['v2', 'a', 'exposure', '2026-06-18T10:00:00.000Z'],
  ['v2', 'a', 'exposure', '2026-06-19T10:00:00.000Z'],
  // v3: converts twice; only the first counts, on its own day.
  ['v3', 'b', 'exposure', '2026-06-18T23:59:59.999Z'],
  ['v3', 'b', 'conversion', '2026-06-19T00:00:00.000Z'],
  ['v3', 'b', 'conversion', '2026-06-20T08:00:00.000Z'],
  // v4: exposed in the last millisecond of a UTC day and v5 in the first of the next.
  ['v4', 'b', 'exposure', '2026-06-19T23:59:59.999Z'],
  ['v5', 'b', 'exposure', '2026-06-20T00:00:00.000Z'],
  // v6: first exposed long ago, comes back and converts inside the last 7 days.
  ['v6', 'a', 'exposure', '2026-05-01T12:00:00.000Z'],
  ['v6', 'a', 'exposure', '2026-06-17T12:00:00.000Z'],
  ['v6', 'a', 'conversion', '2026-06-17T12:01:00.000Z'],
  // v7: a conversion without any exposure (a preview, or tracking that lost the exposure).
  ['v7', 'a', 'conversion', '2026-06-18T12:00:00.000Z'],
  // v8: exposed to a, then a conversion recorded for b. It is nobody's conversion.
  ['v8', 'a', 'exposure', '2026-06-16T12:00:00.000Z'],
  ['v8', 'b', 'conversion', '2026-06-16T12:01:00.000Z'],
  // v9: on the first day of the 7-day period, at midnight exactly.
  ['v9', 'b', 'exposure', '2026-06-14T00:00:00.000Z'],
  // v10: one millisecond before the 7-day period starts.
  ['v10', 'b', 'exposure', '2026-06-13T23:59:59.999Z'],
  ['v10', 'b', 'conversion', '2026-06-14T10:00:00.000Z'],
]

const login = async (user: { email: string; password: string }) =>
  (await payload.login({ collection: 'users', data: user })).token!

const rest = async (who: keyof typeof jwt | null, requestPath: string) => {
  const res = await handleEndpoints({
    config: payload.config,
    request: new Request(`http://localhost/api${requestPath}`, {
      headers: who ? { Authorization: `JWT ${jwt[who]}` } : {},
    }),
  })
  return { status: res.status, body: await res.text() }
}

const reqOf = (user: object | null) =>
  ({ user: user ? { ...user, collection: 'users' } : null, payload }) as unknown as PayloadRequest

beforeAll(async () => {
  t = await getTestPayload()
  payload = t.payload
  ctx = await seed(payload)
  aggregator = sqliteAggregator(payload)
  await payload.create({
    collection: FLAGS_SLUG,
    data: {
      name: EXPERIMENT,
      enabled: true,
      variants: [
        { name: 'a', weight: 50, metadata: { label: 'Matt' } },
        { name: 'b', weight: 50 },
      ],
    },
  })
  await store(EVENTS)
  jwt.admin = await login(SEED_USERS.admin)
  jwt.viewer = await login(SEED_USERS.viewer)
  jwt.member = await login(SEED_USERS.members[0])
})

afterAll(async () => {
  await t?.cleanup()
})

describe('counting in the database', () => {
  it('counts exposures as events, visitors once, and a conversion once per visitor', async () => {
    const summary = await aggregator.getExperimentSummary({
      experiment: EXPERIMENT,
      period: {},
      filter: ALL,
    })
    expect(summary).toEqual([
      // a: exposures v1, v2 twice, v6 twice, v8 = 6; visitors v1, v2, v6, v8; converted v1, v6.
      { variant: 'a', exposures: 6, visitors: 4, conversions: 2 },
      // b: exposures v3, v4, v5, v9, v10 = 5; converted v3 (once) and v10.
      { variant: 'b', exposures: 5, visitors: 5, conversions: 2 },
    ])
  })

  it('groups by UTC day, splitting at midnight UTC', async () => {
    const daily = await aggregator.getDailySeries({
      experiment: EXPERIMENT,
      period: { from: '2026-06-18T00:00:00.000Z' },
      filter: ALL,
    })
    expect(daily).toEqual([
      // v1 and v2 exposed; v1 converts. v6 and v8 were first exposed before this period.
      { day: '2026-06-18', variant: 'a', exposures: 2, visitors: 2, conversions: 1 },
      // v3 at 23:59:59.999 still belongs to the 18th.
      { day: '2026-06-18', variant: 'b', exposures: 1, visitors: 1, conversions: 0 },
      // v2 came back: an exposure, and no new visitor.
      { day: '2026-06-19', variant: 'a', exposures: 1, visitors: 0, conversions: 0 },
      // v4 at 23:59:59.999; v3's first conversion at 00:00:00.000.
      { day: '2026-06-19', variant: 'b', exposures: 1, visitors: 1, conversions: 1 },
      // v5 at 00:00:00.000. v3's second conversion on this day adds nothing.
      { day: '2026-06-20', variant: 'b', exposures: 1, visitors: 1, conversions: 0 },
    ])
  })

  it('keeps a period to visitors first exposed in it, and its days add up to its summary', async () => {
    const query = { experiment: EXPERIMENT, period: periodOf('7', NOW), filter: ALL }
    expect(query.period).toEqual({ from: '2026-06-14T00:00:00.000Z' })
    const summary = await aggregator.getExperimentSummary(query)
    expect(summary).toEqual([
      // v6 returned in the period (an exposure) but was first exposed in May: no visitor, and
      // its conversion is not counted. v7 and v8 convert nothing.
      { variant: 'a', exposures: 5, visitors: 3, conversions: 1 },
      // v9 at the first moment of the period is in; v10 a millisecond earlier is out, and so
      // is its conversion inside the period.
      { variant: 'b', exposures: 4, visitors: 4, conversions: 1 },
    ])
    const daily = await aggregator.getDailySeries(query)
    for (const row of summary) {
      const days = daily.filter((day) => day.variant === row.variant)
      expect(days.reduce((sum, day) => sum + day.exposures, 0)).toBe(row.exposures)
      expect(days.reduce((sum, day) => sum + day.visitors, 0)).toBe(row.visitors)
      expect(days.reduce((sum, day) => sum + day.conversions, 0)).toBe(row.conversions)
    }
  })

  it('honours the end of a period', async () => {
    const summary = await aggregator.getExperimentSummary({
      experiment: EXPERIMENT,
      period: { from: '2026-06-18T00:00:00.000Z', to: '2026-06-19T00:00:00.000Z' },
      filter: ALL,
    })
    expect(summary).toEqual([
      { variant: 'a', exposures: 2, visitors: 2, conversions: 1 },
      // v3's conversion is at the first moment after the period.
      { variant: 'b', exposures: 1, visitors: 1, conversions: 0 },
    ])
  })

  it('answers with nothing for an experiment without events', async () => {
    const query = { experiment: 'no-such-experiment', period: {}, filter: ALL }
    expect(await aggregator.getExperimentSummary(query)).toEqual([])
    expect(await aggregator.getDailySeries(query)).toEqual([])
    expect(await aggregator.getExperimentSpan('no-such-experiment', ALL)).toBeNull()
  })

  it('gives the first exposure and the last event of an experiment', async () => {
    expect(await aggregator.getExperimentSpan(EXPERIMENT, ALL)).toEqual({
      // v6's exposure in May, and v3's second conversion.
      firstExposureAt: '2026-05-01T12:00:00.000Z',
      lastEventAt: '2026-06-20T08:00:00.000Z',
    })
    // None of the test events is demo data, so under that filter the experiment never ran.
    expect(await aggregator.getExperimentSpan(EXPERIMENT, DEMO)).toBeNull()
  })

  it('binds the experiment name as a value', async () => {
    const hostile = "x' OR '1'='1"
    expect(
      await aggregator.getExperimentSummary({ experiment: hostile, period: {}, filter: ALL }),
    ).toEqual([])
  })

  it('lists the experiments that have events', async () => {
    expect(await aggregator.listExperiments(ALL)).toEqual([...SEEDED_NAMES, EXPERIMENT].sort())
    // The test events are not demo data.
    expect(await aggregator.listExperiments(DEMO)).toEqual(SEEDED_NAMES)
  })

  it('has the compound index its queries search by', async () => {
    const db = payload.db as unknown as {
      drizzle: { all: <Row>(query: ReturnType<typeof sql>) => Promise<Row[]> }
    }
    const plan = await db.drizzle.all<{ detail: string }>(
      sql`EXPLAIN QUERY PLAN SELECT variant, COUNT(*) FROM experiment_events WHERE experiment = 'x' AND type = 'exposure' AND created_at >= '2026-01-01' GROUP BY variant`,
    )
    expect(plan.map((step) => step.detail).join('\n')).toMatch(
      /USING INDEX \S+ \(experiment=\? AND type=\? AND created_at>\?\)/,
    )
  })
})

describe('the report', () => {
  let report: ExperimentReport

  beforeAll(async () => {
    report = await getExperimentReport(payload, EXPERIMENT, { filter: ALL, range: '7', now: NOW })
  })

  it('has every day of the period, with zeros where nothing happened', () => {
    expect(report.days).toEqual([
      '2026-06-14',
      '2026-06-15',
      '2026-06-16',
      '2026-06-17',
      '2026-06-18',
      '2026-06-19',
      '2026-06-20',
    ])
    expect(report.today).toBe('2026-06-20')
    expect(report.series).toEqual([
      {
        variant: 'a',
        exposures: [0, 0, 1, 1, 2, 1, 0],
        // v8 on the 16th, v1 and v2 on the 18th. v6 on the 17th was first exposed in May.
        visitors: [0, 0, 1, 0, 2, 0, 0],
        conversions: [0, 0, 0, 0, 1, 0, 0],
      },
      {
        variant: 'b',
        exposures: [1, 0, 0, 0, 1, 1, 1],
        visitors: [1, 0, 0, 0, 1, 1, 1],
        conversions: [0, 0, 0, 0, 0, 1, 0],
      },
    ])
  })

  it('adds the days up into the rate so far, ending at the totals', () => {
    const [a, b] = report.cumulative
    expect(a.points.map((point) => point.visitors)).toEqual([0, 0, 1, 1, 3, 3, 3])
    expect(a.points.map((point) => point.conversions)).toEqual([0, 0, 0, 0, 1, 1, 1])
    // No rate and no interval before the first visitor.
    expect(a.points[1]).toEqual({ visitors: 0, conversions: 0, rate: null, interval: null })
    // 0 of 1: the Wilson interval runs from 0 to z² / (1 + z²) = 0.7935.
    expect(a.points[2].rate).toBe(0)
    expect(a.points[2].interval!.low).toBe(0)
    expect(a.points[2].interval!.high).toBeCloseTo(0.7935, 4)
    expect(b.points.map((point) => point.visitors)).toEqual([1, 1, 1, 1, 2, 3, 4])
    expect(b.points.map((point) => point.rate)).toEqual([0, 0, 0, 0, 0, 1 / 3, 0.25])
    // The last point is the summary the database counted.
    for (const [i, line] of report.cumulative.entries()) {
      const end = line.points.at(-1)!
      expect(end.visitors).toBe(report.variants[i].visitors)
      expect(end.conversions).toBe(report.variants[i].conversions)
      expect(end.rate).toBe(report.variants[i].rate)
      expect(end.interval).toEqual(report.variants[i].rateInterval)
    }
  })

  it('knows when the experiment started, whatever the period', () => {
    expect(report).toMatchObject({
      startedOn: '2026-05-01',
      lastEventOn: '2026-06-20',
      // 1 May up to 20 June, both counted.
      daysRunning: 51,
      tags: [],
      verdict: 'insufficient',
    })
  })

  it('starts the days at the first exposure when the period opens before it', async () => {
    const name = 'young-test'
    await store(
      [
        ['young-1', 'a', 'exposure', '2026-06-17T09:00:00.000Z'],
        ['young-2', 'b', 'exposure', '2026-06-18T09:00:00.000Z'],
      ],
      name,
    )
    // Without a flag the experiment is not running: its days end at its last event.
    const stopped = await getExperimentReport(payload, name, { filter: ALL, range: '30', now: NOW })
    expect(stopped.days).toEqual(['2026-06-17', '2026-06-18'])
    expect(stopped).toMatchObject({ running: false, daysRunning: 2 })
    const flag = await payload.create({
      collection: FLAGS_SLUG,
      data: {
        name,
        enabled: true,
        variants: [
          { name: 'a', weight: 50 },
          { name: 'b', weight: 50 },
        ],
      },
    })
    // Running, it goes on to today; the 30-day window still does not reach back before the 17th.
    for (const range of ['30', 'all'] as const) {
      const running = await getExperimentReport(payload, name, { filter: ALL, range, now: NOW })
      expect(running.days, range).toEqual(['2026-06-17', '2026-06-18', '2026-06-19', '2026-06-20'])
      expect(running.daysRunning).toBe(4)
    }
    // A period that opens after the start begins where the period does.
    const week = await getExperimentReport(payload, name, {
      filter: ALL,
      range: '7',
      now: new Date('2026-06-25T12:00:00.000Z'),
    })
    expect(week.days[0]).toBe('2026-06-19')
    expect(week.days).toHaveLength(7)
    expect(week.verdict).toBe('empty')
    await payload.delete({ collection: FLAGS_SLUG, id: flag.id })
    await payload.delete({ collection: EVENTS_SLUG, where: { experiment: { equals: name } } })
  })

  it('joins the counts with the flag and the statistics', () => {
    expect(report).toMatchObject({
      experiment: EXPERIMENT,
      running: true,
      range: '7',
      totals: { exposures: 9, visitors: 7, conversions: 2 },
      // Seven visitors: the comparison and the split check both wait.
      comparisons: [
        { control: 'a', treatment: 'b', comparison: { kind: 'insufficient', visitorsNeeded: 97 } },
      ],
      split: { kind: 'unchecked' },
    })
    expect(report.variants[0]).toMatchObject({
      variant: 'a',
      label: 'Matt',
      configuredShare: 0.5,
      observedShare: 3 / 7,
      visitors: 3,
      conversions: 1,
      rate: 1 / 3,
    })
    expect(report.variants[0].rateInterval!.low).toBeCloseTo(0.0615, 4)
    expect(report.variants[0].rateInterval!.high).toBeCloseTo(0.7923, 4)
    expect(report.variants[1]).toMatchObject({ variant: 'b', label: null, rate: 0.25 })
  })

  it('starts "all time" at the first day with an event', async () => {
    const all = await getExperimentReport(payload, EXPERIMENT, {
      filter: ALL,
      range: 'all',
      now: NOW,
    })
    expect(all.days[0]).toBe('2026-05-01')
    expect(all.days.at(-1)).toBe('2026-06-20')
    expect(all.days).toHaveLength(51)
    expect(all.totals).toEqual({ exposures: 11, visitors: 9, conversions: 4 })
  })

  it('reports an experiment without flag or events as empty, not as an error', async () => {
    const none = await getExperimentReport(payload, 'gone', { filter: ALL, now: NOW })
    expect(none).toMatchObject({
      running: false,
      variants: [],
      comparisons: [],
      split: { kind: 'unchecked' },
      totals: { exposures: 0, visitors: 0, conversions: 0 },
      verdict: 'empty',
      startedOn: null,
      daysRunning: null,
      days: [],
      series: [],
      cumulative: [],
    })
  })

  it('shows a variant the flag no longer lists, outside the comparison and the split', async () => {
    await store([['old-1', 'c', 'exposure', '2026-06-19T12:00:00.000Z']])
    const withOld = await getExperimentReport(payload, EXPERIMENT, {
      filter: ALL,
      range: '7',
      now: NOW,
    })
    expect(withOld.variants.map((variant) => variant.variant)).toEqual(['a', 'b', 'c'])
    expect(withOld.variants[2]).toMatchObject({ configuredShare: null, visitors: 1 })
    expect(withOld.comparisons).toHaveLength(1)
    await payload.delete({ collection: EVENTS_SLUG, where: { visitorId: { equals: 'old-1' } } })
  })

  it('lists flags with variants and names that only have events', async () => {
    await store([['orphan-1', 'a', 'exposure', '2026-06-19T12:00:00.000Z']], 'deleted-flag')
    expect(await listExperiments(payload, { filter: ALL })).toEqual(
      [...SEEDED_NAMES, 'deleted-flag', EXPERIMENT].sort(),
    )
    // The viewer still sees the configured experiment, with nothing counted in it.
    expect(await listExperiments(payload, { filter: DEMO })).toEqual(
      [...SEEDED_NAMES, EXPERIMENT].sort(),
    )
    await payload.delete({ collection: EVENTS_SLUG, where: { visitorId: { equals: 'orphan-1' } } })
  })
})

describe('the overview', () => {
  it('summarises every experiment, running ones first and the one with most visitors on top', async () => {
    const overview = await getExperimentOverview(payload, { filter: ALL, range: 'all', now: NOW })
    expect(
      overview.map((summary) => [summary.experiment, summary.running, summary.verdict]),
    ).toEqual([
      ['home-hero', true, 'higher'],
      ['booking-button-label', true, 'inconclusive'],
      ['gift-card-amounts', true, 'insufficient'],
      [EXPERIMENT, true, 'insufficient'],
      ['membership-price-table', false, 'mismatch'],
    ])
    // An entry is the report of that experiment without its numbers per day.
    const report = await getExperimentReport(payload, EXPERIMENT, {
      filter: ALL,
      range: 'all',
      now: NOW,
    })
    const { days, today, series, cumulative, ...summary } = report
    expect(overview[3]).toEqual(summary)
    expect(days.length + series.length + cumulative.length).toBeGreaterThan(0)
    expect(today).toBe('2026-06-20')
    for (const entry of overview) {
      expect(entry).not.toHaveProperty('series')
      expect(entry).not.toHaveProperty('cumulative')
    }
  })

  it('counts under the same filter and period as a report', async () => {
    const overview = await getExperimentOverview(payload, { filter: DEMO, range: '7' })
    // The test experiment has no demo event: listed because its flag exists, and empty.
    expect(overview.find((summary) => summary.experiment === EXPERIMENT)).toMatchObject({
      verdict: 'empty',
      startedOn: null,
      totals: { exposures: 0, visitors: 0, conversions: 0 },
    })
    const hero = await getExperimentReport(payload, 'home-hero', { filter: DEMO, range: '7' })
    expect(overview.find((summary) => summary.experiment === 'home-hero')!.totals).toEqual(
      hero.totals,
    )
  })
})

describe('the seeded history', () => {
  it('is generated the same way every time, dated from the seed day', () => {
    const at = new Date('2026-03-10T15:30:00.000Z')
    const events = seededExperimentEvents(at)
    expect(seededExperimentEvents(at)).toEqual(events)
    expect(events).toHaveLength(SEEDED_EVENTS)
    // A day later every event is the same one, a day later.
    const next = seededExperimentEvents(new Date('2026-03-11T02:00:00.000Z'))
    expect(next.map((event) => ({ ...event, createdAt: '' }))).toEqual(
      events.map((event) => ({ ...event, createdAt: '' })),
    )
    expect(Date.parse(next[0].createdAt) - Date.parse(events[0].createdAt)).toBe(86_400_000)

    const daysOf = (experiment: string) =>
      [
        ...new Set(
          events
            .filter((event) => event.experiment === experiment)
            .map((event) => event.createdAt.slice(0, 10)),
        ),
      ].sort()
    // The longest history, the homepage experiment's, is four weeks that end yesterday.
    expect(SEEDED_EXPERIMENT_DAYS).toBe(28)
    expect(daysOf('home-hero')).toHaveLength(28)
    expect(daysOf('home-hero')[0]).toBe('2026-02-10')
    expect(daysOf('home-hero').at(-1)).toBe('2026-03-09')
    expect(daysOf('booking-button-label')).toHaveLength(21)
    expect(daysOf('gift-card-amounts')).toEqual([
      '2026-03-06',
      '2026-03-07',
      '2026-03-08',
      '2026-03-09',
    ])
    // The stopped experiment ran for two weeks and ended three days before the seed day.
    expect(daysOf('membership-price-table')).toHaveLength(14)
    expect(daysOf('membership-price-table').at(-1)).toBe('2026-03-07')
    // Nothing on the seed day itself, so nothing is in the future whenever the seed runs.
    expect(events.every((event) => event.createdAt < '2026-03-10T00:00:00.000Z')).toBe(true)
    // One exposure per visitor, and a conversion only after it, on the same UTC day and in the
    // same experiment.
    const exposures = new Map(
      events.filter((event) => event.type === 'exposure').map((event) => [event.visitorId, event]),
    )
    expect(exposures.size).toBe(events.filter((event) => event.type === 'exposure').length)
    for (const conversion of events.filter((event) => event.type === 'conversion')) {
      const exposure = exposures.get(conversion.visitorId)!
      expect(conversion.experiment).toBe(exposure.experiment)
      expect(conversion.variant).toBe(exposure.variant)
      expect(conversion.createdAt > exposure.createdAt).toBe(true)
      expect(conversion.createdAt.slice(0, 10)).toBe(exposure.createdAt.slice(0, 10))
    }
  })

  it('has a flag with the same variants and weights for every experiment', () => {
    for (const experiment of SEEDED_EXPERIMENTS) {
      const flag = FLAG_SEEDS.find((candidate) => candidate.name === experiment.name)!
      expect(flag, experiment.name).toBeDefined()
      expect(flag.variants!.map((variant) => [variant.name, variant.weight / 100])).toEqual(
        experiment.variants.map((variant) => [variant.name, variant.share]),
      )
      // Only the homepage experiment runs on a page; the others say that they do not.
      const demoOnly = (flag.tags ?? []).some((entry) => entry.tag === DEMO_HISTORY_TAG)
      expect(demoOnly, experiment.name).toBe(experiment.name !== 'home-hero')
      expect(flag.description!.startsWith('Demo history only'), experiment.name).toBe(demoOnly)
    }
  })

  it('is stored and marked as demo data', async () => {
    const { docs, totalDocs } = await payload.find({
      collection: EVENTS_SLUG,
      where: { visitorId: { like: SEEDED_VISITOR_PREFIX } },
      limit: 5000,
      pagination: false,
    })
    expect(totalDocs).toBe(SEEDED_EVENTS)
    expect(docs.every((doc) => doc[DEMO_DATA_FIELD] === true)).toBe(true)
    expect([...new Set(docs.map((doc) => doc.experiment))].sort()).toEqual(SEEDED_NAMES)
  })

  const counts = (summary: ExperimentSummary) =>
    summary.variants.map(({ variant, exposures, visitors, conversions }) => ({
      variant,
      exposures,
      visitors,
      conversions,
    }))

  it('shows a clear difference for the homepage experiment', async () => {
    const report = await getExperimentReport(payload, 'home-hero', { filter: DEMO })
    expect(report.range).toBe('all')
    expect(counts(report)).toEqual([
      { variant: 'a', exposures: 1062, visitors: 1062, conversions: 91 },
      { variant: 'b', exposures: 701, visitors: 701, conversions: 97 },
    ])
    expect(report.variants[0].configuredShare).toBe(0.6)
    expect(report.variants[1].rate).toBeCloseTo(0.1384, 4)
    expect(report.verdict).toBe('higher')
    expect(report.comparisons[0].comparison).toMatchObject({
      kind: 'higher',
      difference: expect.closeTo(0.0527, 4),
      low: expect.closeTo(0.0228, 4),
      high: expect.closeTo(0.0842, 4),
    })
    // 13.84% over 8.57%: 61% more conversions per visitor.
    expect(report.comparisons[0].lift).toMatchObject({
      lift: expect.closeTo(0.6149, 4),
      low: expect.closeTo(0.2332, 4),
      high: expect.closeTo(1.1147, 4),
    })
    expect(report.split.kind).toBe('ok')
    expect(report).toMatchObject({
      running: true,
      daysRunning: 29,
      tags: ['experiment', 'homepage'],
    })
    // 28 days of history and today, which has no seeded event.
    expect(report.days).toHaveLength(29)
    expect(report.days[0]).toBe(report.startedOn)
    expect(report.days.at(-1)).toBe(report.today)
    expect(report.series[0].visitors.at(-1)).toBe(0)
    expect(report.series[0].visitors.reduce((sum, value) => sum + value, 0)).toBe(1062)
    expect(report.cumulative[1].points.at(-1)).toMatchObject({ visitors: 701, conversions: 97 })
    // The bands narrow: the last interval is under a third as wide as the first day's.
    const width = (i: number) => {
      const interval = report.cumulative[0].points.at(i)!.interval!
      return interval.high - interval.low
    }
    expect(width(-1)).toBeLessThan(width(0) / 3)
  })

  it('starts the homepage history on the same day in every period that holds it', async () => {
    const all = await getExperimentReport(payload, 'home-hero', { filter: DEMO, range: 'all' })
    const thirty = await getExperimentReport(payload, 'home-hero', { filter: DEMO, range: '30' })
    // The 30-day window opens a day before the first seeded event. It used to show that empty
    // day, so the same history began a day earlier there than under "All time".
    expect(thirty.days).toEqual(all.days)
    expect(thirty.totals).toEqual(all.totals)
    // The last 7 days hold less, and still enough to compare.
    const week = await getExperimentReport(payload, 'home-hero', { filter: DEMO, range: '7' })
    expect(week.days).toHaveLength(7)
    expect(week.totals.visitors).toBeLessThan(600)
    expect(week.totals.visitors).toBeGreaterThan(300)
  })

  it('shows no difference for the booking button', async () => {
    const report = await getExperimentReport(payload, 'booking-button-label', { filter: DEMO })
    expect(counts(report)).toEqual([
      { variant: 'a', exposures: 357, visitors: 357, conversions: 62 },
      { variant: 'b', exposures: 318, visitors: 318, conversions: 57 },
    ])
    expect(report.verdict).toBe('inconclusive')
    expect(report.comparisons[0].comparison).toMatchObject({
      difference: expect.closeTo(0.0056, 4),
      low: expect.closeTo(-0.0518, 4),
      high: expect.closeTo(0.0638, 4),
    })
    expect(report.comparisons[0].lift).toBeNull()
    expect(report.split.kind).toBe('ok')
    expect(report).toMatchObject({ running: true, daysRunning: 22 })
    expect(report.tags).toContain(DEMO_HISTORY_TAG)
  })

  it('compares nothing for the gift card amounts, which are four days old', async () => {
    const report = await getExperimentReport(payload, 'gift-card-amounts', { filter: DEMO })
    expect(counts(report)).toEqual([
      { variant: 'a', exposures: 39, visitors: 39, conversions: 2 },
      { variant: 'b', exposures: 36, visitors: 36, conversions: 7 },
    ])
    expect(report.verdict).toBe('insufficient')
    // The smaller variant has 36 of the 100 visitors.
    expect(report.comparisons[0]).toMatchObject({
      comparison: { kind: 'insufficient', visitorsNeeded: 64 },
      lift: null,
    })
    expect(report).toMatchObject({ running: true, daysRunning: 5 })
    expect(report.days).toHaveLength(5)
  })

  it('leads with the split mismatch for the membership price table', async () => {
    const report = await getExperimentReport(payload, 'membership-price-table', { filter: DEMO })
    expect(counts(report)).toEqual([
      { variant: 'a', exposures: 235, visitors: 235, conversions: 28 },
      { variant: 'b', exposures: 150, visitors: 150, conversions: 35 },
    ])
    // Configured 50/50, recorded 61/39: chi-square (235 - 192.5)² / 192.5 * 2 = 18.77.
    expect(report.split).toMatchObject({
      kind: 'mismatch',
      chiSquare: expect.closeTo(18.77, 2),
      degreesOfFreedom: 1,
    })
    expect(report.split.kind === 'mismatch' && report.split.pValue).toBeLessThan(0.0001)
    // Taken at face value the recorded rates show a gain of 11 points. The verdict is the
    // mismatch all the same: the lost exposures are what make variant b look good.
    expect(report.comparisons[0].comparison.kind).toBe('higher')
    expect(report.verdict).toBe('mismatch')
    // Stopped: its days end at its last event, three days before the seed day.
    expect(report).toMatchObject({ running: false, daysRunning: 14 })
    expect(report.days).toHaveLength(14)
    expect(report.days.at(-1)).toBe(report.lastEventOn)
    expect(Date.parse(report.today) - Date.parse(report.lastEventOn!)).toBe(3 * 86_400_000)
    // Variant b gets about half of the new visitors in its first five days, and far fewer after.
    const share = (from: number, to: number) => {
      const sum = (values: number[]) => values.slice(from, to).reduce((a, b) => a + b, 0)
      const [a, b] = report.series.map((line) => sum(line.visitors))
      return b / (a + b)
    }
    expect(share(0, 5)).toBeGreaterThan(0.45)
    expect(share(5, 14)).toBeLessThan(0.35)
  })

  it('is left out of the public "real visits" table on /showcase', async () => {
    const results = await getExperimentResults(payload, 'home-hero')
    expect(results.map((row) => [row.variant, row.exposures, row.conversions])).toEqual([
      ['a', 0, 0],
      ['b', 0, 0],
    ])
  })

  it('is stored marked as demo data, so the seed does not have to mark 3,000 rows one by one', async () => {
    const where = { visitorId: { like: SEEDED_VISITOR_PREFIX } }
    // Removed in SQL: through Payload, deleting 3,000 rows one by one takes half a minute.
    const db = payload.db as unknown as {
      drizzle: { run: (query: ReturnType<typeof sql>) => Promise<unknown> }
    }
    await db.drizzle.run(
      sql`DELETE FROM experiment_events WHERE visitor_id LIKE ${`${SEEDED_VISITOR_PREFIX}%`}`,
    )
    // The regenerated events are the seed's again, apart from their ids, which no test reads.
    expect(await seedExperimentEvents(payload)).toBe(SEEDED_EVENTS)
    // Straight after the insert, without the seed's `markDemoData`.
    const marked = await payload.count({
      collection: EVENTS_SLUG,
      where: { ...where, [DEMO_DATA_FIELD]: { equals: true } },
    })
    expect(marked.totalDocs).toBe(SEEDED_EVENTS)
  })

  it('is not generated twice by a seed without reset', async () => {
    expect(await seedExperimentEvents(payload)).toBe(0)
    expect((await payload.count({ collection: EVENTS_SLUG })).totalDocs).toBe(
      SEEDED_EVENTS + EVENTS.length,
    )
  })
})

describe('who sees which events', () => {
  const realVisitor: Event[] = [
    ['real-visitor-1', 'a', 'exposure', new Date(Date.now() - 3_600_000).toISOString()],
    ['real-visitor-1', 'a', 'conversion', new Date(Date.now() - 3_500_000).toISOString()],
  ]

  beforeAll(async () => {
    // A visit to the site after the seed: not demo data.
    await store(realVisitor, 'home-hero')
  })

  it('takes the rule from the read access of the events collection', async () => {
    expect(await eventFilterFor(reqOf(ctx.admin))).toEqual({ demoDataOnly: false })
    expect(await eventFilterFor(reqOf(ctx.viewer))).toEqual({ demoDataOnly: true })
    expect(await eventFilterFor(reqOf(ctx.members[0]))).toBeNull()
    expect(await eventFilterFor(reqOf(null))).toBeNull()
  })

  it('refuses a read rule it does not know how to count under', async () => {
    const access = payload.collections[EVENTS_SLUG].config.access
    const original = access.read
    try {
      access.read = () => ({ experiment: { equals: 'home-hero' } })
      expect(await eventFilterFor(reqOf(ctx.admin))).toBeNull()
      access.read = () => ({ [DEMO_DATA_FIELD]: { equals: true }, variant: { equals: 'a' } })
      expect(await eventFilterFor(reqOf(ctx.admin))).toBeNull()
      access.read = () => ({ [DEMO_DATA_FIELD]: { not_equals: true } })
      expect(await eventFilterFor(reqOf(ctx.admin))).toBeNull()
    } finally {
      access.read = original
    }
  })

  it('counts the visitor’s events for the admin and not for the viewer', async () => {
    const admin = await getExperimentReport(payload, 'home-hero', { filter: ALL })
    const viewer = await getExperimentReport(payload, 'home-hero', { filter: DEMO })
    expect(admin.variants[0]).toMatchObject({ exposures: 1063, visitors: 1063, conversions: 92 })
    expect(viewer.variants[0]).toMatchObject({ exposures: 1062, visitors: 1062, conversions: 91 })
    // Today holds the visitor's events for the admin only.
    expect(admin.series[0].exposures.at(-1)! + admin.series[0].exposures.at(-2)!).toBe(
      viewer.series[0].exposures.at(-1)! + viewer.series[0].exposures.at(-2)! + 1,
    )
    // The same holds for the rate so far and for the list of experiments.
    expect(admin.cumulative[0].points.at(-1)).toMatchObject({ visitors: 1063, conversions: 92 })
    expect(viewer.cumulative[0].points.at(-1)).toMatchObject({ visitors: 1062, conversions: 91 })
    const totalsOf = async (filter: typeof ALL) =>
      (await getExperimentOverview(payload, { filter })).find(
        (summary) => summary.experiment === 'home-hero',
      )!.totals
    expect(await totalsOf(ALL)).toEqual({ exposures: 1764, visitors: 1764, conversions: 189 })
    expect(await totalsOf(DEMO)).toEqual({ exposures: 1763, visitors: 1763, conversions: 188 })
  })

  it('answers the endpoint for the admin with every event', async () => {
    const res = await rest('admin', '/experiment-events/results?experiment=home-hero&range=30')
    expect(res.status).toBe(200)
    const report = JSON.parse(res.body) as ExperimentReport
    expect(report.variants[0]).toMatchObject({ variant: 'a', visitors: 1063, conversions: 92 })
    expect(report.totals).toEqual({ exposures: 1764, visitors: 1764, conversions: 189 })
    const list = JSON.parse((await rest('admin', '/experiment-events/results')).body) as {
      experiments: string[]
      overview: ExperimentSummary[]
    }
    expect(list.experiments).toEqual([...SEEDED_NAMES, EXPERIMENT].sort())
    // The overview is in the order of the view, and counts the visitor for the admin.
    expect(list.overview.map((summary) => summary.experiment)).toEqual([
      'home-hero',
      'booking-button-label',
      'gift-card-amounts',
      EXPERIMENT,
      'membership-price-table',
    ])
    expect(list.overview[0].totals).toEqual({ exposures: 1764, visitors: 1764, conversions: 189 })
    expect(list.overview[3].totals.visitors).toBe(9)
  })

  it('answers the endpoint for the viewer with the seeded events only, in every range', async () => {
    for (const range of ['7', '30', 'all']) {
      const asViewer = await rest(
        'viewer',
        `/experiment-events/results?experiment=home-hero&range=${range}`,
      )
      expect(asViewer.status).toBe(200)
      const seen = JSON.parse(asViewer.body) as ExperimentReport
      const expected = await getExperimentReport(payload, 'home-hero', {
        filter: DEMO,
        range: range as '7',
      })
      expect(seen.totals, range).toEqual(expected.totals)
      expect(seen.series, range).toEqual(expected.series)
      expect(seen.cumulative, range).toEqual(expected.cumulative)
      expect(seen.comparisons, range).toEqual(expected.comparisons)
      // Today has no seeded event, so the visitor's would show there.
      expect(seen.series.map((line) => line.exposures.at(-1))).toEqual([0, 0])
      expect(seen.series.map((line) => line.conversions.at(-1))).toEqual([0, 0])
    }
    // Without a range the whole experiment is counted.
    const whole = JSON.parse(
      (await rest('viewer', '/experiment-events/results?experiment=home-hero')).body,
    ) as ExperimentReport
    expect(whole.range).toBe('all')
    expect(whole.totals).toEqual({ exposures: 1763, visitors: 1763, conversions: 188 })
    // The test experiment has only events that are not demo data: the viewer learns nothing
    // about them, not even that they exist.
    const other = JSON.parse(
      (await rest('viewer', `/experiment-events/results?experiment=${EXPERIMENT}&range=all`)).body,
    ) as ExperimentReport
    expect(other.totals).toEqual({ exposures: 0, visitors: 0, conversions: 0 })
    expect(other.days).toEqual([])
    expect(other.series.flatMap((line) => line.exposures)).toEqual([])
    expect(other.cumulative.flatMap((line) => line.points)).toEqual([])
    // When it started and how long it has run would also tell that it has visitors.
    expect(other).toMatchObject({ startedOn: null, lastEventOn: null, daysRunning: null })
    expect(other.verdict).toBe('empty')
  })

  it('answers the list of experiments for the viewer from the seeded events only', async () => {
    for (const range of ['7', '30', 'all']) {
      const res = await rest('viewer', `/experiment-events/results?range=${range}`)
      expect(res.status).toBe(200)
      const { experiments, overview } = JSON.parse(res.body) as {
        experiments: string[]
        overview: ExperimentSummary[]
      }
      expect(experiments).toEqual([...SEEDED_NAMES, EXPERIMENT].sort())
      expect(overview, range).toEqual(
        // Through JSON, as the endpoint sends it.
        JSON.parse(
          JSON.stringify(
            await getExperimentOverview(payload, { filter: DEMO, range: range as '7' }),
          ),
        ),
      )
      const test = overview.find((summary) => summary.experiment === EXPERIMENT)!
      expect(test).toMatchObject({
        totals: { exposures: 0, visitors: 0, conversions: 0 },
        startedOn: null,
        lastEventOn: null,
        daysRunning: null,
        verdict: 'empty',
      })
    }
    const all = JSON.parse((await rest('viewer', '/experiment-events/results')).body) as {
      overview: ExperimentSummary[]
    }
    expect(all.overview[0]).toMatchObject({
      experiment: 'home-hero',
      totals: { exposures: 1763, visitors: 1763, conversions: 188 },
    })
  })

  it('never puts a visitor id or a single event in an answer', async () => {
    for (const who of ['admin', 'viewer'] as const) {
      for (const query of [
        '',
        '?range=7',
        '?experiment=home-hero&range=all',
        '?experiment=membership-price-table',
        `?experiment=${EXPERIMENT}`,
      ]) {
        const { body } = await rest(who, `/experiment-events/results${query}`)
        expect(body).not.toContain('real-visitor-1')
        expect(body).not.toContain(SEEDED_VISITOR_PREFIX)
        expect(body).not.toContain('visitorId')
      }
    }
  })

  it('refuses members and anonymous visitors', async () => {
    for (const who of ['member', null] as const) {
      for (const query of [
        '',
        '?range=all',
        '?experiment=home-hero',
        '?experiment=home-hero&range=all',
      ]) {
        const res = await rest(who, `/experiment-events/results${query}`)
        expect(res.status, `${who} ${query}`).toBe(403)
        expect(res.body).not.toMatch(/visitors|exposures|home-hero|overview|verdict|booking-button/)
      }
    }
  })

  it('rejects a range it does not know', async () => {
    const res = await rest('admin', '/experiment-events/results?experiment=home-hero&range=90')
    expect(res.status).toBe(400)
    expect((await rest('admin', '/experiment-events/results?range=90')).status).toBe(400)
  })
})
