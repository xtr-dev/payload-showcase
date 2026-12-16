import { runScheduledTriggers } from '@xtr-dev/payload-automation/server'
import { claimUpdate } from '@xtr-dev/payload-tx'
import { Cron } from 'croner'
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { UNPAID_BOOKING_MINUTES } from '@/lib/bookingHold'
import { beginBookingCheckout } from '@/lib/checkout'
import { releaseUnpaidBooking, releaseUnpaidBookings } from '@/lib/unpaidBookings'
import type { Booking, Payment, Session, User } from '@/payload-types'
import { seed, type SeedContext } from '@/seed'
import { WORKFLOW_SLUGS } from '@/seed/automation'

import { getTestPayload, type TestPayload } from '../helpers/payload'

/**
 * A pending booking holds a seat. These tests cover how an unpaid one gives it back: the
 * "Release unpaid orders" workflow runs a step every minute that cancels bookings left unpaid
 * for UNPAID_BOOKING_MINUTES, cancels their open payments and refunds a payment that still
 * arrives afterwards. A booking that is paid, or whose payment is being processed, keeps its seat.
 */

let t: TestPayload
let payload: Payload
let ctx: SeedContext
let mara: User
let jonas: User

const MINUTE = 60_000

const relId = (v: unknown) => (v && typeof v === 'object' ? (v as { id: number }).id : v)

const used = new Set<number>()
/** A session nobody has booked yet (neither the seed nor an earlier test). */
const nextSession = (): Session => {
  const booked = new Set(ctx.bookings.map((b) => relId(b.session)))
  const session = ctx.sessions.find((s) => !booked.has(s.id) && !used.has(s.id))
  if (!session) throw new Error('Out of free sessions')
  used.add(session.id)
  return session
}

const seatsLeft = async (session: Session) =>
  (await payload.findByID({ collection: 'sessions', id: session.id })).seatsLeft ?? 0

const reload = (booking: Booking) =>
  payload.findByID({ collection: 'bookings', id: booking.id, depth: 0 })

const reloadPayment = (payment: Payment) =>
  payload.findByID({ collection: 'payments', id: payment.id, depth: 0 })

/** A member books a session and starts checkout, as the booking page's server action does. */
const book = async (member: User, session: Session) => {
  const created = await payload.create({
    collection: 'bookings',
    data: { session: session.id, status: 'pending' },
    user: member,
    overrideAccess: false,
  })
  await beginBookingCheckout({ payload, booking: created, user: member })
  const booking = await reload(created)
  const payment = await payload.findByID({
    collection: 'payments',
    id: relId(booking.payment) as number,
    depth: 0,
  })
  return { booking, payment }
}

/**
 * Makes a booking look as if it was made, and last written, `minutes` ago, instead of moving the
 * clock: the workflow step uses the real time.
 */
const age = async (booking: Booking, minutes: number) => {
  const at = new Date(Date.now() - minutes * MINUTE).toISOString()
  await payload.db.updateOne({
    collection: 'bookings',
    id: booking.id,
    data: { createdAt: at, updatedAt: at },
  })
  const aged = await reload(booking)
  expect(aged.updatedAt).toBe(at)
  return aged
}

const releasedNotices = async (booking: Booking) =>
  (
    await payload.find({
      collection: 'notifications',
      where: {
        and: [{ booking: { equals: booking.id } }, { event: { equals: 'booking-released' } }],
      },
      depth: 0,
    })
  ).docs

/** A while after the hold ends, for `releaseUnpaidBookings({ now })`. */
const afterHold = () => new Date(Date.now() + (UNPAID_BOOKING_MINUTES + 1) * MINUTE)

beforeAll(async () => {
  t = await getTestPayload()
  payload = t.payload
  ctx = await seed(payload)
  ;[mara, jonas] = ctx.members
})

afterAll(async () => {
  await t?.cleanup()
})

