import {
  cancelSubscription,
  changeSubscriptionPlan,
  createSubscription,
  payOpenInvoice,
  resumeSubscription,
} from '@xtr-dev/payload-subscriptions'
import type { Payload, PayloadRequest } from 'payload'

import { checkoutProvider } from '@/plugins/billing'
import type { MembershipPlan, Price, Subscription, User } from '@/payload-types'

import { MEMBERSHIP_TEMPLATE_SLUGS, sendMembershipEmail } from './mailing'
import { siteOrigin } from './siteOrigin'

/**
 * Studio memberships, built on @xtr-dev/payload-subscriptions (configured in
 * src/plugins/subscriptions.ts).
 *
 * A membership is a subscription to the monthly price of a membership plan. The plugin's
 * functions check nothing about the user, so every function here that acts for a member takes
 * the member and checks that the subscription is theirs first.
 */

const relId = (value: unknown): number | undefined => {
  if (value && typeof value === 'object' && 'id' in value) return (value as { id: number }).id
  return typeof value === 'number' ? value : undefined
}

/** The statuses in which a subscription gives its member the studio, as the plugin counts. */
const ENTITLED: ReadonlyArray<Subscription['status']> = ['trialing', 'active', 'past_due']

export const isEntitled = (status: Subscription['status'] | null | undefined): boolean =>
  Boolean(status && ENTITLED.includes(status))

/** How the site names each status of a subscription. */
export const SUBSCRIPTION_STATUS_LABELS: Record<Subscription['status'], string> = {
  incomplete: 'Waiting for the first payment',
  trialing: 'Trial',
  active: 'Active',
  past_due: 'Payment failed',
  unpaid: 'Unpaid',
  canceled: 'Cancelled',
}

/** Where the provider sends the member after paying, as for bookings (src/lib/checkout.ts). */
const RETURN_PATH = '/checkout/return?t={returnToken}'

const redirectUrl = (): string =>
  checkoutProvider() === 'test' ? RETURN_PATH : `${siteOrigin()}${RETURN_PATH}`

/** The active monthly price of a plan. The seed gives each plan one. */
export const priceForPlan = async (
  payload: Payload,
  planId: number,
  req?: PayloadRequest,
): Promise<Price | null> => {
  const { docs } = await payload.find({
    collection: 'prices',
    where: { and: [{ product: { equals: planId } }, { active: { equals: true } }] },
    sort: '-createdAt',
    depth: 0,
    limit: 1,
    overrideAccess: true,
    req,
  })
  return docs[0] ?? null
}

/** The membership plan a subscription's price belongs to. */
export const planOf = async (
  payload: Payload,
  subscription: Pick<Subscription, 'price'>,
  req?: PayloadRequest,
): Promise<MembershipPlan | null> => {
  const price =
    typeof subscription.price === 'object'
      ? subscription.price
      : await payload.findByID({
          collection: 'prices',
          id: subscription.price,
          depth: 0,
          overrideAccess: true,
          req,
        })
  const planId = relId(price.product)
  if (!planId) return null
  return payload
    .findByID({ collection: 'membership-plans', id: planId, depth: 0, overrideAccess: true, req })
    .catch(() => null)
}

/**
 * The member's membership: the newest subscription that is not over, or else the newest one
 * that ended.
 * Read with full access; pass only the signed-in user's id.
 */
export const membershipOf = async (
  payload: Payload,
  userId: number,
): Promise<Subscription | null> => {
  const { docs } = await payload.find({
    collection: 'subscriptions',
    where: { customer: { equals: userId } },
    sort: '-createdAt',
    // The price, its plan and the open invoice, for the account page.
    depth: 2,
    limit: 20,
    overrideAccess: true,
  })
  // A subscription whose first payment never went through was no membership: it has no saved
  // payment method, and the member was told so on the payment page.
  const started = docs.filter(
    (s) =>
      s.status !== 'incomplete' &&
      Boolean((s.providerIds as { mandateId?: string } | null | undefined)?.mandateId),
  )
  return started.find((s) => s.status !== 'canceled') ?? started[0] ?? null
}

