import {
  billingPlugin,
  refundPayment,
  testProvider,
  type CustomerInfoExtractor,
  type PaymentProvider,
} from '@xtr-dev/payload-billing'
import { mollieProvider } from '@xtr-dev/payload-billing/mollie'
import { defineInvoicePdf } from '@xtr-dev/payload-billing/pdf'
import { stripeProvider } from '@xtr-dev/payload-billing/stripe'
import { claimUpdate, deferUntilCommitted } from '@xtr-dev/payload-tx'
import type {
  Access,
  CollectionAfterChangeHook,
  CollectionConfig,
  Endpoint,
  JobsConfig,
  PayloadRequest,
  Plugin,
  TaskConfig,
} from 'payload'

import { getUser, isAdmin, isAdminField, isAdminUser, isViewerUser } from '@/access'
import { perms } from '@/permissions'
import type { MembershipBefore } from '@/lib/checkout'
import { UNPAID_BOOKING_MINUTES } from '@/lib/bookingHold'
import { STUDIO_TIME_ZONE } from '@/lib/format'
import { releaseUnpaidBookings } from '@/lib/unpaidBookings'
import type { Booking, Payment, User } from '@/payload-types'

import { addFields, extendCollection } from './utils'

/**
 * @xtr-dev/payload-billing
 *
 * Checkout for workshop bookings and memberships, with payments, invoices and refunds.
 *
 * - Providers: the plugin's local test provider is always on (it needs no keys, so the demo,
 *   the tests and CI work out of the box). Mollie and Stripe are added when their keys are set.
 *   Checkout uses Mollie when `MOLLIE_API_KEY` is set and the test provider otherwise; see
 *   `checkoutProvider` below for why Stripe is registered but not used for checkout.
 * - Customers sign up in the same `users` collection as staff, so the plugin's default read
 *   access ("anyone in the admin user collection") would let every member read every payment.
 *   Access is therefore set explicitly: members read only their own payments, invoices and
 *   refunds, and only admins write through the API. The site's own checkout code writes with the
 *   Local API and needs no write access.
 * - Invoices are numbered in one series per calendar year (`INV-2026-0001`), with the year read
 *   in the studio's time zone. Every price on the site includes 21% VAT: each invoice line names
 *   the `standard` tax category and the invoice has `pricesIncludeTax`, so the plugin works out
 *   the VAT in the total and keeps it per rate.
 * - Invoices render as PDFs (`GET /api/invoices/:id/pdf`, for whoever may read the invoice). The
 *   studio is fictional and has no address, so the seller block is the studio's name only.
 * - Payments get `member`, `booking` and `membershipPlan` relationships. A payment's status
 *   changes drive the booking (`pending → paid → refunded`, which also frees the seat through
 *   the Bookings hooks) and the member's membership (`pending → active → cancelled`; a
 *   declined or cancelled payment voids its invoice and takes the member out of `pending`).
 * - A booking left unpaid for UNPAID_BOOKING_MINUTES is cancelled, and its seat freed, by the
 *   `ReleaseUnpaidBookingsStepTask` below, a step of the "Release unpaid orders" workflow. A
 *   payment that arrives for a booking that is cancelled by then is refunded.
 */

const env = {
  stripeSecretKey: process.env.STRIPE_SECRET_KEY,
  stripeWebhookSecret: process.env.STRIPE_WEBHOOK_SECRET,
  mollieApiKey: process.env.MOLLIE_API_KEY,
}

/**
 * The provider every new checkout payment uses. Mollie when configured: it is a redirect flow,
 * which is what the booking pages do. Stripe's provider in this plugin creates a PaymentIntent
 * that needs a Stripe.js payment form on the site, which the showcase does not ship, so Stripe
 * only records payments that reach its webhook.
 */
export const checkoutProvider = (): 'mollie' | 'test' => (env.mollieApiKey ? 'mollie' : 'test')

/** Every provider that is configured, in the order the admin shows them. */
const providers: Array<PaymentProvider | undefined> = [
  testProvider({
    enabled: true,
    // The deployed demo runs under `next start`, which sets NODE_ENV=production, and since
    // billing 0.10.0 the test provider refuses to work there unless this is set: its endpoints
    // settle a payment for anyone who has the payment's checkout URL, without authentication.
    // That is what a public demo is for. Every visitor pays with simulated money, no real
    // payment is taken through this provider, and the data is reseeded. A site that charges
    // real money must leave this off.
    allowInProduction: true,
    // Payment URLs are built from PAYLOAD_SERVER_URL / NEXT_PUBLIC_SERVER_URL; checkout turns
    // them into site-relative links, so the test checkout also works on other ports (e2e).
    testModeIndicators: { showWarningBanners: true, showTestBadges: true, consoleWarnings: false },
  }),
  env.mollieApiKey ? mollieProvider({ apiKey: env.mollieApiKey }) : undefined,
  env.stripeSecretKey
    ? stripeProvider({ secretKey: env.stripeSecretKey, webhookSecret: env.stripeWebhookSecret })
    : undefined,
]

