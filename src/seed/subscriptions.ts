import { refundPayment, settleTestPayment } from '@xtr-dev/payload-billing'
import {
  cancelSubscription,
  createSubscription,
  periodEnd,
  runRenewals,
} from '@xtr-dev/payload-subscriptions'
import type { CollectionSlug, Payload } from 'payload'

import { STUDIO_TIME_ZONE } from '@/lib/format'
import { siteUrl, TEMPLATES } from '@/lib/mailing'
import { type MembershipEmailKind, sendMembershipEmailOfKind } from '@/lib/membership'
import { richText } from '@/lib/richtext'
import { VAT_CATEGORY } from '@/plugins/billing'
import type { MembershipPlan, Price, User, Workshop } from '@/payload-types'

import { doc, required } from './mailing'
import type { SeedContext } from './types'

/**
 * Seed data for the studio memberships (@xtr-dev/payload-subscriptions).
 *
 * - A monthly price for each membership plan.
 * - "Open Wheel Time", a two-hour slot at a wheel that members book without paying.
 * - The three membership emails.
 * - One membership for each seeded member, each in another state, made through the plugin's
 *   own functions and the test provider, so the invoices and payments are real ones:
 *   - Mara: Studio Member, active for three months. The second month was refunded in part,
 *     because the studio was closed for a week while the kiln was repaired.
 *   - Jonas: Open Studio. His renewal an hour ago was declined, so the membership is past due
 *     and has an open invoice he can pay from his account.
 *   - Lotte: Open Studio for two months. She cancelled, and the membership ended at the end of
 *     the second month.
 *
 * The plugin runs with the real clock, so the history is made by starting each membership in
 * the past (`at`) and running the renewals at the moments its months ended (`now`). Payments
 * and invoices are then dated back to those moments. The billing seed runs these steps with its
 * own (`membershipHistory`); `seedSubscriptions` adds the email templates and the emails later.
 */

/** The collections this seed fills, in an order that is safe to delete. */
const SUBSCRIPTION_COLLECTIONS = ['subscriptions', 'prices'] as const

export const WHEEL_TIME_SLUG = 'open-wheel-time'

const relId = (value: unknown): number =>
  value && typeof value === 'object' ? (value as { id: number }).id : (value as number)

const MONTH = { interval: 'month', intervalCount: 1 } as const

/** A moment `months` calendar months and `days` days before now. */
const monthsAgo = (months: number, days = 0): Date => {
  const date = new Date()
  date.setUTCMonth(date.getUTCMonth() - months)
  date.setUTCDate(date.getUTCDate() - days)
  return date
}

/** A minute after the end of the `n`th month of a membership that started at `anchor`. */
const justAfterMonth = (anchor: Date, n: number): Date =>
  new Date(periodEnd(anchor, MONTH, n, STUDIO_TIME_ZONE).getTime() + 60_000)

/**
 * Dates the invoices and payments of a membership to the start of the months they are for.
 * Writes through the database adapter: the plugins refuse a change of these fields, and they
 * are only moved to tell the history.
 */
const backdate = async (payload: Payload, subscriptionId: number): Promise<void> => {
  for (const collection of ['invoices', 'payments'] as CollectionSlug[]) {
    const { docs } = await payload.find({
      collection,
      where: { subscription: { equals: subscriptionId } },
      depth: 0,
      limit: 0,
      overrideAccess: true,
    })
    for (const document of docs as Array<{
      id: number
      subscriptionPeriod?: { start?: string | null } | null
      status?: string | null
    }>) {
      const at = document.subscriptionPeriod?.start
      if (!at) continue
      const data: Record<string, unknown> = { createdAt: at, updatedAt: at }
      if (collection === 'invoices') {
        data.issuedAt = at
        data.dueDate = at
        if (document.status === 'paid') data.paidAt = at
      }
      await payload.db.updateOne({ collection, id: document.id, data, returning: false })
    }
  }
}

/** Starts a membership at `at` and pays its first month through the test provider. */
const startMembership = async (
  payload: Payload,
  { member, price, at }: { member: User; price: Price; at: Date },
): Promise<number> => {
  const { subscription, payment } = await createSubscription(payload, {
    price: price.id,
    provider: 'test',
    customer: member.id,
    customerInfo: { name: member.name, email: member.email },
    redirectUrl: '/checkout/return?t={returnToken}',
    at,
  })
  await settleTestPayment(payload, { paymentId: payment!.id as number, outcome: 'paid' })
  return Number(subscription.id)
}

