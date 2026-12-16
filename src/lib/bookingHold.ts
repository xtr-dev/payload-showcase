/**
 * How long a workshop booking holds its seat while it waits for payment. A booking that is still
 * unpaid after this many minutes is cancelled and its seat goes back on sale, by the "Release
 * unpaid orders" workflow, which runs `releaseUnpaidBookings` (src/lib/unpaidBookings.ts) every
 * minute. The same time as a shop order (STALE_ORDER_MINUTES in src/lib/shop.ts).
 *
 * This module imports nothing, so the booking forms, which run in the browser, can show it too.
 */
export const UNPAID_BOOKING_MINUTES = 30

/** The moment a pending booking made at `createdAt` stops holding its seat. */
export const seatHeldUntil = (
  booking: { createdAt: string },
  minutes: number = UNPAID_BOOKING_MINUTES,
): Date => new Date(new Date(booking.createdAt).getTime() + minutes * 60_000)
