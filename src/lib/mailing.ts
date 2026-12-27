import { defineTemplates, ImmediateProcessingError, sendEmail } from '@xtr-dev/payload-mailing'
import type { Payload, PayloadRequest, Where } from 'payload'

import type { Booking, Email, Session, User, Workshop } from '@/payload-types'

import { formatDuration, formatTime, STUDIO_TIME_ZONE } from './format'
import { workshopAsPublished } from './workshopVersion'

/**
 * Site-side email API for Kiln & Co., built on `sendEmail` from @xtr-dev/payload-mailing.
 *
 * Every function takes the Payload instance first so it can be called from hooks, server
 * actions, seeds, tests and other plugins (the automation workflows call
 * `sendBookingConfirmation`). Emails are rendered from the templates in the `email-templates`
 * collection, queued in the plugin's `emails` collection and delivered by the `process-email`
 * job; see src/plugins/mailing.ts for the transport and the job runner.
 */

/** Slugs of the templates seeded by src/seed/mailing.ts. */
export const TEMPLATES = {
  bookingConfirmation: 'booking-confirmation',
  classReminder: 'class-reminder',
  welcome: 'welcome',
  newsletter: 'newsletter',
  newsletterSubscribed: 'newsletter-subscribed',
  orderConfirmation: 'order-confirmation',
  orderShipped: 'order-shipped',
  orderRefunded: 'order-refunded',
  membershipStarted: 'membership-started',
  membershipRenewalFailed: 'membership-renewal-failed',
  membershipCancelled: 'membership-cancelled',
} as const

/** Variables the Kiln & Co. layout reads in every email (see `baseVariables`). */
const layoutVariables = {
  siteUrl: { type: 'url', required: true, description: 'The site address, for links.' },
  preheader: { type: 'string', required: true, description: 'Inbox preview line.' },
} as const

/** Variables of `bookingVariables`, which the two booking emails are sent with. */
const bookingSchema = {
  ...layoutVariables,
  firstName: { type: 'string', required: true },
  workshopTitle: { type: 'string', required: true },
  sessionDate: { type: 'string', required: true, description: 'For example "Friday 4 December".' },
  sessionTime: { type: 'string', required: true, description: 'Studio time, for example "18:00".' },
  reference: { type: 'string', required: true, description: 'Booking reference.' },
  instructor: { type: 'string' },
  duration: { type: 'string', description: 'For example "2 h 30 min".' },
  amount: { type: 'number', description: 'Price in euros. Use the formatCurrency filter.' },
  paid: { type: 'boolean' },
  startsAt: { type: 'date' },
} as const

/** Shop order emails: the access token in the order link is filled in when the email is sent. */
const orderSchema = {
  ...layoutVariables,
  firstName: { type: 'string', required: true },
  orderNumber: { type: 'string', required: true },
  items: { type: 'string', required: true, description: 'For example "2 × Glaze set".' },
  shipTo: { type: 'string', required: true, description: 'Name and address on one line.' },
  orderToken: {
    type: 'string',
    required: true,
    description: 'Opens the order in the link. Supplied at send time, never stored.',
  },
} as const

/** Membership emails (src/lib/membership.ts). Dates are written out, as "15 January 2027". */
const membershipSchema = {
  ...layoutVariables,
  firstName: { type: 'string', required: true },
  planName: { type: 'string', required: true },
  amount: { type: 'number', description: 'Monthly price in euros.' },
  renewsOn: { type: 'string', description: 'End of the current month.' },
  nextAttempt: { type: 'string', description: 'When the payment is tried again; may be empty.' },
  endsOn: { type: 'string', description: 'Last day of a cancelled membership; may be empty.' },
} as const

/**
 * The variables the site code passes for each template, given to the mailing plugin as its
 * `templates` option. `sendEmail` refuses a send that misses a required variable or passes the
 * wrong type, and the template editor warns about a variable a template uses that is not listed
 * here, or a required one it does not use. For these slugs the schema replaces the Variables
 * list stored on the template. Keep it in step with the senders below and in src/lib/shop.ts.
 */