const relId = (value: unknown): number | undefined => {
  if (value && typeof value === 'object' && 'id' in value) return (value as { id: number }).id
  return typeof value === 'number' ? value : undefined
}

/** Admins read everything; members only documents whose `field` points at themselves. */
const ownOrAdmin =
  (field: string): Access =>
  ({ req }) => {
    const user = getUser(req)
    if (!user) return false
    if (isAdminUser(user)) return true
    return { [field]: { equals: user.id } }
  }

const writeAccess = { create: isAdmin, update: isAdmin, delete: isAdmin }

/**
 * Who may open Billing's upgrade steps page (`/admin/billing-upgrade-steps`), see its notice on
 * the dashboard and call its endpoints. The plugin asks one function for seeing and for running.
 *
 * The admin sees the steps and runs them. The read-only viewer sees the list too: it holds no
 * visitor's data, only which steps the plugin knows and when each last ran. The viewer never
 * runs one: `closeForViewer` (src/access/viewer.ts) refuses it the run endpoint, which is what
 * the page's Run button calls.
 */
const mayViewUpgradeSteps = ({ req }: { req: PayloadRequest }): boolean => {
  const user = getUser(req)
  return isAdminUser(user) || isViewerUser(user)
}

/**
 * The tax category of every invoice line on the site: 21% VAT. Prices on the site include VAT,
 * so every invoice the site creates also sets `pricesIncludeTax: true`.
 */
export const VAT_CATEGORY = 'standard'

/** Set `context.skipBillingSync` on a payment write to leave bookings and memberships alone. */
export const SKIP_BILLING_SYNC = 'skipBillingSync'

const addMonths = (date: Date, months: number): Date => {
  const next = new Date(date)
  next.setMonth(next.getMonth() + months)
  return next
}

/**
 * The membership the member had when the checkout for this payment began, as
 * `beginMembershipCheckout` (src/lib/checkout.ts) stored it in the payment's metadata. A payment
 * without it (made before the site stored this) gives "no membership".
 */
const membershipBefore = (payment: Payment): MembershipBefore => {
  const stored = (payment.metadata as { membershipBefore?: Partial<MembershipBefore> } | null)
    ?.membershipBefore
  const statuses: MembershipBefore['status'][] = ['none', 'pending', 'active', 'cancelled']
  return {
    plan: typeof stored?.plan === 'number' ? stored.plan : null,
    status: statuses.find((status) => status === stored?.status) ?? 'none',
  }
}

/**
 * Refunds a payment that arrived for a booking that was already cancelled, like the ecommerce
 * plugin does for a cancelled shop order. `refundPayment` must not run inside an open
 * transaction (it commits a reservation before it calls the provider), so on a database with
 * transactions it waits until the request has committed. This site's SQLite database has none,
 * and there it runs at once. The idempotency key makes a provider that reports the payment twice
 * get the same refund.
 */
const refundLatePayment = async (
  req: PayloadRequest,
  paymentId: number,
  description: string,
): Promise<void> => {
  req.payload.logger.warn(`Payment ${paymentId} arrived for a cancelled booking; refunding it`)
  const work = async () => {
    try {
      await refundPayment(req.payload, {
        paymentId,
        reason: 'other',
        description,
        idempotencyKey: `late-payment-${paymentId}`,
      })
    } catch (error) {
      req.payload.logger.error({ err: error, msg: `Refund of late payment ${paymentId} failed` })
    }
  }
  const deferral = await deferUntilCommitted(req.payload, req, work)
  if (deferral.status === 'no-transaction') await work()
}

/**
 * Applies a payment's status change to what it paid for. Runs inside the request that changed
 * the payment (test provider callback, provider webhook, refund), so the booking update and the
 * seat release share its transaction.
 */
