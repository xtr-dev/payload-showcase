import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'

import { joinMembership } from '@/components/membership/actions'
import { Alert, Button, Card, Container } from '@/components/ui'
import { requireUser } from '@/lib/auth'
import { formatPrice } from '@/lib/format'
import { isEntitled, membershipOf } from '@/lib/membership'
import { getPayloadClient } from '@/lib/payload'

export const metadata: Metadata = { title: 'Join', robots: { index: false } }

export default async function JoinPage({ params }: { params: Promise<{ plan: string }> }) {
  const { plan: slug } = await params
  const user = await requireUser(`/membership/join/${slug}`)
  const payload = await getPayloadClient()
  const { docs } = await payload.find({
    collection: 'membership-plans',
    where: { slug: { equals: slug } },
    limit: 1,
    overrideAccess: false,
  })
  const plan = docs[0]
  if (!plan) notFound()

  const membership = await membershipOf(payload, user.id)
  const current = membership && isEntitled(membership.status) ? membership : null
  const currentPrice = current && typeof current.price === 'object' ? current.price : null
  const currentPlanId =
    currentPrice && typeof currentPrice.product === 'object'
      ? currentPrice.product?.id
      : currentPrice?.product
  // A member on this plan has nothing to pay for here: checkout would charge a month.
  const ownPlan = currentPlanId === plan.id
  // A dearer plan starts now and charges the rest of this month; a cheaper one waits.
  const upgrade = Boolean(currentPrice && plan.price > currentPrice.amount)

  return (
    <Container narrow className="py-14 lg:py-20">
      <Link href="/membership" className="text-sm font-medium text-clay hover:underline">
        ← All plans
      </Link>
      <h1 className="mt-4 text-4xl text-ink sm:text-5xl">Join the {plan.name} plan</h1>
      <Card className="mt-8 p-6 sm:p-8">
        <p className="font-display text-4xl font-semibold text-clay">
          {formatPrice(plan.price)}{' '}
          <span className="font-sans text-base font-normal text-ink-soft">per month</span>
        </p>
        <ul className="mt-4 list-disc space-y-1 pl-5 text-ink-soft">
          {plan.perks?.map((p) => (
            <li key={p.id ?? p.perk}>{p.perk}</li>
          ))}
        </ul>
        {ownPlan ? (
          <Alert tone="info" className="mt-6">
            This is your plan.{' '}
            {current?.cancelAtPeriodEnd
              ? 'You cancelled it; you can keep it from My studio.'
              : `It renews on ${
                  current?.currentPeriodEnd
                    ? new Date(current.currentPeriodEnd).toLocaleDateString('en-GB', {
                        dateStyle: 'long',
                      })
                    : 'its next date'
                }, so there is nothing to pay now.`}
          </Alert>
        ) : (
          <>
            {current && (
              <Alert tone="info" className="mt-6">
                {upgrade
                  ? 'You already have a membership. The new plan starts today, and the difference for the rest of this month is charged to the card you pay your membership with.'
                  : 'You already have a membership. The new plan starts at your next renewal, and you keep your current plan until then.'}
              </Alert>
            )}
            <form action={joinMembership} className="mt-8">
              <input type="hidden" name="plan" value={plan.slug} />
              <Button type="submit" size="lg" className="w-full">
                {current ? 'Switch plan' : 'Continue to payment'}
              </Button>
            </form>
          </>
        )}
      </Card>
    </Container>
  )
}
