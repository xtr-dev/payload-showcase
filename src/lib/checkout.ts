import type { Payload } from 'payload'

import { checkoutProvider, VAT_CATEGORY } from '@/plugins/billing'
import type { Booking, Invoice, MembershipPlan, Payment, User } from '@/payload-types'

import { formatDate } from './format'
import { siteOrigin } from './siteOrigin'
import { workshopAsPublished } from './workshopVersion'

/**
 * Checkout entry points used by the booking and membership pages, built on
 * @xtr-dev/payload-billing.
 *
 * Each checkout creates an open invoice for the member and a payment linked to it and to what it
 * pays for (a booking or a membership plan). Creating the payment makes the plugin call the
 * provider, which returns a checkout URL; the visitor is sent there. After paying, the provider
 * sends them to `/checkout/return?t={returnToken}`, and the payment's status change (reported by
 * the test provider or a webhook) confirms the booking or activates the membership; see
 * `syncPurchase` in src/plugins/billing.ts.
 */

export interface CheckoutResult {
  /** Where to send the visitor next: a payment page, or a confirmation page. */
  redirectTo: string
}

const relId = (value: unknown): number | undefined => {
  if (value && typeof value === 'object' && 'id' in value) return (value as { id: number }).id
  return typeof value === 'number' ? value : undefined
}

/**
 * The return page URL. `{returnToken}` is filled in by the plugin. The test provider redirects
 * from a page on this site, so a relative URL works on any host and port; Mollie needs an
 * absolute one.
 */
const returnUrl = (provider: Payment['provider']): string => {
  const path = '/checkout/return?t={returnToken}'
  return provider === 'test' ? path : `${siteOrigin()}${path}`
}

/**
 * Where to send the visitor to pay. The test provider's checkout page is served by this site
 * (`/api/payload-billing/test/payment/:id`), so its absolute URL, built from the configured
 * server URL, is reduced to a path that works on whatever host served the request.
 */
export const paymentLink = (
  payment: Pick<Payment, 'provider' | 'checkoutUrl' | 'returnToken'>,
): string => {
  if (payment.checkoutUrl) {
    if (payment.provider !== 'test') return payment.checkoutUrl
    const url = new URL(payment.checkoutUrl, 'http://localhost')
    return `${url.pathname}${url.search}`
  }
  return `/checkout/return?t=${encodeURIComponent(payment.returnToken ?? '')}`
}

/** Creates the payment for an invoice; the plugin asks the provider for a checkout on create. */
const createPayment = async (
  payload: Payload,
  data: {
    invoice: Invoice
    description: string
    member: User
    booking?: number
    membershipPlan?: number
    /** Extra entries for the payment's `metadata`, next to the invoice number. */
    metadata?: Record<string, unknown>
  },
): Promise<Payment> => {
  const provider = checkoutProvider()
  const payment = await payload.create({
    collection: 'payments',
    data: {
      provider,
      status: 'pending',
      amount: data.invoice.amount ?? 0,
      currency: data.invoice.currency,
      description: data.description,
      invoice: data.invoice.id,
      member: data.member.id,
      booking: data.booking,
      membershipPlan: data.membershipPlan,
      redirectUrl: returnUrl(provider),
      metadata: { ...data.metadata, invoice: data.invoice.number },
    },
    overrideAccess: true,
  })
  await payload.update({
    collection: 'invoices',
    id: data.invoice.id,
    data: { payment: payment.id },
    overrideAccess: true,
  })
  return payment
}

/** Reuses the booking's open invoice (when retrying a failed payment) or creates one. */
const invoiceForBooking = async (
  payload: Payload,
  booking: Booking,
  user: User,
  description: string,
): Promise<Invoice> => {
  const previous = relId(booking.payment)
  if (previous) {
    const payment = await payload
      .findByID({ collection: 'payments', id: previous, depth: 1, overrideAccess: true })
      .catch(() => null)
    const invoice = payment && typeof payment.invoice === 'object' ? payment.invoice : null
    if (invoice && invoice.status === 'open') return invoice
  }
  return payload.create({
    collection: 'invoices',
    data: {
      customer: user.id,
      currency: booking.currency ?? 'EUR',
      status: 'open',
      pricesIncludeTax: true,
      items: [
        { description, quantity: 1, unitAmount: booking.amount ?? 0, taxCategory: VAT_CATEGORY },
      ],
      notes: `Booking ${booking.reference}`,
      metadata: { booking: booking.reference },
    },
    overrideAccess: true,
  })
}