const syncPurchase: CollectionAfterChangeHook<Payment> = async ({
  doc,
  previousDoc,
  operation,
  req,
  context,
}) => {
  if (context[SKIP_BILLING_SYNC]) return doc
  const before = operation === 'create' ? null : previousDoc?.status
  if (before === doc.status) return doc

  const bookingId = relId(doc.booking)
  if (bookingId) {
    const booking = await req.payload.findByID({
      collection: 'bookings',
      id: bookingId,
      depth: 0,
      req,
    })
    let next: Booking['status'] | undefined
    let cancelled = booking.status === 'cancelled'
    if (doc.status === 'succeeded' && booking.status === 'pending') {
      // Claim the booking before marking it paid: the release of unpaid bookings may be
      // cancelling it at this moment (src/lib/unpaidBookings.ts explains both sides).
      const claimed = await claimUpdate(req.payload, {
        collection: 'bookings',
        id: bookingId,
        onlyIf: { status: 'pending' },
        set: { status: 'pending' },
        req,
      })
      if (claimed) next = 'paid'
      else {
        const now = await req.payload.findByID({
          collection: 'bookings',
          id: bookingId,
          depth: 0,
          req,
        })
        cancelled = now.status === 'cancelled'
      }
    }
    if (doc.status === 'succeeded' && cancelled) {
      // The booking was cancelled before this payment arrived (left unpaid for too long, or
      // cancelled by the studio), and its seat may be someone else's by now. The booking stays
      // cancelled and the money goes back.
      await refundLatePayment(
        req,
        doc.id,
        `Booking ${booking.reference} was cancelled before its payment arrived`,
      )
    }
    // A partial refund (e.g. a goodwill discount) keeps the seat; a full refund gives it back.
    if (doc.status === 'refunded' && booking.status === 'paid') next = 'refunded'
    if (next) {
      await req.payload.update({
        collection: 'bookings',
        id: bookingId,
        data: { status: next, payment: doc.id },
        req,
      })
    }
  }

  const planId = relId(doc.membershipPlan)
  const memberId = relId(doc.member)
  if (planId && memberId) {
    const invoiceId = relId(doc.invoice)
    const invoice = invoiceId
      ? await req.payload.findByID({
          collection: 'invoices',
          id: invoiceId,
          depth: 0,
          disableErrors: true,
          req,
        })
      : null
    if (doc.status === 'failed' || doc.status === 'canceled') {
      // Nobody will pay this invoice any more: trying again is a new checkout with a new invoice.
      if (invoice?.status === 'open') {
        await req.payload.update({
          collection: 'invoices',
          id: invoice.id,
          data: { status: 'void' },
          req,
        })
      }
      // Checkout made the member `pending` on this plan. They go back to what they were when
      // it began, unless something else changed the membership since (a later checkout that is
      // still open, a payment that went through, an admin).
      const member = await req.payload.findByID({
        collection: 'users',
        id: memberId,
        depth: 0,
        req,
      })
      if (member.membershipStatus === 'pending' && relId(member.membershipPlan) === planId) {
        const before = membershipBefore(doc)
        await req.payload.update({
          collection: 'users',
          id: memberId,
          data: { membershipPlan: before.plan, membershipStatus: before.status },
          req,
        })
      }
    } else if (doc.status === 'succeeded' && invoice?.status === 'void') {
      // The payment was declined or cancelled, its invoice was voided, and now it is paid after
      // all: the provider's page was still open, or the provider reported late. The member was
      // told that nothing was charged and may have joined with a new payment since, so this one
      // starts no membership and the money goes back. Like the refund of a late shop payment
      // (`syncOrder` in src/plugins/ecommerce.ts), this runs in the hook because the SQLite
      // adapter has no open transaction here; a database with transactions would have to start
      // the refund after the request commits.
      req.payload.logger.warn(
        `Membership payment ${doc.id} was paid after it had failed; refunding it`,
      )
      await refundPayment(req.payload, {
        paymentId: doc.id,
        reason: 'other',
        description: 'Paid after the payment had been declined or cancelled',
        idempotencyKey: `late-payment-${doc.id}`,
      })
    } else if (doc.status === 'succeeded') {
      // A member who switches plans while a paid month is still running keeps that time: the
      // new month starts where the paid one ends instead of today.
      const member = await req.payload.findByID({
        collection: 'users',
        id: memberId,
        depth: 0,
        req,
      })
      const paidUntil =
        member.membershipStatus === 'active' && member.membershipRenewsAt
          ? new Date(member.membershipRenewsAt)
          : null
      const start = paidUntil && paidUntil.getTime() > Date.now() ? paidUntil : new Date()
      await req.payload.update({
        collection: 'users',
        id: memberId,
        data: {
          membershipPlan: planId,
          membershipStatus: 'active',
          membershipRenewsAt: addMonths(start, 1).toISOString(),
        },
        req,
      })
    } else if (doc.status === 'refunded') {
      const member = await req.payload.findByID({
        collection: 'users',
        id: memberId,
        depth: 0,
        req,
      })
      if (relId(member.membershipPlan) === planId && member.membershipStatus === 'active') {
        await req.payload.update({
          collection: 'users',
          id: memberId,
          data: { membershipStatus: 'cancelled', membershipRenewsAt: null },
          req,
        })
      }
    }
  }
  return doc
}

