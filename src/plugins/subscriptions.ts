import { RENEWAL_TASK_SLUG, subscriptionsPlugin } from '@xtr-dev/payload-subscriptions'
import type {
  Access,
  CollectionAfterChangeHook,
  CollectionBeforeChangeHook,
  JobsConfig,
  Plugin,
} from 'payload'

import { getUser, isAdminField, isAdminUser } from '@/access'
import { STUDIO_TIME_ZONE } from '@/lib/format'
import { sendMembershipEmailFor } from '@/lib/membership'
import { workshopAsPublished } from '@/lib/workshopVersion'
import type { Booking, Payment, Subscription } from '@/payload-types'

import { addFields, extendCollection } from './utils'

/**
 * @xtr-dev/payload-subscriptions
 *
 * Studio memberships are monthly subscriptions. Each membership plan has a price (the
 * plugin's `prices` collection, linked to the plan by `product`); joining a plan starts a
 * subscription to its price, whose first payment goes through billing's checkout like a
 * booking's. After that the plugin charges each month with the saved payment method.
 *
 * - Members read their own subscriptions (`customer` is the user); the admin reads all of them,
 *   and the read-only viewer the seeded ones (src/access/viewer.ts). Nobody writes them through
 *   the API: the site calls the plugin's functions from server actions (src/lib/membership.ts).
 * - Renewals run from the job queue: the plugin's task is scheduled every 15 minutes on the
 *   `subscriptions` queue, which `subscriptionJobs` below runs every minute.
 * - The site reads a member's membership from their subscriptions (`membershipOf` in
 *   src/lib/membership.ts). The membership fields on users belong to the membership payments
 *   made before memberships were subscriptions; the site does not write them.
 * - A change of a subscription sends the member an email: started, renewal failed, cancelled.
 * - The plugin handles a payment that succeeds after its subscription was cancelled: it
 *   refunds it (since 0.3). Kiln's own late-payment refunds in src/plugins/billing.ts are for
 *   bookings, shop orders and the membership payments made before memberships were
 *   subscriptions; a subscription payment has no `membershipPlan`, so none of them touches it.
 * - Workshops get `includedInMembership`. A member whose membership is current books such a
 *   session for nothing: the bookings hook below sets the amount to 0, and checkout confirms a
 *   booking of 0 without a payment, as it does for any free seat.
 */

/** The jobs queue that runs the renewal task. */
export const SUBSCRIPTIONS_QUEUE = 'subscriptions'

const relId = (value: unknown): number | undefined => {
  if (value && typeof value === 'object' && 'id' in value) return (value as { id: number }).id
  return typeof value === 'number' ? value : undefined
}

/** The admin reads every subscription; a member reads the ones they are the customer of. */
const readOwnSubscriptions: Access = ({ req }) => {
  const user = getUser(req)
  if (!user) return false
  if (isAdminUser(user)) return true
  return { customer: { equals: user.id } }
}

/**
 * Sends the member the email for a change of their membership (src/lib/membership.ts decides
 * which one): it started, a renewal failed, or it was cancelled. Runs as part of the write
 * that changed the subscription, in its transaction on a database that has transactions.
 *
 * The plugin's own hooks (`onStatusChange`) are not used, for two reasons. They run after the
 * change is committed, so an email queued there would survive a write that was rolled back.
 * And the cancellation email goes out when the member asks to cancel at the end of the period
 * (`cancelAtPeriodEnd` becomes true), which is no change of status, so `onStatusChange` is not
 * called for it.
 *
 * The cancellation email is sent once: when the member cancels, saying until when the
 * membership runs. When the renewal run ends that membership at the period end, its status
 * becomes `canceled`, and `emailKindFor` in src/lib/membership.ts sends nothing for it, because
 * `cancelAtPeriodEnd` shows it was announced already.
 */
const emailMember: CollectionAfterChangeHook<Subscription> = async ({
  doc,
  previousDoc,
  operation,
  req,
}) => {
  if (operation !== 'update') return doc
  const statusChanged = previousDoc?.status !== doc.status
  const cancelScheduled = !previousDoc?.cancelAtPeriodEnd && Boolean(doc.cancelAtPeriodEnd)
  if (!statusChanged && !cancelScheduled) return doc
  // A mail problem is logged and never undoes the change of the membership.
  try {
    await sendMembershipEmailFor(req.payload, {
      subscription: doc,
      previousStatus: previousDoc?.status ?? null,
      cancelScheduled,
      req,
    })
  } catch (error) {
    req.payload.logger.error({ err: error, subscription: doc.id }, 'Membership email not sent')
  }
  return doc
}