/**
 * Called right after a pending booking is created for the signed-in member, and again when the
 * member retries a failed payment for it.
 */
export const beginBookingCheckout = async ({
  payload,
  booking,
  user,
}: {
  payload: Payload
  booking: Booking
  user: User
}): Promise<CheckoutResult> => {
  const session =
    typeof booking.session === 'object'
      ? booking.session
      : await payload.findByID({ collection: 'sessions', id: booking.session, depth: 0 })
  const workshop =
    typeof booking.workshop === 'object' && booking.workshop
      ? booking.workshop
      : await workshopAsPublished(payload, relId(session.workshop)!)
  const description = `${workshop.title}, ${formatDate(session.startsAt)} (${booking.reference})`

  // A free seat needs no payment (payments must be at least one cent).
  if (!booking.amount) {
    await payload.update({ collection: 'bookings', id: booking.id, data: { status: 'paid' } })
    return { redirectTo: `/account?booked=${encodeURIComponent(booking.reference ?? '')}` }
  }

  const invoice = await invoiceForBooking(payload, booking, user, description)
  const payment = await createPayment(payload, {
    invoice,
    description,
    member: user,
    booking: booking.id,
  })
  await payload.update({
    collection: 'bookings',
    id: booking.id,
    data: { payment: payment.id },
    overrideAccess: true,
  })
  return { redirectTo: paymentLink(payment) }
}

/**
 * The membership a member had when a checkout for a plan began, kept in the payment's
 * `metadata.membershipBefore`. When that payment is declined or cancelled, the payments hook
 * (`syncPurchase` in src/plugins/billing.ts) puts the member back to it.
 */
export interface MembershipBefore {
  plan: number | null
  status: NonNullable<User['membershipStatus']>
}

/**
 * Called when a signed-in member chooses a membership plan. Every call is a new attempt with
 * its own invoice: the invoice of an attempt that failed is void and stays that way.
 */
export const beginMembershipCheckout = async ({
  payload,
  plan,
  user,
}: {
  payload: Payload
  plan: MembershipPlan
  user: User
}): Promise<CheckoutResult> => {
  // Paying for the plan the member already has would charge a month and add nothing: the
  // join page shows "This is your plan" instead of a payment button, so send them back there.
  if (user.membershipStatus === 'active' && relId(user.membershipPlan) === plan.id) {
    return { redirectTo: `/membership/join/${plan.slug}` }
  }
  // An active member switching plans keeps their current plan until the new one is paid.
  if (user.membershipStatus !== 'active') {
    await payload.update({
      collection: 'users',
      id: user.id,
      data: { membershipPlan: plan.id, membershipStatus: 'pending' },
      overrideAccess: true,
    })
  }
  const month = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric' }).format(
    new Date(),
  )
  const description = `${plan.name} membership, ${month}`
  const invoice = await payload.create({
    collection: 'invoices',
    data: {
      customer: user.id,
      currency: 'EUR',
      status: 'open',
      pricesIncludeTax: true,
      items: [{ description, quantity: 1, unitAmount: plan.price, taxCategory: VAT_CATEGORY }],
      metadata: { plan: plan.slug },
    },
    overrideAccess: true,
  })
  const membershipBefore: MembershipBefore = {
    plan: relId(user.membershipPlan) ?? null,
    status: user.membershipStatus ?? 'none',
  }
  const payment = await createPayment(payload, {
    invoice,
    description,
    member: user,
    membershipPlan: plan.id,
    metadata: { membershipBefore },
  })
  return { redirectTo: paymentLink(payment) }
}