export const TEMPLATE_SCHEMAS = defineTemplates({
  [TEMPLATES.bookingConfirmation]: {
    variables: {
      ...bookingSchema,
      instructor: { ...bookingSchema.instructor, required: true },
      duration: { ...bookingSchema.duration, required: true },
      amount: { ...bookingSchema.amount, required: true },
      paid: { ...bookingSchema.paid, required: true },
    },
  },
  [TEMPLATES.classReminder]: { variables: bookingSchema },
  [TEMPLATES.welcome]: {
    variables: { ...layoutVariables, firstName: { type: 'string', required: true } },
  },
  [TEMPLATES.newsletter]: {
    variables: {
      ...layoutVariables,
      firstName: { type: 'string', required: true },
      issueDate: { type: 'date', required: true },
    },
  },
  [TEMPLATES.newsletterSubscribed]: {
    variables: {
      ...layoutVariables,
      firstName: { type: 'string', required: true },
      nextIssue: { type: 'date', description: 'Empty when no issue is scheduled yet.' },
    },
  },
  [TEMPLATES.orderConfirmation]: {
    variables: {
      ...orderSchema,
      total: { type: 'number', required: true, description: 'In euros, VAT included.' },
      shipping: { type: 'number', required: true, description: 'In euros; 0 is free shipping.' },
      discount: { type: 'number', required: true, description: 'In euros; 0 is no discount.' },
    },
  },
  [TEMPLATES.membershipStarted]: { variables: membershipSchema },
  [TEMPLATES.membershipRenewalFailed]: { variables: membershipSchema },
  [TEMPLATES.membershipCancelled]: { variables: membershipSchema },
  [TEMPLATES.orderShipped]: {
    variables: {
      ...orderSchema,
      trackingNumber: { type: 'string', description: 'Empty when sent without tracking.' },
      trackingUrl: { type: 'url', description: 'The carrier page; empty when there is none.' },
    },
  },
  [TEMPLATES.orderRefunded]: {
    variables: {
      ...layoutVariables,
      firstName: orderSchema.firstName,
      orderNumber: orderSchema.orderNumber,
      items: orderSchema.items,
      orderToken: orderSchema.orderToken,
      total: { type: 'number', required: true, description: 'The refunded amount, in euros.' },
    },
  },
})

/**
 * Job queues used for mail. Ordinary sends use `mail` (the plugin's `queue` option); booking and
 * shop order emails (confirmation, shipped, refunded) are routed to `mail-priority` per send. Both are drained by `jobs.autoRun`.
 */
export const MAIL_QUEUES = { default: 'mail', priority: 'mail-priority' } as const

/** How long before a session its reminder is sent. */
export const REMINDER_LEAD_MS = 24 * 60 * 60 * 1000

/** What `siteUrl` returns while NEXT_PUBLIC_SERVER_URL is not set. */
export const DEFAULT_SITE_URL = 'http://localhost:3000'

/**
 * Public origin used for links in emails. Mail stores its links as rendered, so a link made
 * before NEXT_PUBLIC_SERVER_URL was set keeps the default; src/lib/storedLinks.ts replaces
 * those when the server starts.
 */
export const siteUrl = (): string =>
  (process.env.NEXT_PUBLIC_SERVER_URL || DEFAULT_SITE_URL).replace(/\/+$/, '')

/** Variables every template and the Kiln & Co. layout rely on. */
const baseVariables = (preheader: string) => ({ siteUrl: siteUrl(), preheader })

const firstName = (user: Pick<User, 'name'>): string => user.name.split(' ')[0] || user.name

const relId = (value: unknown): number | undefined => {
  if (value && typeof value === 'object' && 'id' in value) return (value as { id: number }).id
  return typeof value === 'number' ? value : undefined
}

const sessionDateLabel = (iso: string): string =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: STUDIO_TIME_ZONE,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  }).format(new Date(iso))

interface BookingParts {
  booking: Booking
  member: User
  session: Session
  workshop: Workshop
}

/** Loads a booking with its member, session and workshop, whatever depth the caller had. */
const loadBooking = async (payload: Payload, booking: Booking | number): Promise<BookingParts> => {
  const id = typeof booking === 'number' ? booking : booking.id
  const doc = await payload.findByID({ collection: 'bookings', id, depth: 1, overrideAccess: true })
  const member =
    typeof doc.member === 'object' && doc.member
      ? doc.member
      : await payload.findByID({ collection: 'users', id: relId(doc.member)!, depth: 0 })
  const session =
    typeof doc.session === 'object'
      ? doc.session
      : await payload.findByID({ collection: 'sessions', id: relId(doc.session)!, depth: 0 })
  const workshop =
    typeof doc.workshop === 'object' && doc.workshop
      ? doc.workshop
      : await workshopAsPublished(payload, relId(doc.workshop ?? session.workshop)!)
  return { booking: doc, member, session, workshop }
}

const bookingVariables = ({ booking, member, session, workshop }: BookingParts) => ({
  firstName: firstName(member),
  workshopTitle: workshop.title,
  instructor: workshop.instructor ?? 'the studio team',
  startsAt: session.startsAt,
  sessionDate: sessionDateLabel(session.startsAt),
  sessionTime: formatTime(session.startsAt),
  duration: formatDuration(workshop.duration ?? 120),
  reference: booking.reference ?? '',
  // In euros: the templates format it with the plugin's `formatCurrency` filter.
  amount: (booking.amount ?? 0) / 100,
  paid: booking.status === 'paid',
})