/**
 * Gives a subscription's payments the member as `member`, which is what the member's read
 * access to payments and the account pages go by. The plugin creates these payments without
 * it: it knows the customer only on the subscription.
 */
const paymentMember: CollectionBeforeChangeHook<Payment> = async ({ data, operation, req }) => {
  if (operation !== 'create' || data.member || !data.subscription) return data
  const subscription = await req.payload.findByID({
    collection: 'subscriptions',
    id: relId(data.subscription)!,
    depth: 0,
    req,
  })
  return { ...data, member: relId(subscription.customer) }
}

/**
 * Makes a booking of a session that is included in the membership free for a member whose
 * membership is current. Runs after the site's own hook, which takes the price from the
 * workshop; checkout then confirms the booking without a payment.
 */
const freeForMembers: CollectionBeforeChangeHook<Booking> = async ({ data, operation, req }) => {
  if (operation !== 'create') return data
  const workshopId = relId(data.workshop)
  const memberId = relId(data.member)
  if (!workshopId || !memberId) return data
  const workshop = await workshopAsPublished(req.payload, workshopId, req)
  if (!workshop.includedInMembership) return data
  const { totalDocs } = await req.payload.count({
    collection: 'subscriptions',
    where: {
      and: [
        { customer: { equals: memberId } },
        { status: { in: ['trialing', 'active', 'past_due'] } },
      ],
    },
    req,
  })
  return totalDocs > 0 ? { ...data, amount: 0 } : data
}

/**
 * Schedules the plugin's renewal task every 15 minutes on SUBSCRIPTIONS_QUEUE, and runs that
 * queue every minute, without dropping the crons of other plugins. The plugin queues nothing
 * by itself. `src/instrumentation.ts` starts the crons when the server starts.
 */
const subscriptionJobs: Plugin = (config) => {
  const jobs: JobsConfig = config.jobs ?? {}
  const autoRun = jobs.autoRun
  const ours = [{ cron: '* * * * *', queue: SUBSCRIPTIONS_QUEUE }]
  return {
    ...config,
    jobs: {
      ...jobs,
      tasks: (jobs.tasks ?? []).map((task) =>
        task.slug === RENEWAL_TASK_SLUG
          ? { ...task, schedule: [{ cron: '*/15 * * * *', queue: SUBSCRIPTIONS_QUEUE }] }
          : task,
      ),
      autoRun:
        typeof autoRun === 'function'
          ? async (payload) => [...(await autoRun(payload)), ...ours]
          : [...(autoRun ?? []), ...ours],
    },
  }
}

export const subscriptions: Plugin[] = [
  subscriptionsPlugin({
    productCollection: 'membership-plans',
    customerCollection: 'users',
    timeZone: STUDIO_TIME_ZONE,
    collections: {
      subscriptions: { access: { read: readOwnSubscriptions } },
    },
  }),
  extendCollection('subscriptions', (collection) => ({
    ...collection,
    labels: { singular: 'Membership', plural: 'Memberships' },
    admin: {
      ...collection.admin,
      group: 'Billing',
      defaultColumns: ['customer', 'price', 'status', 'currentPeriodEnd', 'cancelAtPeriodEnd'],
      description:
        'Studio memberships. The site starts and cancels them and the plugin renews them, so they are not edited here.',
    },
    hooks: {
      ...collection.hooks,
      afterChange: [...(collection.hooks?.afterChange ?? []), emailMember],
    },
  })),
  extendCollection('prices', (collection) => ({
    ...collection,
    admin: { ...collection.admin, group: 'Billing' },
  })),
  extendCollection('payments', (collection) => ({
    ...collection,
    hooks: {
      ...collection.hooks,
      beforeChange: [...(collection.hooks?.beforeChange ?? []), paymentMember],
    },
  })),
  addFields('workshops', [
    {
      name: 'includedInMembership',
      type: 'checkbox',
      defaultValue: false,
      access: { create: isAdminField, update: isAdminField },
      admin: {
        position: 'sidebar',
        description:
          'Members with a current membership book these sessions without paying. Others pay the price.',
      },
    },
  ]),
  extendCollection('bookings', (collection) => ({
    ...collection,
    hooks: {
      ...collection.hooks,
      beforeChange: [...(collection.hooks?.beforeChange ?? []), freeForMembers],
    },
  })),
  subscriptionJobs,
]