const extendPayments = (collection: CollectionConfig): CollectionConfig => ({
  ...collection,
  admin: {
    ...collection.admin,
    defaultColumns: ['description', 'member', 'provider', 'status', 'amount', 'createdAt'],
    useAsTitle: 'description',
  },
  fields: [
    ...collection.fields,
    {
      name: 'member',
      type: 'relationship',
      relationTo: 'users',
      index: true,
      admin: { position: 'sidebar', description: 'The member who pays.' },
    },
    {
      name: 'booking',
      type: 'relationship',
      relationTo: 'bookings',
      index: true,
      admin: { position: 'sidebar', description: 'The workshop booking this payment is for.' },
    },
    {
      name: 'membershipPlan',
      type: 'relationship',
      relationTo: 'membership-plans',
      admin: { position: 'sidebar', description: 'The membership this payment is for.' },
    },
  ],
  hooks: {
    ...collection.hooks,
    afterChange: [...(collection.hooks?.afterChange ?? []), syncPurchase],
  },
})

/**
 * The customer snapshot of an invoice: the member's name and email as they are when the invoice
 * is created (or handed to another member), so an invoice stays correct as a record after the
 * member changes either. The plugin calls this for every invoice that has a `customer`; a guest's
 * shop invoice has none and carries the name and email given at checkout instead.
 */
const customerInfoExtractor: CustomerInfoExtractor = (customer: User) => ({
  name: customer.name,
  email: customer.email,
})

/**
 * `POST /api/bookings/:id/refund` (admins only): refunds the booking's payment in full through
 * its provider. The payment then becomes `refunded`, which marks the booking refunded and gives
 * its seat back. Used by the "Refund booking" button in the booking's admin sidebar.
 */
const refundBookingEndpoint: Endpoint = {
  path: '/:id/refund',
  method: 'post',
  handler: async (req) => {
    if (!isAdminUser(getUser(req))) {
      return Response.json({ error: 'Only admins can refund bookings.' }, { status: 403 })
    }
    const id = Number(req.routeParams?.id)
    const booking = await req.payload
      .findByID({ collection: 'bookings', id, depth: 0 })
      .catch(() => null)
    if (!booking) return Response.json({ error: 'Booking not found.' }, { status: 404 })

    const { docs } = await req.payload.find({
      collection: 'payments',
      where: {
        and: [{ booking: { equals: id } }, { status: { in: ['succeeded', 'partially_refunded'] } }],
      },
      sort: '-createdAt',
      limit: 1,
      depth: 0,
    })
    const payment = docs[0]
    if (!payment) {
      return Response.json({ error: 'This booking has no paid payment.' }, { status: 409 })
    }
    try {
      const refund = await refundPayment(req.payload, {
        paymentId: payment.id,
        reason: 'requested_by_customer',
        description: `Refund for booking ${booking.reference}`,
        // One refund per booking payment: a double click returns the same refund.
        idempotencyKey: `booking-${booking.id}-payment-${payment.id}`,
      })
      const after = await req.payload.findByID({ collection: 'bookings', id, depth: 0 })
      return Response.json({
        refund: { id: refund.id, status: refund.status, failureReason: refund.failureReason },
        booking: { status: after.status },
      })
    } catch (error) {
      return Response.json(
        { error: error instanceof Error ? error.message : 'Refund failed.' },
        { status: 400 },
      )
    }
  },
}

/** Jobs queue of the plugin's refund tasks (see `refundJobs` below). */
const BILLING_QUEUE = 'billing'

/**
 * Runs the billing queue every minute, without dropping other plugins' crons. The plugin's
 * `refundJobs` registers the tasks (sending one admin-created refund, and the refund sweep on its
 * own schedule); the host has to run their queue.
 */
const billingJobs: Plugin = (config) => {
  const jobs: JobsConfig = config.jobs ?? {}
  const autoRun = jobs.autoRun
  const ours = [{ cron: '* * * * *', queue: BILLING_QUEUE }]
  const otherShouldAutoRun = jobs.shouldAutoRun
  return {
    ...config,
    jobs: {
      ...jobs,
      autoRun:
        typeof autoRun === 'function'
          ? async (payload) => [...(await autoRun(payload)), ...ours]
          : [...(autoRun ?? []), ...ours],
      // Tests set DISABLE_JOBS_AUTORUN so no cron fires while they run.
      shouldAutoRun: async (payload) =>
        process.env.DISABLE_JOBS_AUTORUN !== 'true' &&
        (otherShouldAutoRun ? await otherShouldAutoRun(payload) : true),
    },
  }
}

