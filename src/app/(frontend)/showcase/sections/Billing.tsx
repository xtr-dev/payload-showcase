import Link from 'next/link'

import { Badge, ButtonLink, Card } from '@/components/ui'
import { UNPAID_BOOKING_MINUTES } from '@/lib/bookingHold'
import { formatPrice } from '@/lib/format'
import { getPayloadClient } from '@/lib/payload'
import { checkoutProvider } from '@/plugins/billing'

import { getAudience } from '../audience'
import { ShowcaseSection, WiringNotes, WiringSteps } from '../ShowcaseSection'

const linkClass = 'font-semibold text-clay underline-offset-4 hover:underline'

const STEPS = [
  [
    'Reserve',
    `Booking a seat creates a pending booking that holds the seat for ${UNPAID_BOOKING_MINUTES} minutes. A booking that is not paid by then is cancelled, and the seat goes back on sale.`,
  ],
  [
    'Pay',
    'Checkout creates an open invoice and a payment. The plugin asks the provider for a checkout page and the visitor goes there.',
  ],
  [
    'Return',
    'The provider sends the visitor back to /checkout/return with a token that identifies the payment. The page waits until the provider reports the result.',
  ],
  [
    'Confirm',
    'The payment turns succeeded and the invoice paid. A hook on payments marks the booking paid, or activates the membership.',
  ],
  [
    'Refund',
    'An admin refunds the booking from its admin page. The payment becomes refunded, the booking too, and the seat goes back on sale.',
  ],
] as const

/** Live totals across the demo, without any personal data. */
const getTotals = async () => {
  const payload = await getPayloadClient()
  const count = (collection: 'payments' | 'invoices' | 'refunds', status: string) =>
    payload
      .count({ collection, where: { status: { equals: status } }, overrideAccess: true })
      .then((r) => r.totalDocs)
  const [paid, refunded, partly, invoicesPaid, refunds] = await Promise.all([
    count('payments', 'succeeded'),
    count('payments', 'refunded'),
    count('payments', 'partially_refunded'),
    count('invoices', 'paid'),
    payload.find({
      collection: 'refunds',
      where: { status: { equals: 'succeeded' } },
      limit: 0,
      pagination: false,
      depth: 0,
      overrideAccess: true,
      select: { amount: true },
    }),
  ])
  return {
    payments: paid + refunded + partly,
    invoicesPaid,
    refunded: refunds.docs.reduce((sum, r) => sum + (r.amount ?? 0), 0),
  }
}

/** Showcase for @xtr-dev/payload-billing: live totals and the way into a test checkout. */
export const BillingShowcase = async () => {
  const [totals, { audience }] = await Promise.all([getTotals().catch(() => null), getAudience()])
  const provider = checkoutProvider()
  return (
    <ShowcaseSection
      id="billing"
      title="How bookings, memberships and shop orders are paid"
      summary={
        <>
          Every workshop seat, membership and shop order goes through a checkout. Payload keeps the
          payments, invoices and refunds.{' '}
          {provider === 'test'
            ? 'Checkout runs on the plugin’s test provider, which simulates the payment, so no money moves.'
            : 'Checkout goes through Mollie.'}
        </>
      }
      audience={
        audience === 'visitor' ? (
          <>
            Booking needs an account.{' '}
            <Link href="/login?next=%2Faccount" className={linkClass}>
              Sign in as Mara Visser
            </Link>{' '}
            (mara@kiln.test) for a payment history with a partial refund.
          </>
        ) : audience === 'member' ? (
          <>
            Your payments and invoices are in{' '}
            <Link href="/account" className={linkClass}>
              My studio
            </Link>
            .
          </>
        ) : audience === 'admin' ? (
          <>
            Open a paid booking in the{' '}
            <Link href="/admin/collections/bookings" className={linkClass}>
              admin panel
            </Link>{' '}
            to refund it.
          </>
        ) : (
          <>
            This account is read-only and cannot book. The seeded{' '}
            <Link href="/admin/collections/payments" className={linkClass}>
              payments
            </Link>
            , invoices and refunds are in the admin panel.
          </>
        )
      }
      tryIt={[
        ['Workshop booking', '/workshops'],
        ['Membership', '/membership'],
        ['Shop', '/shop'],
        ['My studio', '/account'],
      ]}
      tone="paper"
      wiring={
        <>
          <WiringSteps title="One booking, step by step" steps={STEPS} />
          <WiringNotes
            notes={[
              'With MOLLIE_API_KEY set, checkout goes through Mollie instead of the test provider.',
              'A Stripe key registers the Stripe provider and its webhook. Checkout does not use Stripe, because that needs a Stripe.js payment form, which this demo does not have.',
              'A shop invoice lists the items at their normal prices. A discount code appears as the invoice’s discount.',
              'A guest’s invoice carries the name and email they gave at checkout. A member’s invoice takes both from their account.',
              'Members see only their own payments and invoices.',
              'Invoices are numbered one after another per year (INV-2026-0001). Prices include 21% VAT, and the plugin works out the VAT in each invoice from them.',
              'An invoice in My studio has a PDF download. The plugin renders it for whoever may read the invoice.',
              'A new version of the plugin can ask for a one-off change to stored data. Its admin page lists these upgrade steps with their status, and only the admin may run one.',
            ]}
          />
        </>
      }
    >
      <Card
        as="section"
        className="p-6 sm:p-8"
        data-testid="billing-showcase"
        aria-labelledby="billing-demo-heading"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 id="billing-demo-heading" className="text-2xl text-ink">
            Pay for a booking
          </h3>
          <Badge tone="glaze">Checkout: {provider === 'test' ? 'test provider' : 'Mollie'}</Badge>
        </div>
        <p className="mt-3 text-ink-soft">
          {provider === 'test'
            ? 'Book a workshop seat and you land on the test provider’s checkout page, where you pick a payment method and an outcome: paid, declined, cancelled and more.'
            : 'Book a workshop seat and you land on Mollie’s checkout page.'}
        </p>
        <div className="mt-5 flex flex-wrap gap-3">
          <ButtonLink href="/workshops" size="sm">
            Book a workshop
          </ButtonLink>
          <ButtonLink href="/account" size="sm" variant="outline">
            See payments in My studio
          </ButtonLink>
        </div>

        {totals && (
          <dl className="mt-8 grid grid-cols-3 gap-4 border-t border-line pt-6 text-center">
            <div>
              <dt className="text-sm text-ink-soft">Payments taken</dt>
              <dd className="font-display text-2xl font-semibold text-ink sm:text-3xl">
                {totals.payments}
              </dd>
            </div>
            <div>
              <dt className="text-sm text-ink-soft">Invoices paid</dt>
              <dd className="font-display text-2xl font-semibold text-ink sm:text-3xl">
                {totals.invoicesPaid}
              </dd>
            </div>
            <div>
              <dt className="text-sm text-ink-soft">Refunded</dt>
              <dd className="font-display text-2xl font-semibold text-ink sm:text-3xl">
                {formatPrice(totals.refunded)}
              </dd>
            </div>
          </dl>
        )}
      </Card>
    </ShowcaseSection>
  )
}
