import { settleTestPayment } from '@xtr-dev/payload-billing'
import { periodEnd, runRenewals, RENEWAL_TASK_SLUG } from '@xtr-dev/payload-subscriptions'
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { beginBookingCheckout, beginMembershipCheckout } from '@/lib/checkout'
import {
  cancelMembership,
  membershipOf,
  payMembershipInvoice,
  resumeMembership,
} from '@/lib/membership'
import type { Subscription, User } from '@/payload-types'
import { SUBSCRIPTIONS_QUEUE } from '@/plugins/subscriptions'
import { seed, type SeedContext } from '@/seed'
import { WHEEL_TIME_SLUG } from '@/seed/subscriptions'

import { getTestPayload, type TestPayload } from '../helpers/payload'

/**
 * Integration tests for the studio memberships (@xtr-dev/payload-subscriptions): the seeded
 * states, joining through checkout with the test provider, a renewal that succeeds, one that
 * fails and the open invoice paid from the account page, cancelling, the emails, free wheel
 * time for members, access, and the scheduled renewal task.
 */

let t: TestPayload
let payload: Payload
let ctx: SeedContext

const relId = (v: unknown) => (v && typeof v === 'object' ? (v as { id: number }).id : v)

const MONTH = { interval: 'month', intervalCount: 1 } as const

const member = (email: string): User => {
  const found = ctx.members.find((m) => m.email === email)
  if (!found) throw new Error(`No seeded member ${email}`)
  return found
}

/** A new member without a membership. */
const newMember = async (name: string): Promise<User> =>
  payload.create({
    collection: 'users',
    data: {
      name,
      email: `${name.toLowerCase()}@example.com`,
      password: 'secret-password',
      role: 'member',
    },
  })

const subjectsFor = async (user: User): Promise<string[]> => {
  const { docs } = await payload.find({
    collection: 'emails',
    where: { recipient: { equals: user.id } },
    sort: 'createdAt',
    limit: 0,
    overrideAccess: true,
  })
  return docs.map((d) => String(d.subject))
}

/** The payment a checkout URL of the test provider is for. */
const paymentOfCheckout = async (redirectTo: string) => {
  const { docs } = await payload.find({
    collection: 'payments',
    where: { checkoutUrl: { like: redirectTo.split('?')[0] } },
    sort: '-createdAt',
    limit: 1,
    overrideAccess: true,
  })
  return docs[0]
}

