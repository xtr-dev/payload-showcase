import { claimUpdate } from '@xtr-dev/payload-tx'
import type { Payload } from 'payload'

import type { Booking } from '@/payload-types'

import { UNPAID_BOOKING_MINUTES } from './bookingHold'
import { notifyBookingReleased } from './notifications'

/**
 * Gives the seats of unpaid workshop bookings back. A booking holds its seat from the moment it is
 * made (`pending`), so without this a member who never pays, or a script that signs up many
 * accounts, keeps sessions fully booked. The "Release unpaid orders" workflow runs
 * `releaseUnpaidBookings` every minute through `ReleaseUnpaidBookingsStepTask`
 * (src/plugins/billing.ts).
 *
 * A payment can be confirmed at the moment its booking is released. Two writers can then change
 * the booking at once: this release, and the payments hook (`syncPurchase` in
 * src/plugins/billing.ts) that marks it paid. Neither may undo the other, so each claims the
 * booking with one conditional statement (`claimUpdate` from @xtr-dev/payload-tx):
 *
 * - The payments hook first claims the booking while it is `pending`, which moves its
 *   `updatedAt` to the current time, and then marks it paid with an ordinary update (so the
 *   confirmation email, notification and workflow see the change). When that claim fails, the
 *   booking was released, and the payment is refunded.
 * - The release leaves a booking alone that was written in the last minute
 *   (RECENTLY_WRITTEN_MS): a payments hook may be between its claim and its update. Otherwise it
 *   changes the booking from `pending` to `cancelled`, but only if `updatedAt` is still what it
 *   read, so a claim made after that read makes it give up.
 *
 * Whichever claim comes first wins: either the member has a paid seat, or the seat is free again
 * and the money goes back. A member never pays for a seat that was released.
 *
 * Starting a new payment for a pending booking (`retryBookingPayment`) also writes the booking,
 * so a member could keep a seat by retrying every minute. A retry is therefore refused once the
 * hold has ended.
 */

/**
 * A pending booking that was written this recently is not released yet; the next run, a minute
 * later, looks at it again. Writing the booking is the first thing the payments hook does when a
 * payment is confirmed (see above), and its update that follows takes milliseconds.
 */
export const RECENTLY_WRITTEN_MS = 60_000

const relId = (value: unknown): number | undefined => {
  if (value && typeof value === 'object' && 'id' in value) return (value as { id: number }).id
  return typeof value === 'number' ? value : undefined
}

/**
 * Releases one pending booking, as it was read by the caller: cancels it, gives its seat back to
 * the session, cancels its open payments and their open invoices, and tells the member. Returns
 * false, and changes nothing, when the booking is no longer pending, was written in the
 * RECENTLY_WRITTEN_MS before `now` or since it was read (its payment may be being confirmed), or
 * has a payment the provider is still processing.
 *
 * Whether the booking is old enough is the caller's decision. `minutes` is only what the member
 * is told.
 */
export const releaseUnpaidBooking = async (
  payload: Payload,
  booking: Booking,
  { minutes = UNPAID_BOOKING_MINUTES, now = new Date() }: { minutes?: number; now?: Date } = {},
): Promise<boolean> => {
  if (booking.status !== 'pending') return false
  if (now.getTime() - new Date(booking.updatedAt).getTime() < RECENTLY_WRITTEN_MS) return false
  const openPayments = async () =>
    (
      await payload.find({
        collection: 'payments',
        where: {
          and: [{ booking: { equals: booking.id } }, { status: { in: ['pending', 'processing'] } }],
        },
        depth: 0,
        pagination: false,
      })
    ).docs
  // The provider has the money in hand or nearly: its answer decides, not the clock.
  if ((await openPayments()).some((payment) => payment.status === 'processing')) return false

  const released = await claimUpdate(payload, {
    collection: 'bookings',
    id: booking.id,
    onlyIf: { status: 'pending', updatedAt: booking.updatedAt },
    set: { status: 'cancelled' },
  })
  if (!released) return false

  // The claim writes the status without running the bookings hooks, so the seat that the
  // bookings `afterChange` hook would give back is given back here.
  const sessionId = relId(booking.session)
  if (sessionId !== undefined) {
    const session = await payload.findByID({ collection: 'sessions', id: sessionId, depth: 0 })
    await payload.update({
      collection: 'sessions',
      id: sessionId,
      data: { seatsLeft: (session.seatsLeft ?? 0) + 1 },
    })
  }

  // Read again: a retry may have started a payment after the first read. Each payment is
  // cancelled with a claim, so one that the provider confirms in the meantime stays succeeded,
  // and the payments hook refunds it because its booking is cancelled now.
  for (const payment of await openPayments()) {
    const cancelled = await claimUpdate(payload, {
      collection: 'payments',
      id: payment.id,
      onlyIf: { status: 'pending' },
      set: { status: 'canceled' },
    })
    const invoiceId = relId(payment.invoice)
    if (!cancelled || invoiceId === undefined) continue
    const invoice = await payload.findByID({
      collection: 'invoices',
      id: invoiceId,
      depth: 0,
      disableErrors: true,
    })
    if (invoice?.status === 'open') {
      await payload.update({ collection: 'invoices', id: invoiceId, data: { status: 'void' } })
    }
  }

  try {
    await notifyBookingReleased(payload, { ...booking, status: 'cancelled' }, { minutes })
  } catch (error) {
    // The seat is free either way; a missing notice is not worth failing the release for.
    payload.logger.error({ err: error, msg: `Notice for released booking ${booking.reference}` })
  }
  return true
}

/**
 * Releases bookings that have waited longer than `olderThanMinutes` for their payment, at most 50
 * per call (the workflow calls again a minute later). Returns the references of the bookings it
 * released.
 */
export const releaseUnpaidBookings = async (
  payload: Payload,
  { olderThanMinutes = UNPAID_BOOKING_MINUTES, now = new Date() } = {},
): Promise<string[]> => {
  const { docs } = await payload.find({
    collection: 'bookings',
    where: {
      and: [
        { status: { equals: 'pending' } },
        {
          createdAt: {
            less_than: new Date(now.getTime() - olderThanMinutes * 60_000).toISOString(),
          },
        },
      ],
    },
    sort: 'createdAt',
    limit: 50,
    depth: 0,
  })
  const released: string[] = []
  for (const booking of docs) {
    if (await releaseUnpaidBooking(payload, booking, { minutes: olderThanMinutes, now })) {
      released.push(booking.reference ?? String(booking.id))
    }
  }
  return released
}
