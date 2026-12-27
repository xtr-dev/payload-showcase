import Link from 'next/link'

import {
  cancelMembershipAction,
  payMembershipInvoiceAction,
  resumeMembershipAction,
} from '@/components/membership/actions'
import { Alert, Badge, Button, Card, type BadgeTone } from '@/components/ui'
import { formatPrice, STUDIO_TIME_ZONE } from '@/lib/format'
import { membershipOf, SUBSCRIPTION_STATUS_LABELS } from '@/lib/membership'
import { getPayloadClient } from '@/lib/payload'
import type { Invoice, MembershipPlan, Price, Subscription, User } from '@/payload-types'

const TONE: Record<Subscription['status'], BadgeTone> = {
  incomplete: 'warning',
  trialing: 'glaze',
  active: 'success',
  past_due: 'danger',
  unpaid: 'danger',
  canceled: 'neutral',
}

const longDate = (iso: string | null | undefined) =>
  iso
    ? new Intl.DateTimeFormat('en-GB', {
        timeZone: STUDIO_TIME_ZONE,
        day: 'numeric',
        month: 'long',
        year: 'numeric',
      }).format(new Date(iso))
    : ''

/**
 * The member's studio membership (src/lib/membership.ts): its plan and status, when it renews
 * or ends, and what the member can do with it: cancel at the end of the month, keep it after
 * all, or pay the open invoice of a renewal that failed.
 */
export const MembershipSection = async ({ user }: { user: User }) => {
  const payload = await getPayloadClient()
  const membership = await membershipOf(payload, user.id)
  const price =
    membership && typeof membership.price === 'object' ? (membership.price as Price) : null
  const plan = price && typeof price.product === 'object' ? (price.product as MembershipPlan) : null
  const openInvoice =
    membership?.dunning?.invoice && typeof membership.dunning.invoice === 'object'
      ? (membership.dunning.invoice as Invoice)
      : null
  const status = membership?.status

  return (
    <Card
      as="section"
      tone="bisque"
      className="p-6"
      aria-labelledby="membership-heading"
      id="membership"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 id="membership-heading" className="text-2xl text-ink">
          Membership
        </h2>
        <Badge tone={status ? TONE[status] : 'neutral'}>
          {status ? SUBSCRIPTION_STATUS_LABELS[status] : 'No plan'}
        </Badge>
      </div>
      {!membership || !price ? (
        <p className="mt-3 text-ink-soft">
          Get open-studio time, clay and firings, and book wheel time for free.{' '}
          <Link href="/membership" className="font-semibold text-clay hover:underline">
            See plans
          </Link>
        </p>
      ) : (
        <>
          <p className="mt-3 text-ink-soft">
            <span className="font-semibold text-ink">{plan?.name ?? price.name}</span> ·{' '}
            {formatPrice(price.amount)}/month
          </p>
          {status === 'active' && !membership.cancelAtPeriodEnd && (
            <p className="mt-2 text-sm text-ink-soft">
              Renews on {longDate(membership.currentPeriodEnd)}.
            </p>
          )}
          {status === 'active' && membership.cancelAtPeriodEnd && (
            <p className="mt-2 text-sm text-ink-soft">
              Cancelled. Your membership runs until {longDate(membership.currentPeriodEnd)}, and
              nothing more will be charged.
            </p>
          )}
          {(status === 'past_due' || status === 'unpaid') && (
            <Alert tone="danger" title="Payment declined" className="mt-4">
              We could not take the payment for this month
              {openInvoice ? ` (${openInvoice.number}, ${formatPrice(openInvoice.amount)})` : ''}.
              {status === 'past_due' && membership.dunning?.nextAttemptAt
                ? ` We try again on ${longDate(membership.dunning.nextAttemptAt)}, or you can pay now with another card.`
                : ' Pay the open invoice to keep your membership.'}
            </Alert>
          )}
          {status === 'canceled' && (
            <p className="mt-2 text-sm text-ink-soft">
              Ended on {longDate(membership.endedAt ?? membership.canceledAt)}.{' '}
              <Link href="/membership" className="font-semibold text-clay hover:underline">
                Join again
              </Link>
            </p>
          )}
          <div className="mt-4 flex flex-wrap gap-2">
            {(status === 'past_due' || status === 'unpaid') && (
              <form action={payMembershipInvoiceAction}>
                <input type="hidden" name="subscription" value={membership.id} />
                <Button type="submit" size="sm">
                  Pay the open invoice
                </Button>
              </form>
            )}
            {(status === 'active' || status === 'trialing') && !membership.cancelAtPeriodEnd && (
              <form action={cancelMembershipAction}>
                <input type="hidden" name="subscription" value={membership.id} />
                <Button type="submit" size="sm" variant="outline">
                  Cancel at the end of the month
                </Button>
              </form>
            )}
            {status === 'active' && membership.cancelAtPeriodEnd && (
              <form action={resumeMembershipAction}>
                <input type="hidden" name="subscription" value={membership.id} />
                <Button type="submit" size="sm" variant="outline">
                  Keep my membership
                </Button>
              </form>
            )}
          </div>
        </>
      )}
    </Card>
  )
}