/**
 * Sends the booking confirmation for a booking, rendered from the `booking-confirmation`
 * template. The bookings hook in src/plugins/mailing.ts calls it when a booking becomes `paid`.
 * The send goes to the `mail-priority` queue with priority 1, so it is delivered before newsletters
 * and reminders. Returns the queued `emails` document.
 */
export const sendBookingConfirmation = async (
  payload: Payload,
  booking: Booking | number,
  { processImmediately = false }: { processImmediately?: boolean } = {},
): Promise<Email> => {
  const parts = await loadBooking(payload, booking)
  return sendEmail<Email>(payload, {
    template: {
      slug: TEMPLATES.bookingConfirmation,
      variables: {
        ...baseVariables(`Your seat in ${parts.workshop.title} is confirmed.`),
        ...bookingVariables(parts),
      },
    },
    data: {
      to: [parts.member.email],
      priority: 1,
      booking: parts.booking.id,
      recipient: parts.member.id,
    },
    queue: MAIL_QUEUES.priority,
    processImmediately,
  })
}

/**
 * Schedules the class reminder for a booking, 24 hours before its session starts. The email is
 * created now (status `pending`, `scheduledAt` set) and its processing job waits until then.
 * Returns null when the session starts within 24 hours, since the confirmation already covers it.
 */
export const scheduleClassReminder = async (
  payload: Payload,
  booking: Booking | number,
): Promise<Email | null> => {
  const parts = await loadBooking(payload, booking)
  const sendAt = new Date(new Date(parts.session.startsAt).getTime() - REMINDER_LEAD_MS)
  if (sendAt.getTime() <= Date.now()) return null
  return sendEmail<Email>(payload, {
    template: {
      slug: TEMPLATES.classReminder,
      variables: {
        ...baseVariables(`See you tomorrow at ${parts.workshop.title}.`),
        ...bookingVariables(parts),
      },
    },
    data: {
      to: [parts.member.email],
      scheduledAt: sendAt.toISOString(),
      priority: 3,
      booking: parts.booking.id,
      recipient: parts.member.id,
    },
  })
}

/** Deletes a booking's emails that have not gone out yet (its reminder), e.g. after cancelling. */
export const cancelPendingBookingEmails = async (
  payload: Payload,
  bookingId: number,
): Promise<number> => {
  const { docs } = await payload.delete({
    collection: 'emails',
    where: { and: [{ booking: { equals: bookingId } }, { status: { equals: 'pending' } }] },
    overrideAccess: true,
  })
  return docs.length
}

/** Sends the welcome email to a newly registered member (queued on the default mail queue). */
export const sendWelcomeEmail = async (
  payload: Payload,
  user: User,
  { processImmediately = false }: { processImmediately?: boolean } = {},
): Promise<Email> =>
  sendEmail<Email>(payload, {
    processImmediately,
    template: {
      slug: TEMPLATES.welcome,
      variables: {
        ...baseVariables('Welcome to the studio. Here is how to get your hands in clay.'),
        firstName: firstName(user),
      },
    },
    data: { to: [user.email], recipient: user.id },
  })

const newsletterVariables = (user: User, sendAt: Date) => ({
  ...baseVariables('News from the studio: fresh glazes, new classes and open-studio hours.'),
  firstName: firstName(user),
  issueDate: sendAt.toISOString(),
})

/** Members who opted in to the newsletter. */
export const findNewsletterSubscribers = async (payload: Payload): Promise<User[]> => {
  const { docs } = await payload.find({
    collection: 'users',
    where: { newsletter: { equals: true } },
    limit: 0,
    depth: 0,
    overrideAccess: true,
  })
  return docs
}

const queueNewsletterFor = (payload: Payload, user: User, sendAt: Date) =>
  sendEmail<Email>(payload, {
    template: { slug: TEMPLATES.newsletter, variables: newsletterVariables(user, sendAt) },
    data: { to: [user.email], scheduledAt: sendAt.toISOString(), priority: 8, recipient: user.id },
  })

/**
 * Schedules the newsletter (the current `newsletter` template) for every subscriber at
 * `sendAt`. Each subscriber gets their own `emails` document with `scheduledAt`, so the issue
 * stays queued until it is due. Members who opt out before then are removed from it (see
 * `setNewsletterSubscription`), and members who opt in are added to it.
 */
export const scheduleNewsletter = async (payload: Payload, sendAt: Date): Promise<Email[]> => {
  const subscribers = await findNewsletterSubscribers(payload)
  const emails: Email[] = []
  for (const user of subscribers) emails.push(await queueNewsletterFor(payload, user, sendAt))
  return emails
}