/**
 * A custom payload-automation step: releases workshop bookings that have waited longer than
 * `olderThanMinutes` for their payment (see `releaseUnpaidBookings` in
 * src/lib/unpaidBookings.ts). The "Release unpaid orders" workflow in src/seed/automation.ts runs
 * it every minute; src/plugins/automation.ts registers it next to the plugin's built-in steps.
 * Like the order step, its output holds references only, no member data.
 */
export const RELEASE_UNPAID_BOOKINGS_STEP = 'release-unpaid-bookings' as const

export const ReleaseUnpaidBookingsStepTask: TaskConfig<typeof RELEASE_UNPAID_BOOKINGS_STEP> = {
  slug: RELEASE_UNPAID_BOOKINGS_STEP,
  inputSchema: [
    {
      name: 'olderThanMinutes',
      type: 'number',
      min: 1,
      admin: { description: 'Release pending bookings made more than this many minutes ago.' },
    },
  ],
  outputSchema: [
    { name: 'cancelled', type: 'number' },
    { name: 'references', type: 'json' },
  ],
  handler: async ({ input, req }) => {
    const minutes = Number(input?.olderThanMinutes)
    const references = await releaseUnpaidBookings(req.payload, {
      olderThanMinutes: Number.isFinite(minutes) && minutes >= 1 ? minutes : UNPAID_BOOKING_MINUTES,
    })
    return { output: { cancelled: references.length, references }, state: 'succeeded' }
  },
}

export const billing: Plugin[] = [
  billingPlugin({
    providers,
    customerRelationSlug: 'users',
    customerInfoExtractor,
    invoiceNumbers: { timeZone: STUDIO_TIME_ZONE },
    tax: {
      categories: { [VAT_CATEGORY]: { rate: 21, label: 'VAT 21%' } },
    },
    invoicePdf: defineInvoicePdf({
      // The studio's name as the site settings give it. The studio is fictional, so the site
      // prints no address, phone number or email for it, on an invoice either.
      seller: async ({ payload, req }) => {
        const settings = await payload.findGlobal({ slug: 'site-settings', depth: 0, req })
        return { name: settings.siteName || 'Kiln & Co.' }
      },
      locale: 'en-IE',
      colors: { accent: '#a8461f', text: '#2b1f18', muted: '#5b4637', line: '#d8c4a8' },
      footer:
        'Kiln & Co. is a fictional studio. This invoice comes from a demo site, and no money was charged.',
    }),
    // Refunds created by hand (Billing → Refunds → Create) are only reservations; with this the
    // plugin queues a job that sends each one to the provider, plus a sweep every five minutes for
    // refunds left pending or still processing at the provider.
    refundJobs: { queue: BILLING_QUEUE },
    collections: {
      // Staff who hold `payments:read` or `refunds:read` (the Shop role) read all of them, next
      // to the member who reads their own.
      payments: {
        access: {
          read: perms.anyOf(ownOrAdmin('member'), perms.can('payments:read')),
          ...writeAccess,
        },
        extend: extendPayments,
      },
      invoices: { access: { read: ownOrAdmin('customer'), ...writeAccess } },
      refunds: {
        access: {
          read: perms.anyOf(ownOrAdmin('payment.member'), perms.can('refunds:read')),
          ...writeAccess,
        },
      },
    },
    upgradeSteps: { access: mayViewUpgradeSteps },
    hooks: {
      onRefundFailed: ({ refund, payload }) => {
        payload.logger.warn(`Refund ${refund.id} failed: ${refund.failureReason ?? 'unknown'}`)
      },
    },
  }),
  addFields('bookings', [
    {
      name: 'payment',
      type: 'relationship',
      relationTo: 'payments',
      access: { create: isAdminField, update: isAdminField },
      admin: {
        position: 'sidebar',
        readOnly: true,
        description: 'The latest payment for this booking (set by checkout).',
      },
    },
    {
      name: 'refundBooking',
      type: 'ui',
      admin: {
        position: 'sidebar',
        components: { Field: '@/components/billing/RefundBookingButton#RefundBookingButton' },
      },
    },
  ]),
  extendCollection('bookings', (collection) => ({
    ...collection,
    endpoints: [...(collection.endpoints || []), refundBookingEndpoint],
  })),
  billingJobs,
]
