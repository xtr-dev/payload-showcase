import { sql } from '@payloadcms/db-sqlite'
import { handleEndpoints, type Payload, type PayloadRequest } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { DEMO_DATA_FIELD } from '@/access/viewer'
import {
  eventFilterFor,
  getExperimentReport,
  listExperiments,
  periodOf,
  type ExperimentReport,
} from '@/analytics/results'
import { sqliteAggregator } from '@/analytics/sqlite'
import type { ExperimentAggregator } from '@/analytics/types'
import { EVENTS_SLUG, FLAGS_SLUG, getExperimentResults } from '@/lib/experiments'
import { seed, type SeedContext } from '@/seed'
import { SEED_USERS } from '@/seed/data'
import {
  SEEDED_EXPERIMENT_DAYS,
  SEEDED_VISITOR_PREFIX,
  seededExperimentEvents,
  seedExperimentEvents,
} from '@/seed/experimentEvents'

import { getTestPayload, type TestPayload } from '../helpers/payload'

/**
 * The experiment results: the counting in SQLite (src/analytics/sqlite.ts) with known events in
 * and known numbers out, the report built from it, who may see which events, and the demo
 * history the seed generates.
 *
 * The counting tests use an experiment of their own, `glaze-test`, with events at fixed moments
 * around a fixed "now", so they do not depend on the day the tests run or on the seeded history.
 */

const NOW = new Date('2026-06-20T12:00:00.000Z')
const EXPERIMENT = 'glaze-test'
const ALL = { demoDataOnly: false }
const DEMO = { demoDataOnly: true }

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
      { day: '2026-06-18', variant: 'a', exposures: 2, conversions: 1 },
      // v3 at 23:59:59.999 still belongs to the 18th.
      { day: '2026-06-18', variant: 'b', exposures: 1, conversions: 0 },
      { day: '2026-06-19', variant: 'a', exposures: 1, conversions: 0 },
      // v4 at 23:59:59.999; v3's first conversion at 00:00:00.000.
      { day: '2026-06-19', variant: 'b', exposures: 1, conversions: 1 },
      // v5 at 00:00:00.000. v3's second conversion on this day adds nothing.
      { day: '2026-06-20', variant: 'b', exposures: 1, conversions: 0 },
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
  })

  it('binds the experiment name as a value', async () => {
    const hostile = "x' OR '1'='1"
    expect(
      await aggregator.getExperimentSummary({ experiment: hostile, period: {}, filter: ALL }),
    ).toEqual([])
  })

  it('lists the experiments that have events', async () => {
    expect(await aggregator.listExperiments(ALL)).toEqual([EXPERIMENT, 'home-hero'])
    // The test events are not demo data.
    expect(await aggregator.listExperiments(DEMO)).toEqual(['home-hero'])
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
    expect(report.series).toEqual([
      { variant: 'a', exposures: [0, 0, 1, 1, 2, 1, 0], conversions: [0, 0, 0, 0, 1, 0, 0] },
      { variant: 'b', exposures: [1, 0, 0, 0, 1, 1, 1], conversions: [0, 0, 0, 0, 0, 1, 0] },
    ])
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
    expect(await listExperiments(payload, { filter: ALL })).toEqual([
      'deleted-flag',
      EXPERIMENT,
      'home-hero',
    ])
    // The viewer still sees the configured experiment, with nothing counted in it.
    expect(await listExperiments(payload, { filter: DEMO })).toEqual([EXPERIMENT, 'home-hero'])
    await payload.delete({ collection: EVENTS_SLUG, where: { visitorId: { equals: 'orphan-1' } } })
  })
})