const membershipTemplates = () => {
  const sample = {
    siteUrl: siteUrl(),
    preheader: 'Your studio membership is active.',
    firstName: 'Mara',
    planName: 'Studio Member',
    amount: 89,
    renewsOn: '15 January 2027',
    nextAttempt: '',
    endsOn: '',
  }
  return [
    {
      name: 'Membership started',
      slug: TEMPLATES.membershipStarted,
      subject: 'Your {{ planName }} membership has started',
      content: doc(
        { h: 'Welcome to the studio, {{ firstName }}' },
        [
          'Your ',
          { b: '{{ planName }}' },
          ' membership is active. We charge {{ amount | formatCurrency }} each month to the card you just used. The next payment is on {{ renewsOn }}.',
        ],
        'Open wheel time is part of your membership. Book a slot whenever a wheel is free, and there is nothing to pay.',
        [
          { a: 'Book wheel time', href: `{{siteUrl}}/workshops/${WHEEL_TIME_SLUG}` },
          ' or ',
          { a: 'see your membership in My studio', href: '{{siteUrl}}/account' },
          '.',
        ],
      ),
      variables: required('firstName', 'planName', 'amount', 'renewsOn'),
      sampleVariables: sample,
    },
    {
      name: 'Membership renewal failed',
      slug: TEMPLATES.membershipRenewalFailed,
      subject: 'We could not take your membership payment',
      content: doc(
        { h: 'Your payment did not go through, {{ firstName }}' },
        [
          'We tried to charge {{ amount | formatCurrency }} for this month of your ',
          { b: '{{ planName }}' },
          ' membership, and the payment was declined. Your membership carries on while we sort it out.',
        ],
        '{% if nextAttempt != "" %}We will try the same card again on {{ nextAttempt }}. {% endif %}If the card has expired or changed, you can pay the open invoice with another one from My studio. We will use that card from then on.',
        [{ a: 'Pay the open invoice', href: '{{siteUrl}}/account' }],
      ),
      variables: required('firstName', 'planName', 'amount'),
      sampleVariables: {
        ...sample,
        preheader: 'This month’s membership payment was declined.',
        nextAttempt: '28 December 2026',
      },
    },
    {
      name: 'Membership cancelled',
      slug: TEMPLATES.membershipCancelled,
      subject: 'Your {{ planName }} membership is cancelled',
      content: doc(
        { h: 'Sorry to see you go, {{ firstName }}' },
        '{% if endsOn != "" %}Your membership runs until {{ endsOn }}, and we will not charge you again. Until then the studio is yours as usual.{% else %}Your membership has ended, and we will not charge you again.{% endif %}',
        '{% if endsOn != "" %}Changed your mind? You can keep your membership from My studio until that day.{% else %}You are welcome back any time: a new membership starts the day you join.{% endif %}',
        [
          { a: 'My studio', href: '{{siteUrl}}/account' },
          ' · ',
          { a: 'Membership plans', href: '{{siteUrl}}/membership' },
        ],
      ),
      variables: required('firstName', 'planName'),
      sampleVariables: {
        ...sample,
        preheader: 'Your membership is cancelled, and nothing more will be charged.',
        endsOn: '15 January 2027',
      },
    },
  ]
}

/** Two hours at a wheel, free for members. Its sessions are spread over the next two weeks. */
const seedWheelTime = async (payload: Payload, ctx: SeedContext): Promise<Workshop> => {
  const wheel = ctx.workshops.find((w) => w.title === 'Wheel Throwing for Beginners')
  const workshop = await payload.create({
    collection: 'workshops',
    data: {
      title: 'Open Wheel Time',
      slug: WHEEL_TIME_SLUG,
      summary: 'Two hours at a wheel of your own, for members and anyone who can already throw.',
      description: richText(
        'Come and throw at your own pace. A teacher is in the studio to help when you ask, but there is no lesson.',
        'You need to be able to centre on your own: take the beginners class first if you have not thrown before.',
        { h: 'What’s included' },
        {
          ul: [
            'A wheel for two hours',
            '2 kg of house stoneware',
            'Bisque firing of what you keep',
          ],
        },
      ),
      price: 2500,
      capacity: 6,
      format: 'one-off',
      level: 'intermediate',
      duration: 120,
      instructor: 'The studio team',
      featured: false,
      includedInMembership: true,
      images: wheel?.images?.map(relId) ?? [],
      _status: 'published',
    },
  })
  // The seeds after this one, and the tests, see it with the other workshops.
  ctx.workshops.push(workshop)
  for (const inDays of [2, 5, 9, 13]) {
    const startsAt = new Date()
    startsAt.setUTCDate(startsAt.getUTCDate() + inDays)
    startsAt.setUTCHours(18, 0, 0, 0)
    ctx.sessions.push(
      await payload.create({
        collection: 'sessions',
        depth: 0,
        data: { workshop: workshop.id, startsAt: startsAt.toISOString(), status: 'scheduled' },
      }),
    )
  }
  return workshop
}

/** A step of the seeded payment history: what happened at `at`. See src/seed/billing.ts. */
export interface HistoryEntry {
  at: string
  record: () => Promise<unknown>
}

/**
 * Prepares the memberships and returns the steps of their history, for the billing seed to run
 * among its own past payments in the order of their dates. Billing numbers its invoices one
 * after another, so that order makes the numbers follow the dates.
 *
 * Creates the monthly prices and the wheel-time workshop first. Each history step that runs the
 * renewals renews every membership that is due at its moment, so the steps must run in order of
 * `at`.
 */
