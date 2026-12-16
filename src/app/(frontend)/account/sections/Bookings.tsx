import Link from 'next/link'

import { Badge, ButtonLink, Card, type BadgeTone } from '@/components/ui'
import { seatHeldUntil, UNPAID_BOOKING_MINUTES } from '@/lib/bookingHold'
import { formatDate, formatPrice, formatTime } from '@/lib/format'
import { getPayloadClient } from '@/lib/payload'
import type { Booking, User } from '@/payload-types'

const STATUS: Record<Booking['status'], { label: string; tone: BadgeTone }> = {
  pending: { label: 'Awaiting payment', tone: 'warning' },
  paid: { label: 'Paid', tone: 'success' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
  refunded: { label: 'Refunded', tone: 'neutral' },
}

/**
 * The member's own bookings. Access control guarantees nobody else's are returned.
 *
 * A booking waiting for payment says until when its seat is held. A booking that was cancelled
 * because it was not paid in time (src/lib/unpaidBookings.ts) is told apart from other
 * cancellations by the "Seat released" notification the member got for it.
 */
export const BookingsSection = async ({ user }: { user: User }) => {
  const payload = await getPayloadClient()
  const { docs: bookings } = await payload.find({
    collection: 'bookings',
    sort: '-createdAt',
    depth: 2,
    limit: 50,
    user,
    overrideAccess: false,
  })
  const cancelled = bookings.filter((b) => b.status === 'cancelled').map((b) => b.id)
  const released = new Set(
    cancelled.length === 0
      ? []
      : (
          await payload.find({
            collection: 'notifications',
            where: {
              and: [{ booking: { in: cancelled } }, { event: { equals: 'booking-released' } }],
            },
            select: { booking: true },
            depth: 0,
            pagination: false,
            user,
            overrideAccess: false,
          })
        ).docs.map((n) => (typeof n.booking === 'object' ? n.booking?.id : n.booking)),
  )

  return (
    <Card as="section" className="p-6" aria-labelledby="bookings-heading">
      <h2 id="bookings-heading" className="text-2xl text-ink">
        My bookings
      </h2>
      {bookings.length === 0 ? (
        <div className="mt-4 text-ink-soft">
          <p>No bookings yet.</p>
          <ButtonLink href="/workshops" size="sm" className="mt-4">
            Find a workshop
          </ButtonLink>
        </div>
      ) : (
        <ul className="mt-4 divide-y divide-line" data-testid="bookings">
          {bookings.map((b) => {
            const session = typeof b.session === 'object' ? b.session : null
            const workshop = typeof b.workshop === 'object' ? b.workshop : null
            const status =
              b.status === 'cancelled' && released.has(b.id)
                ? { label: 'Seat released', tone: 'neutral' as const }
                : STATUS[b.status]
            return (
              <li key={b.id} className="flex flex-wrap items-center justify-between gap-3 py-4">
                <div>
                  <p className="font-semibold text-ink">
                    {workshop ? (
                      <Link
                        href={`/workshops/${workshop.slug}`}
                        className="hover:text-clay hover:underline"
                      >
                        {workshop.title}
                      </Link>
                    ) : (
                      'Workshop'
                    )}
                  </p>
                  <p className="text-sm text-ink-soft">
                    {session &&
                      `${formatDate(session.startsAt)}, ${formatTime(session.startsAt)} · `}
                    {formatPrice(b.amount, b.currency ?? 'EUR')} ·{' '}
                    <span className="font-mono">{b.reference}</span>
                  </p>
                  {b.status === 'pending' && (
                    <p className="mt-1 text-sm text-ink-soft" data-testid="seat-held">
                      Your seat is held until {formatTime(seatHeldUntil(b).toISOString())}. If it is
                      not paid by then, the seat goes back on sale.
                    </p>
                  )}
                  {status.label === 'Seat released' && (
                    <p className="mt-1 text-sm text-ink-soft" data-testid="seat-released">
                      Not paid within {UNPAID_BOOKING_MINUTES} minutes, so the seat went back on
                      sale. Nothing was charged.
                    </p>
                  )}
                </div>
                <Badge tone={status.tone}>{status.label}</Badge>
              </li>
            )
          })}
        </ul>
      )}
    </Card>
  )
}