const latestSubscription = async (user: User): Promise<Subscription> => {
  const { docs } = await payload.find({
    collection: 'subscriptions',
    where: { customer: { equals: user.id } },
    sort: '-createdAt',
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  return docs[0]
}

beforeAll(async () => {
  t = await getTestPayload()
  payload = t.payload
  ctx = await seed(payload)
}, 300_000)

afterAll(async () => {
  await t?.cleanup()
})

describe('seeded memberships', () => {
  it('gives each member a membership in another state', async () => {
    const mara = await membershipOf(payload, member('mara@kiln.test').id)
    const jonas = await membershipOf(payload, member('jonas@kiln.test').id)
    const lotte = await membershipOf(payload, member('lotte@kiln.test').id)
    expect(mara?.status).toBe('active')
    expect(new Date(mara!.currentPeriodEnd!).getTime()).toBeGreaterThan(Date.now())
    expect(jonas?.status).toBe('past_due')
    expect(relId(jonas?.dunning?.invoice)).toBeTruthy()
    expect(lotte?.status).toBe('canceled')
    expect(lotte?.endedAt).toBeTruthy()
  })

  it('records three months of Mara’s invoices, one partly refunded', async () => {
    const id = (await membershipOf(payload, member('mara@kiln.test').id))!.id
    const { docs } = await payload.find({
      collection: 'payments',
      where: { subscription: { equals: id } },
      sort: 'createdAt',
      overrideAccess: true,
    })
    expect(docs.map((p) => p.status)).toEqual(['succeeded', 'partially_refunded', 'succeeded'])
    expect(docs.every((p) => relId(p.member) === member('mara@kiln.test').id)).toBe(true)
  })

  it('sends the membership emails of the seeded changes', async () => {
    expect(await subjectsFor(member('jonas@kiln.test'))).toContain(
      'We could not take your membership payment',
    )
    expect(await subjectsFor(member('lotte@kiln.test'))).toContain(
      'Your Open Studio membership is cancelled',
    )
  })
})

describe('joining, renewing, a failed renewal and paying it', () => {
  it('runs the whole flow with the test provider', async () => {
    const ada = await newMember('Ada')
    const plan = ctx.plans.find((p) => p.slug === 'studio-member')!

    // Join: the checkout leads to the test provider's page; paying there starts the membership.
    const { redirectTo } = await beginMembershipCheckout({ payload, plan, user: ada })
    expect(redirectTo).toMatch(/^\/api\/payload-billing\/test\/payment\//)
    let subscription = await latestSubscription(ada)
    expect(subscription.status).toBe('incomplete')
    const first = await paymentOfCheckout(redirectTo)
    expect(relId(first.member)).toBe(ada.id)
    await settleTestPayment(payload, { paymentId: first.id, outcome: 'paid' })
    subscription = await latestSubscription(ada)
    expect(subscription.status).toBe('active')
    expect(await subjectsFor(ada)).toContain('Your Studio Member membership has started')

    // The first renewal succeeds with the saved payment method.
    const anchor = new Date(subscription.billingAnchor ?? subscription.currentPeriodStart!)
    const afterMonth = (n: number) =>
      new Date(periodEnd(anchor, MONTH, n, 'Europe/Amsterdam').getTime() + 60_000)
    const renewed = await runRenewals(payload, { now: afterMonth(1) })
    expect(renewed.renewed).toContain(subscription.id)
    subscription = await latestSubscription(ada)
    expect(subscription.status).toBe('active')

    // The second is declined: the membership is past due, with an open invoice and an email.
    await payload.update({
      collection: 'subscriptions',
      id: subscription.id,
      data: { metadata: { testRenewalOutcome: 'failed' } },
      overrideAccess: true,
    })
    await runRenewals(payload, { now: afterMonth(2) })
    subscription = await latestSubscription(ada)
    expect(subscription.status).toBe('past_due')
    const openInvoice = await payload.findByID({
      collection: 'invoices',
      id: relId(subscription.dunning?.invoice) as number,
      overrideAccess: true,
    })
    expect(openInvoice.status).toBe('open')
    expect(await subjectsFor(ada)).toContain('We could not take your membership payment')

    // Another member cannot pay or cancel it.
    const other = await newMember('Grace')
    await expect(
      payMembershipInvoice(payload, { user: other, subscriptionId: subscription.id }),
    ).rejects.toThrow(/another account/)

    // Ada pays the open invoice from her account page: active again, invoice paid.
    const pay = await payMembershipInvoice(payload, { user: ada, subscriptionId: subscription.id })
    const retry = await paymentOfCheckout(pay.redirectTo)
    await settleTestPayment(payload, { paymentId: retry.id, outcome: 'paid' })
    subscription = await latestSubscription(ada)
    expect(subscription.status).toBe('active')
    expect(subscription.dunning?.invoice ?? null).toBeNull()
    const paid = await payload.findByID({
      collection: 'invoices',
      id: openInvoice.id,
      overrideAccess: true,
    })
    expect(paid.status).toBe('paid')

    // The next renewal uses the new card and succeeds.
    await runRenewals(payload, { now: afterMonth(3) })
    expect((await latestSubscription(ada)).status).toBe('active')

    // Cancel at the end of the month, keep it, cancel again; the renewal then ends it.
    await cancelMembership(payload, { user: ada, subscriptionId: subscription.id })
    expect((await latestSubscription(ada)).cancelAtPeriodEnd).toBe(true)
    expect(await subjectsFor(ada)).toContain('Your Studio Member membership is cancelled')
    await resumeMembership(payload, { user: ada, subscriptionId: subscription.id })
    expect((await latestSubscription(ada)).cancelAtPeriodEnd).toBe(false)
    await cancelMembership(payload, { user: ada, subscriptionId: subscription.id })
    const cancelledEmails = async () =>
      (await subjectsFor(ada)).filter((s) => s === 'Your Studio Member membership is cancelled')
        .length
    const announced = await cancelledEmails()
    const ended = await runRenewals(payload, { now: afterMonth(4) })
    expect(ended.ended).toContain(subscription.id)
    expect((await latestSubscription(ada)).status).toBe('canceled')
    // The end at the period end was announced when Ada cancelled: no second email.
    expect(await cancelledEmails()).toBe(announced)
  })
})

describe('wheel time', () => {
  const wheelSession = async () => {
    const { docs } = await payload.find({
      collection: 'workshops',
      where: { slug: { equals: WHEEL_TIME_SLUG } },
      limit: 1,
    })
    const { docs: sessions } = await payload.find({
      collection: 'sessions',
      where: { workshop: { equals: docs[0].id } },
      sort: 'startsAt',
      limit: 1,
    })
    return sessions[0]
  }

  it('is free for a member whose membership is current', async () => {
    const mara = member('mara@kiln.test')
    const booking = await payload.create({
      collection: 'bookings',
      data: { session: (await wheelSession()).id, member: mara.id, status: 'pending' },
      user: { ...mara, collection: 'users' },
      overrideAccess: false,
    })
    expect(booking.amount).toBe(0)
    const { redirectTo } = await beginBookingCheckout({ payload, booking, user: mara })
    expect(redirectTo).toMatch(/^\/account\?booked=/)
    const after = await payload.findByID({ collection: 'bookings', id: booking.id })
    expect(after.status).toBe('paid')
  })

  it('costs the price for a member whose membership ended', async () => {
    const lotte = member('lotte@kiln.test')
    const booking = await payload.create({
      collection: 'bookings',
      data: { session: (await wheelSession()).id, member: lotte.id, status: 'pending' },
      user: { ...lotte, collection: 'users' },
      overrideAccess: false,
    })
    expect(booking.amount).toBe(2500)
  })
})

describe('access', () => {
  it('lets a member read their own memberships only', async () => {
    const mara = member('mara@kiln.test')
    const { docs } = await payload.find({
      collection: 'subscriptions',
      user: { ...mara, collection: 'users' },
      overrideAccess: false,
    })
    expect(docs.length).toBeGreaterThan(0)
    expect(docs.every((s) => relId(s.customer) === mara.id)).toBe(true)
  })

  it('lets nobody write a subscription through the API', async () => {
    const mara = member('mara@kiln.test')
    const subscription = await membershipOf(payload, mara.id)
    await expect(
      payload.update({
        collection: 'subscriptions',
        id: subscription!.id,
        data: { metadata: { note: 'mine now' } },
        user: { ...mara, collection: 'users' },
        overrideAccess: false,
      }),
    ).rejects.toThrow()
  })
})

describe('renewal schedule', () => {
  it('queues the renewal task every 15 minutes on a queue that runs every minute', () => {
    const task = payload.config.jobs.tasks?.find((t) => t.slug === RENEWAL_TASK_SLUG)
    expect(task?.schedule).toEqual([{ cron: '*/15 * * * *', queue: SUBSCRIPTIONS_QUEUE }])
    const autoRun = payload.config.jobs.autoRun
    expect(Array.isArray(autoRun) && autoRun.some((r) => r.queue === SUBSCRIPTIONS_QUEUE)).toBe(
      true,
    )
  })
})