describe('unpaid bookings', () => {
  it('holds the seat for the same 30 minutes as a shop order', () => {
    expect(UNPAID_BOOKING_MINUTES).toBe(30)
  })

  it('releases a booking left unpaid: the seat, the payment, the invoice and a notice', async () => {
    // Earlier bookings (the seed's) are released first, so the numbers below are about this one.
    await releaseUnpaidBookings(payload, { now: afterHold() })

    const session = nextSession()
    const before = await seatsLeft(session)
    const { booking, payment } = await book(jonas, session)
    expect(await seatsLeft(session)).toBe(before - 1)

    // Not yet: the booking is younger than the limit.
    const soon = new Date(Date.now() + (UNPAID_BOOKING_MINUTES - 1) * MINUTE)
    expect(await releaseUnpaidBookings(payload, { now: soon })).toEqual([])
    expect((await reload(booking)).status).toBe('pending')

    expect(await releaseUnpaidBookings(payload, { now: afterHold() })).toEqual([booking.reference])
    expect((await reload(booking)).status).toBe('cancelled')
    expect(await seatsLeft(session)).toBe(before)
    expect((await reloadPayment(payment)).status).toBe('canceled')
    const invoice = await payload.findByID({
      collection: 'invoices',
      id: relId(payment.invoice) as number,
    })
    expect(invoice.status).toBe('void')

    // The member is told, once, in their inbox.
    const [notice, ...more] = await releasedNotices(booking)
    expect(more).toHaveLength(0)
    expect(notice).toMatchObject({
      recipient: jonas.id,
      channel: 'bookings',
      title: 'Seat released',
    })
    expect(JSON.stringify(notice.message)).toContain(
      `was not paid within ${UNPAID_BOOKING_MINUTES} minutes`,
    )

    // Running it again finds nothing, and frees no second seat.
    expect(await releaseUnpaidBookings(payload, { now: afterHold() })).toEqual([])
    expect(await seatsLeft(session)).toBe(before)
  })

  it('refunds a payment that arrives after the seat was released', async () => {
    const session = nextSession()
    const before = await seatsLeft(session)
    const { booking, payment } = await book(mara, session)
    await releaseUnpaidBookings(payload, { now: afterHold() })
    expect((await reload(booking)).status).toBe('cancelled')

    // The provider reports the payment as paid after all (a tab that was still open).
    await payload.update({ collection: 'payments', id: payment.id, data: { status: 'succeeded' } })
    expect((await reloadPayment(payment)).status).toBe('refunded')
    expect((await reload(booking)).status).toBe('cancelled')
    expect(await seatsLeft(session)).toBe(before)
  })

  it('leaves paid bookings and bookings whose payment is being processed alone', async () => {
    const paidSession = nextSession()
    const paid = await book(jonas, paidSession)
    await payload.update({
      collection: 'payments',
      id: paid.payment.id,
      data: { status: 'succeeded' },
    })
    expect((await reload(paid.booking)).status).toBe('paid')

    const busySession = nextSession()
    const busy = await book(mara, busySession)
    await payload.update({
      collection: 'payments',
      id: busy.payment.id,
      data: { status: 'processing' },
    })

    const released = await releaseUnpaidBookings(payload, { now: afterHold() })
    expect(released).not.toContain(paid.booking.reference)
    expect(released).not.toContain(busy.booking.reference)
    expect((await reload(paid.booking)).status).toBe('paid')
    expect((await reload(busy.booking)).status).toBe('pending')
    expect((await reloadPayment(busy.payment)).status).toBe('processing')
  })

  it('keeps the seat of a booking whose payment arrives while it is being released', async () => {
    const session = nextSession()
    const before = await seatsLeft(session)
    const { booking, payment } = await book(jonas, session)
    // The release has read the booking as pending...
    const seen = await age(booking, UNPAID_BOOKING_MINUTES + 5)

    // ...and then the payment is confirmed, before the release gets to cancel the booking.
    await payload.update({ collection: 'payments', id: payment.id, data: { status: 'succeeded' } })
    expect(await releaseUnpaidBooking(payload, seen)).toBe(false)
    expect((await reload(booking)).status).toBe('paid')
    expect((await reloadPayment(payment)).status).toBe('succeeded')
    expect(await seatsLeft(session)).toBe(before - 1)
    expect(await releasedNotices(booking)).toHaveLength(0)
  })

  it('lets the payment win when it claims the booking first, while it is still pending', async () => {
    const session = nextSession()
    const { booking } = await book(mara, session)
    const seen = await age(booking, UNPAID_BOOKING_MINUTES + 5)
    const claim = () =>
      claimUpdate(payload, {
        collection: 'bookings',
        id: booking.id,
        onlyIf: { status: 'pending' },
        set: { status: 'pending' },
      })

    // The payments hook claims the booking before it marks it paid. Between the two the booking
    // is still pending, but a release must not cancel it: not one that read it before the claim,
    expect(await claim()).toBe(true)
    expect(await releaseUnpaidBooking(payload, seen)).toBe(false)
    // and not one that reads it after the claim either.
    expect(await releaseUnpaidBooking(payload, await reload(booking))).toBe(false)
    expect((await reload(booking)).status).toBe('pending')

    // A minute later nothing has touched it: it is released after all.
    const later = new Date(Date.now() + 2 * MINUTE)
    expect(await releaseUnpaidBooking(payload, await reload(booking), { now: later })).toBe(true)
    expect((await reload(booking)).status).toBe('cancelled')
  })

  it('runs as a step of the every-minute "Release unpaid orders" workflow', async () => {
    const slug = WORKFLOW_SLUGS.releaseUnpaidOrders
    const workflow = async () =>
      (
        await payload.find({
          collection: 'workflows',
          where: { slug: { equals: slug } },
          depth: 1,
        })
      ).docs[0]
    const runsOf = async () =>
      (
        await payload.find({
          collection: 'workflow-runs',
          where: { 'workflow.slug': { equals: slug } },
          sort: '-createdAt',
          depth: 0,
          limit: 100,
        })
      ).docs
    /** Fires the trigger's next occurrence, like the scheduler job does a minute later. */
    const fireNext = async () => {
      const doc = await workflow()
      const trigger = doc.triggers![0] as { schedule: string; lastFiredAt: string }
      const occurrence = new Cron(trigger.schedule).nextRun(new Date(trigger.lastFiredAt))!
      const results = await runScheduledTriggers(payload, {
        now: new Date(occurrence.getTime() + MINUTE / 2),
      })
      return results.filter((r) => String(r.workflowId) === String(doc.id))
    }

    expect(payload.config.jobs.tasks?.map((task) => task.slug)).toContain('release-unpaid-bookings')
    const session = nextSession()
    const before = await seatsLeft(session)
    const { booking } = await book(jonas, session)

    // Nothing is old enough yet: the run is discarded.
    const runsBefore = (await runsOf()).length
    expect(await fireNext()).toMatchObject([{ status: 'triggered', discarded: true }])
    expect(await runsOf()).toHaveLength(runsBefore)

    await age(booking, UNPAID_BOOKING_MINUTES + 5)
    const busy = await fireNext()
    expect(busy[0].discarded).toBeFalsy()
    const [run] = await runsOf()
    expect(run.status).toBe('completed')
    expect(run.stepResults?.map((step) => [step.slug, step.status])).toEqual([
      ['cancel-unpaid-orders', 'succeeded'],
      ['write-studio-log', 'skipped'],
      ['cancel-unpaid-bookings', 'succeeded'],
      ['log-released-bookings', 'succeeded'],
    ])
    expect((await reload(booking)).status).toBe('cancelled')
    expect(await seatsLeft(session)).toBe(before)

    const { docs: log } = await payload.find({
      collection: 'studio-log',
      where: { source: { equals: 'booking' } },
      sort: '-createdAt',
      limit: 1,
    })
    expect(log[0]).toMatchObject({ title: 'Released 1 unpaid booking', severity: 'info' })
    // The log is public: it never names the booking.
    expect(JSON.stringify(log[0])).not.toContain(booking.reference)
  })
})