describe('the seeded history of the homepage experiment', () => {
  it('is generated the same way every time, dated from the seed day', () => {
    const at = new Date('2026-03-10T15:30:00.000Z')
    const events = seededExperimentEvents(at)
    expect(seededExperimentEvents(at)).toEqual(events)
    expect(events).toHaveLength(1472)
    // A day later every event is the same one, a day later.
    const next = seededExperimentEvents(new Date('2026-03-11T02:00:00.000Z'))
    expect(next.map((event) => ({ ...event, createdAt: '' }))).toEqual(
      events.map((event) => ({ ...event, createdAt: '' })),
    )
    expect(Date.parse(next[0].createdAt) - Date.parse(events[0].createdAt)).toBe(86_400_000)

    const days = new Set(events.map((event) => event.createdAt.slice(0, 10)))
    expect(days.size).toBe(SEEDED_EXPERIMENT_DAYS)
    expect([...days].sort()[0]).toBe('2026-02-10')
    expect([...days].sort().at(-1)).toBe('2026-03-09')
    // Nothing on the seed day itself, so nothing is in the future whenever the seed runs.
    expect(events.every((event) => event.createdAt < '2026-03-10T00:00:00.000Z')).toBe(true)
    // One exposure per visitor, and a conversion only after it, on the same UTC day.
    const exposures = new Map(
      events.filter((event) => event.type === 'exposure').map((event) => [event.visitorId, event]),
    )
    expect(exposures.size).toBe(events.filter((event) => event.type === 'exposure').length)
    for (const conversion of events.filter((event) => event.type === 'conversion')) {
      const exposure = exposures.get(conversion.visitorId)!
      expect(conversion.variant).toBe(exposure.variant)
      expect(conversion.createdAt > exposure.createdAt).toBe(true)
      expect(conversion.createdAt.slice(0, 10)).toBe(exposure.createdAt.slice(0, 10))
    }
  })

  it('is stored, marked as demo data, and gives the numbers the view shows', async () => {
    const { docs, totalDocs } = await payload.find({
      collection: EVENTS_SLUG,
      where: { visitorId: { like: SEEDED_VISITOR_PREFIX } },
      limit: 2000,
      pagination: false,
    })
    expect(totalDocs).toBe(1472)
    expect(docs.every((doc) => doc[DEMO_DATA_FIELD] === true)).toBe(true)
    expect(docs.every((doc) => doc.experiment === 'home-hero')).toBe(true)

    const report = await getExperimentReport(payload, 'home-hero', { filter: DEMO, range: '30' })
    expect(
      report.variants.map(({ variant, exposures, visitors, conversions }) => ({
        variant,
        exposures,
        visitors,
        conversions,
      })),
    ).toEqual([
      { variant: 'a', exposures: 785, visitors: 785, conversions: 78 },
      { variant: 'b', exposures: 540, visitors: 540, conversions: 69 },
    ])
    expect(report.variants[0].configuredShare).toBe(0.6)
    expect(report.variants[1].rate).toBeCloseTo(0.1278, 4)
    // A small difference that four weeks of this traffic do not settle, and a healthy split.
    expect(report.comparisons[0].comparison).toMatchObject({
      kind: 'inconclusive',
      difference: expect.closeTo(0.0284, 4),
      low: expect.closeTo(-0.0059, 4),
      high: expect.closeTo(0.0646, 4),
    })
    expect(report.split.kind).toBe('ok')
    // 30 days, of which the first and today have no seeded event.
    expect(report.days).toHaveLength(30)
    expect(report.series[0].exposures[0]).toBe(0)
    expect(report.series[0].exposures.at(-1)).toBe(0)
    expect(report.series[0].exposures.reduce((sum, value) => sum + value, 0)).toBe(785)
    // The last 7 days hold less, and still enough to compare.
    const week = await getExperimentReport(payload, 'home-hero', { filter: DEMO, range: '7' })
    expect(week.totals.visitors).toBeLessThan(400)
    expect(week.totals.visitors).toBeGreaterThan(200)
  })

  it('is left out of the public "real visits" table on /showcase', async () => {
    const results = await getExperimentResults(payload, 'home-hero')
    expect(results.map((row) => [row.variant, row.exposures, row.conversions])).toEqual([
      ['a', 0, 0],
      ['b', 0, 0],
    ])
  })

  it('is not generated twice by a seed without reset', async () => {
    expect(await seedExperimentEvents(payload)).toBe(0)
    expect((await payload.count({ collection: EVENTS_SLUG })).totalDocs).toBe(1472 + EVENTS.length)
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
    expect(admin.variants[0]).toMatchObject({ exposures: 786, visitors: 786, conversions: 79 })
    expect(viewer.variants[0]).toMatchObject({ exposures: 785, visitors: 785, conversions: 78 })
    // Today holds the visitor's events for the admin only.
    expect(admin.series[0].exposures.at(-1)! + admin.series[0].exposures.at(-2)!).toBe(
      viewer.series[0].exposures.at(-1)! + viewer.series[0].exposures.at(-2)! + 1,
    )
  })

  it('answers the endpoint for the admin with every event', async () => {
    const res = await rest('admin', '/experiment-events/results?experiment=home-hero&range=30')
    expect(res.status).toBe(200)
    const report = JSON.parse(res.body) as ExperimentReport
    expect(report.variants[0]).toMatchObject({ variant: 'a', visitors: 786, conversions: 79 })
    expect(report.totals).toEqual({ exposures: 1326, visitors: 1326, conversions: 148 })
    const list = await rest('admin', '/experiment-events/results')
    expect(JSON.parse(list.body)).toEqual({ experiments: [EXPERIMENT, 'home-hero'] })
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
      // Today has no seeded event, so the visitor's would show there.
      expect(seen.series.map((line) => line.exposures.at(-1))).toEqual([0, 0])
      expect(seen.series.map((line) => line.conversions.at(-1))).toEqual([0, 0])
    }
    const thirty = JSON.parse(
      (await rest('viewer', '/experiment-events/results?experiment=home-hero')).body,
    ) as ExperimentReport
    expect(thirty.totals).toEqual({ exposures: 1325, visitors: 1325, conversions: 147 })
    // The test experiment has only events that are not demo data: the viewer learns nothing
    // about them, not even that they exist.
    const other = JSON.parse(
      (await rest('viewer', `/experiment-events/results?experiment=${EXPERIMENT}&range=all`)).body,
    ) as ExperimentReport
    expect(other.totals).toEqual({ exposures: 0, visitors: 0, conversions: 0 })
    expect(other.days).toEqual([])
    expect(other.series.flatMap((line) => line.exposures)).toEqual([])
  })

  it('never puts a visitor id or a single event in an answer', async () => {
    for (const who of ['admin', 'viewer'] as const) {
      for (const query of ['', '?experiment=home-hero&range=all', `?experiment=${EXPERIMENT}`]) {
        const { body } = await rest(who, `/experiment-events/results${query}`)
        expect(body).not.toContain('real-visitor-1')
        expect(body).not.toContain(SEEDED_VISITOR_PREFIX)
        expect(body).not.toContain('visitorId')
      }
    }
  })

  it('refuses members and anonymous visitors', async () => {
    for (const who of ['member', null] as const) {
      for (const query of ['', '?experiment=home-hero', '?experiment=home-hero&range=all']) {
        const res = await rest(who, `/experiment-events/results${query}`)
        expect(res.status, `${who} ${query}`).toBe(403)
        expect(res.body).not.toMatch(/visitors|exposures|home-hero/)
      }
    }
  })

  it('rejects a range it does not know', async () => {
    const res = await rest('admin', '/experiment-events/results?experiment=home-hero&range=90')
    expect(res.status).toBe(400)
  })
})