export const membershipHistory = async (
  payload: Payload,
  ctx: SeedContext,
  { reset }: { reset: boolean },
): Promise<HistoryEntry[]> => {
  if (reset) {
    for (const collection of SUBSCRIPTION_COLLECTIONS) {
      await payload.delete({ collection, where: { id: { exists: true } }, overrideAccess: true })
    }
  }

  const prices = new Map<string, Price>()
  for (const plan of ctx.plans) {
    prices.set(
      plan.slug,
      await payload.create({
        collection: 'prices',
        data: {
          name: `${plan.name}, monthly`,
          product: plan.id,
          amount: plan.price,
          currency: 'EUR',
          interval: 'month',
          intervalCount: 1,
          taxCategory: VAT_CATEGORY,
          pricesIncludeTax: true,
          active: true,
        },
        overrideAccess: true,
      }),
    )
  }
  const priceOf = (slug: MembershipPlan['slug']): Price => {
    const price = prices.get(slug)
    if (!price) throw new Error(`The membership plan "${slug}" has no price.`)
    return price
  }

  await seedWheelTime(payload, ctx)

  const [mara, jonas, lotte] = ctx.members
  const steps: HistoryEntry[] = []
  const step = (at: Date, record: () => Promise<unknown>) =>
    steps.push({ at: at.toISOString(), record })
  const renewAt = (now: Date) => step(now, () => runRenewals(payload, { now }))
  const ids: Partial<Record<'mara' | 'jonas' | 'lotte', number>> = {}

  if (mara) {
    // Active for three months; the next renewal is 12 days from now.
    const anchor = monthsAgo(3, -12)
    step(anchor, async () => {
      ids.mara = await startMembership(payload, {
        member: mara,
        price: priceOf('studio-member'),
        at: anchor,
      })
    })
    const second = justAfterMonth(anchor, 1)
    step(second, async () => {
      await runRenewals(payload, { now: second })
      // A real refund through the test provider: a quarter of the second month back, because
      // the studio was closed for a week while the kiln was repaired.
      const { docs } = await payload.find({
        collection: 'payments',
        where: { subscription: { equals: ids.mara } },
        sort: '-createdAt',
        depth: 0,
        limit: 1,
        overrideAccess: true,
      })
      if (docs[0]?.status === 'succeeded') {
        await refundPayment(payload, {
          paymentId: docs[0].id,
          amount: Math.round(docs[0].amount / 4),
          reason: 'other',
          description: 'Studio closed for a week while the kiln was repaired',
          idempotencyKey: `seed-kiln-repair-${mara.id}`,
        })
      }
    })
    renewAt(justAfterMonth(anchor, 2))
  }

  if (lotte) {
    // Two months, cancelled during the second; the run after its end ended the membership.
    const anchor = monthsAgo(2, 3)
    step(anchor, async () => {
      ids.lotte = await startMembership(payload, {
        member: lotte,
        price: priceOf('open-studio'),
        at: anchor,
      })
    })
    const second = justAfterMonth(anchor, 1)
    step(second, async () => {
      await runRenewals(payload, { now: second })
      await cancelSubscription(payload, ids.lotte!, { at: 'periodEnd' })
    })
    renewAt(justAfterMonth(anchor, 2))
  }

  if (jonas) {
    // The first month ended an hour ago, and its renewal was declined then.
    const anchor = new Date(Date.now() - 3_600_000)
    anchor.setUTCMonth(anchor.getUTCMonth() - 1)
    step(anchor, async () => {
      ids.jonas = await startMembership(payload, {
        member: jonas,
        price: priceOf('open-studio'),
        at: anchor,
      })
      // The test provider declines the renewals of a subscription that asks for it. Paying the
      // open invoice from the account page removes the request (src/lib/membership.ts).
      await payload.update({
        collection: 'subscriptions',
        id: ids.jonas,
        data: { metadata: { testRenewalOutcome: 'failed' } },
        overrideAccess: true,
      })
    })
    renewAt(justAfterMonth(anchor, 1))
  }
  return steps
}

/** Dates the invoices and payments of every seeded membership back. Run after the history. */
export const backdateMemberships = async (payload: Payload): Promise<void> => {
  const { docs } = await payload.find({
    collection: 'subscriptions',
    depth: 0,
    limit: 0,
    overrideAccess: true,
  })
  for (const subscription of docs) await backdate(payload, subscription.id)
}

/**
 * The membership email templates, and the emails of the seeded memberships. Runs after the
 * mailing seed, which deletes every template and email when it resets. The memberships were
 * made by the billing seed before the templates existed, so their emails are sent here.
 */
export const seedSubscriptions = async (payload: Payload): Promise<void> => {
  for (const template of membershipTemplates()) {
    await payload.create({ collection: 'email-templates', data: template, overrideAccess: true })
  }
  const { docs } = await payload.find({
    collection: 'subscriptions',
    sort: 'createdAt',
    depth: 0,
    limit: 0,
    overrideAccess: true,
  })
  for (const subscription of docs) {
    const kinds: MembershipEmailKind[] = ['started']
    if (subscription.status === 'past_due') kinds.push('renewalFailed')
    if (subscription.cancelAtPeriodEnd) kinds.push('cancelled')
    for (const kind of kinds) await sendMembershipEmailOfKind(payload, { subscription, kind })
  }
}