/** The next newsletter that is scheduled but not sent yet, if any. */
export const findUpcomingNewsletter = async (payload: Payload): Promise<Email | null> => {
  const { docs } = await payload.find({
    collection: 'emails',
    where: {
      and: [
        { templateSlug: { equals: TEMPLATES.newsletter } },
        { status: { equals: 'pending' } },
        { scheduledAt: { greater_than: new Date().toISOString() } },
      ],
    },
    sort: 'scheduledAt',
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  return docs[0] ?? null
}

const pendingNewslettersFor = (userId: number): Where => ({
  and: [
    { templateSlug: { equals: TEMPLATES.newsletter } },
    { status: { equals: 'pending' } },
    { recipient: { equals: userId } },
  ],
})

/**
 * Applies the side effects of a newsletter opt-in or opt-out. Called by the users hook in
 * src/plugins/mailing.ts whenever `newsletter` changes, whoever changed it (the member in My
 * studio, or an admin).
 *
 * - Opt-out: deletes the member's newsletter emails that have not been sent yet.
 * - Opt-in: sends a "you're subscribed" email straight away (`processImmediately`), and adds the
 *   member to the upcoming scheduled issue, if there is one.
 */
export const applyNewsletterChange = async (payload: Payload, user: User): Promise<void> => {
  if (!user.newsletter) {
    await payload.delete({
      collection: 'emails',
      where: pendingNewslettersFor(user.id),
      overrideAccess: true,
    })
    return
  }

  const upcoming = await findUpcomingNewsletter(payload)
  const upcomingAt = upcoming?.scheduledAt ? new Date(upcoming.scheduledAt) : null
  if (upcomingAt) {
    const already = await payload.count({
      collection: 'emails',
      where: pendingNewslettersFor(user.id),
      overrideAccess: true,
    })
    if (already.totalDocs === 0) await queueNewsletterFor(payload, user, upcomingAt)
  }

  try {
    await sendEmail<Email>(payload, {
      template: {
        slug: TEMPLATES.newsletterSubscribed,
        variables: {
          ...baseVariables('You are on the list for the Kiln & Co. studio newsletter.'),
          firstName: firstName(user),
          nextIssue: upcomingAt?.toISOString() ?? '',
        },
      },
      data: { to: [user.email], recipient: user.id },
      processImmediately: true,
    })
  } catch (error) {
    // The plugin throws ImmediateProcessingError when the email was created and queued but not
    // delivered inline, for example because the mail server is down. The email is not lost: it
    // is back to pending with a retry job that runs after the plugin's retryDelay, so the opt-in
    // itself has not failed.
    if (!(error instanceof ImmediateProcessingError)) throw error
    payload.logger.warn(
      { err: error.cause, emailId: error.email.id },
      'Newsletter confirmation could not be sent right away; it stays queued for a retry',
    )
  }
}

/** Opts a member in to or out of the newsletter. The users hook applies the side effects. */
export const setNewsletterSubscription = (payload: Payload, user: User, subscribed: boolean) =>
  payload.update({
    collection: 'users',
    id: user.id,
    data: { newsletter: subscribed },
    user,
    overrideAccess: false,
  })

/** The template of each membership email. */
export const MEMBERSHIP_TEMPLATE_SLUGS = {
  started: TEMPLATES.membershipStarted,
  renewalFailed: TEMPLATES.membershipRenewalFailed,
  cancelled: TEMPLATES.membershipCancelled,
} as const

const MEMBERSHIP_PREHEADERS = {
  started: 'Your studio membership is active.',
  renewalFailed: 'This month’s membership payment was declined.',
  cancelled: 'Your membership is cancelled, and nothing more will be charged.',
} as const

/**
 * Sends one of the three membership emails. src/lib/membership.ts decides which one a change of
 * a subscription calls for. Pass `req` to queue the email in the transaction of that change.
 */
export const sendMembershipEmail = async (
  payload: Payload,
  args: {
    kind: keyof typeof MEMBERSHIP_TEMPLATE_SLUGS
    member: User
    planName: string
    /** Monthly price in cents. */
    amount: number
    renewsOn: string
    nextAttempt: string
    endsOn: string
    req?: PayloadRequest
  },
): Promise<Email> =>
  sendEmail<Email>(payload, {
    template: {
      slug: MEMBERSHIP_TEMPLATE_SLUGS[args.kind],
      variables: {
        ...baseVariables(MEMBERSHIP_PREHEADERS[args.kind]),
        firstName: firstName(args.member),
        planName: args.planName,
        amount: args.amount / 100,
        renewsOn: args.renewsOn,
        nextAttempt: args.nextAttempt,
        endsOn: args.endsOn,
      },
    },
    data: { to: [args.member.email], recipient: args.member.id, priority: 2 },
    queue: MAIL_QUEUES.priority,
    req: args.req,
  })