/** Reads a subscription and refuses when it is not the member's. */
const ownSubscription = async (
  payload: Payload,
  user: User,
  subscriptionId: number,
): Promise<Subscription> => {
  const subscription = await payload.findByID({
    collection: 'subscriptions',
    id: subscriptionId,
    depth: 0,
    overrideAccess: true,
  })
  if (relId(subscription.customer) !== user.id) {
    throw new Error('This membership belongs to another account.')
  }
  return subscription
}

/**
 * Starts a membership of `plan` for the member, or moves their current membership to it.
 * Returns where to send the member: the payment page, or the account page when nothing has
 * to be paid now.
 *
 * - Without a current membership: a new subscription, whose first payment saves the payment
 *   method for the monthly renewals.
 * - With one: the plugin's plan change. A dearer plan starts now, and the difference for the
 *   rest of the month is charged to the saved payment method; a cheaper plan starts at the
 *   next renewal.
 */
export const joinPlan = async (
  payload: Payload,
  { plan, user }: { plan: MembershipPlan; user: User },
): Promise<{ redirectTo: string }> => {
  const price = await priceForPlan(payload, plan.id)
  if (!price) throw new Error(`The ${plan.name} plan cannot be joined at the moment.`)

  const current = await membershipOf(payload, user.id)
  if (current && isEntitled(current.status)) {
    if (relId(current.price) === price.id) return { redirectTo: `/membership/join/${plan.slug}` }
    const result = await changeSubscriptionPlan(payload, current.id, {
      price: price.id,
      redirectUrl: redirectUrl(),
    })
    if (result.checkoutUrl) return { redirectTo: paymentPath(result.checkoutUrl) }
    return { redirectTo: `/account?membership=${result.applied ? 'changed' : 'change-scheduled'}` }
  }

  const { checkoutUrl } = await createSubscription(payload, {
    price: price.id,
    provider: checkoutProvider(),
    customer: user.id,
    customerInfo: { name: user.name, email: user.email },
    redirectUrl: redirectUrl(),
  })
  return { redirectTo: checkoutUrl ? paymentPath(checkoutUrl) : '/account?membership=pending' }
}

/**
 * The test provider's checkout page is served by this site, so its absolute URL is reduced to a
 * path that works on whatever host served the request (as `paymentLink` in src/lib/checkout.ts).
 */
const paymentPath = (checkoutUrl: string): string => {
  if (checkoutProvider() !== 'test') return checkoutUrl
  const url = new URL(checkoutUrl, 'http://localhost')
  return `${url.pathname}${url.search}`
}

/** Cancels the member's membership at the end of the month that is paid. */
export const cancelMembership = async (
  payload: Payload,
  { user, subscriptionId }: { user: User; subscriptionId: number },
): Promise<void> => {
  const subscription = await ownSubscription(payload, user, subscriptionId)
  await cancelSubscription(payload, subscription.id, { at: 'periodEnd' })
}

/** Withdraws a cancellation that has not taken effect yet. */
export const resumeMembership = async (
  payload: Payload,
  { user, subscriptionId }: { user: User; subscriptionId: number },
): Promise<void> => {
  const subscription = await ownSubscription(payload, user, subscriptionId)
  await resumeSubscription(payload, subscription.id)
}

/**
 * Starts a payment of the open invoice of a membership whose renewal failed, and returns the
 * page where the member pays it. The payment method used there is saved for later renewals.
 *
 * With the test provider, a seeded membership asks for failed renewals in its metadata
 * (`testRenewalOutcome`), so the demo shows a failed payment. Paying the invoice by hand stands
 * for entering another card, so that request is removed and the next renewal succeeds.
 */
export const payMembershipInvoice = async (
  payload: Payload,
  { user, subscriptionId }: { user: User; subscriptionId: number },
): Promise<{ redirectTo: string }> => {
  const subscription = await ownSubscription(payload, user, subscriptionId)
  const metadata = (subscription.metadata ?? {}) as Record<string, unknown>
  if ('testRenewalOutcome' in metadata) {
    const { testRenewalOutcome: _dropped, ...rest } = metadata
    await payload.update({
      collection: 'subscriptions',
      id: subscription.id,
      data: { metadata: rest },
      overrideAccess: true,
    })
  }
  const payment = await payOpenInvoice(payload, subscription.id, { redirectUrl: redirectUrl() })
  return { redirectTo: payment.checkoutUrl ? paymentPath(payment.checkoutUrl) : '/account' }
}

/** `15 January 2027`, in the studio's time zone. */
const longDate = (iso: string | null | undefined): string =>
  iso
    ? new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Europe/Amsterdam',
        day: 'numeric',
        month: 'long',
        year: 'numeric',
      }).format(new Date(iso))
    : ''

/** The three membership emails. */
export type MembershipEmailKind = 'started' | 'renewalFailed' | 'cancelled'

/** Which email a change of a subscription calls for, or null for none. */
const emailKindFor = ({
  subscription,
  previousStatus,
  cancelScheduled,
}: {
  subscription: Subscription
  previousStatus: Subscription['status'] | null
  cancelScheduled: boolean
}): MembershipEmailKind | null => {
  const status = subscription.status
  if (previousStatus === 'incomplete' && isEntitled(status)) return 'started'
  if (status === 'past_due' && previousStatus !== 'past_due') return 'renewalFailed'
  if (cancelScheduled) return 'cancelled'
  if (
    (status === 'canceled' || status === 'unpaid') &&
    previousStatus !== 'incomplete' &&
    // A cancellation at the period end was announced when the member asked for it.
    !subscription.cancelAtPeriodEnd
  ) {
    return 'cancelled'
  }
  return null
}

/**
 * Sends one membership email about a subscription, with its plan, price and dates. Does
 * nothing while the template does not exist: the seed makes memberships before it makes the
 * email templates, and sends the emails of the seeded memberships afterwards.
 */
export const sendMembershipEmailOfKind = async (
  payload: Payload,
  {
    subscription,
    kind,
    req,
  }: { subscription: Subscription; kind: MembershipEmailKind; req?: PayloadRequest },
): Promise<void> => {
  const memberId = relId(subscription.customer)
  if (!memberId) return
  const { totalDocs } = await payload.count({
    collection: 'email-templates',
    where: { slug: { equals: MEMBERSHIP_TEMPLATE_SLUGS[kind] } },
    overrideAccess: true,
    req,
  })
  if (totalDocs === 0) return

  const [member, plan, price] = await Promise.all([
    payload.findByID({ collection: 'users', id: memberId, depth: 0, overrideAccess: true, req }),
    planOf(payload, subscription, req),
    payload.findByID({
      collection: 'prices',
      id: relId(subscription.price)!,
      depth: 0,
      overrideAccess: true,
      req,
    }),
  ])
  await sendMembershipEmail(payload, {
    kind,
    member,
    planName: plan?.name ?? price.name,
    amount: price.amount,
    renewsOn: longDate(subscription.currentPeriodEnd),
    nextAttempt: longDate(subscription.dunning?.nextAttemptAt),
    endsOn:
      kind === 'cancelled' && subscription.cancelAtPeriodEnd
        ? longDate(subscription.currentPeriodEnd)
        : '',
    req,
  })
}

/**
 * Sends the email for a change of a membership: started, renewal failed or cancelled. Called by
 * the subscriptions hook in src/plugins/subscriptions.ts. Other changes (a retry that
 * succeeded, a first payment that failed) send nothing: the account page and the payment page
 * say what happened.
 */
export const sendMembershipEmailFor = async (
  payload: Payload,
  args: {
    subscription: Subscription
    previousStatus: Subscription['status'] | null
    cancelScheduled: boolean
    req?: PayloadRequest
  },
): Promise<void> => {
  const kind = emailKindFor(args)
  if (kind)
    await sendMembershipEmailOfKind(payload, {
      subscription: args.subscription,
      kind,
      req: args.req,
    })
}
