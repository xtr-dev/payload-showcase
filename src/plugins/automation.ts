import { randomBytes, randomUUID } from 'crypto'

import type { WorkflowsPluginConfig } from '@xtr-dev/payload-automation'
import {
  CreateDocumentStepTask,
  DeleteDocumentStepTask,
  HttpRequestStepTask,
  ReadDocumentStepTask,
  SendEmailStepTask,
  UpdateDocumentStepTask,
  workflowsPlugin,
} from '@xtr-dev/payload-automation/server'
import type { CollectionConfig, Endpoint, JobsConfig, Plugin, TaskConfig } from 'payload'

import { anyone, isAdmin, isAdminField } from '@/access'
import {
  AUTOMATION_QUEUE,
  automationWorkflows,
  DEV_WEBHOOK_SECRET,
  EMAIL_ADMINS_STEP,
} from '@/seed/automation'

import { ReleaseUnpaidBookingsStepTask } from './billing'
import { CancelStaleOrdersStepTask } from './ecommerce'

/**
 * @xtr-dev/payload-automation
 *
 * Seven code-defined workflows (see src/seed/automation.ts):
 * - "Booking confirmed": a bookings afterChange hook with a JSONata condition; reads the session,
 *   workshop and member, emails a confirmation and writes a studio log entry.
 * - "Kiln temperature alert": a webhook trigger with a hashed secret; calls the site's mock pager
 *   over HTTP (retried up to twice when the pager fails) and logs the alert.
 * - "Opening hours changed": a site-settings afterChange hook.
 * - "Studio digest": a manual trigger, run from server code by admins (src/lib/automation.ts).
 *   Mails the admin who asked through the custom `EmailAdminsStepTask` below.
 * - "Morning kiln-room report": a scheduled (cron) trigger, every morning at 07:00 studio time;
 *   fired by the plugin's `automation-scheduled-triggers` job task on the `automation` queue,
 *   which `automationJobs` below runs every minute. Mails every admin through
 *   `EmailAdminsStepTask`.
 * - "Shop order paid": an orders afterChange hook; logs the order and, when a product in it is
 *   down to its low-stock threshold, warns the admin in their inbox.
 * - "Release unpaid orders": a scheduled trigger every minute with two custom steps.
 *   `CancelStaleOrdersStepTask` (src/plugins/ecommerce.ts) cancels shop orders left unpaid for
 *   30 minutes, so their stock goes back on sale, and `ReleaseUnpaidBookingsStepTask`
 *   (src/plugins/billing.ts) cancels workshop bookings left unpaid for 30 minutes, so their seat
 *   goes back on sale. Runs that released nothing are discarded (`discardRunWhen`), so the run
 *   history only shows the ones that did.
 *
 * Retries, error handling, run timeouts and `discardRunWhen` are declared in the seed definitions
 * and kept in line with them by the plugin on every boot. The plugin stores seeded workflows as
 * published, which they have to be to run; a workflow an admin builds in the panel runs once it
 * is published.
 *
 * None of the seven changes the collection that triggers it, and none is started by another's
 * steps more than one level deep, so the plugin's loop guard keeps its defaults (a workflow never
 * starts itself; a chain of workflows stops after depth 5).
 *
 * Env: AUTOMATION_WEBHOOK_SECRET (the kiln alert webhook secret) and, optionally,
 * PUBLIC_KILN_PAGER_URL (where the alert workflow's HTTP step posts; defaults to this site) and
 * PAYLOAD_AUTOMATION_LOG_LEVEL (the plugin logs warnings and errors only unless this says `info`
 * or `debug`).
 */

/**
 * The kiln alert webhook secret. Development and tests fall back to a public default; a
 * production server without the variable gets a new random secret on every start, so the webhook
 * cannot be called until AUTOMATION_WEBHOOK_SECRET is set. The plugin stores only the secret's
 * hash, and on every boot updates the seeded trigger to the hash of the secret in use, so
 * changing the variable and restarting is enough to rotate it.
 */
const webhookSecret =
  process.env.AUTOMATION_WEBHOOK_SECRET ||
  (process.env.NODE_ENV === 'production' ? randomBytes(32).toString('hex') : DEV_WEBHOOK_SECRET)

/** The studio log: a public timeline that the workflows write to. */
export const StudioLog: CollectionConfig = {
  slug: 'studio-log',
  labels: { singular: 'Studio log entry', plural: 'Studio log' },
  admin: {
    useAsTitle: 'title',
    defaultColumns: ['title', 'source', 'severity', 'createdAt'],
    group: 'Studio',
    description: 'Written by the automation workflows. Shown publicly on /showcase#automation.',
  },
  defaultSort: '-createdAt',
  access: { read: anyone, create: isAdmin, update: isAdmin, delete: isAdmin },
  fields: [
    { name: 'title', type: 'text', required: true },
    {
      name: 'message',
      type: 'textarea',
      admin: { description: 'Public text: keep member names, emails and references out of it.' },
    },
    {
      type: 'row',
      fields: [
        {
          name: 'source',
          type: 'select',
          required: true,
          defaultValue: 'manual',
          options: [
            { label: 'Booking', value: 'booking' },
            { label: 'Kiln webhook', value: 'webhook' },
            { label: 'Site settings', value: 'settings' },
            { label: 'Manual run', value: 'manual' },
            { label: 'Schedule', value: 'schedule' },
            { label: 'Shop order', value: 'order' },
          ],
        },
        {
          name: 'severity',
          type: 'select',
          required: true,
          defaultValue: 'info',
          options: [
            { label: 'Info', value: 'info' },
            { label: 'Warning', value: 'warning' },
          ],
        },
      ],
    },
    {
      name: 'booking',
      type: 'relationship',
      relationTo: 'bookings',
      admin: { position: 'sidebar', description: 'The booking this entry is about, if any.' },
      // The log is public; which booking an entry belongs to is not.
      access: { read: isAdminField },
    },
  ],
}

/**
 * A stand-in for an external paging service, called by the kiln alert workflow's HTTP request
 * step. It has no side effects; it only answers like a pager API would.
 */
const kilnPagerEndpoint: Endpoint = {
  path: '/studio/kiln-pager',
  method: 'post',
  handler: async (req) => {
    let body: { kiln?: unknown } | null = null
    try {
      body = (await req.json?.()) ?? null
    } catch {
      body = null
    }
    return Response.json({
      paged: true,
      onCall: 'Ines (kiln technician)',
      ticket: `PG-${randomUUID().slice(0, 6).toUpperCase()}`,
      kiln: typeof body?.kiln === 'string' ? body.kiln : null,
    })
  },
}

/** Adds the studio log collection and the mock pager endpoint. */
const studioLogPlugin: Plugin = (config) => ({
  ...config,
  collections: [...(config.collections ?? []), StudioLog],
  endpoints: [...(config.endpoints ?? []), kilnPagerEndpoint],
})

/**
 * Points the kiln alert workflow's HTTP step at this site's mock pager, unless
 * PUBLIC_KILN_PAGER_URL is set. Runs in onInit, which Next.js reaches from src/instrumentation.ts
 * when the server starts, after it has stored the port it listens on in `PORT`. The workflow reads
 * the value at run time through JSONata's `$env`, which only exposes `PUBLIC_` variables.
 */
const pagerUrlPlugin: Plugin = (config) => {
  const incomingOnInit = config.onInit
  return {
    ...config,
    onInit: async (payload) => {
      if (!process.env.PUBLIC_KILN_PAGER_URL) {
        const origin = process.env.PORT
          ? `http://localhost:${process.env.PORT}`
          : process.env.NEXT_PUBLIC_SERVER_URL || 'http://localhost:3000'
        process.env.PUBLIC_KILN_PAGER_URL = `${origin}/api/studio/kiln-pager`
      }
      await incomingOnInit?.(payload)
    },
  }
}

/**
 * The internal addresses an HTTP request step may call. Since automation 0.9.0 the step refuses
 * loopback and private addresses, because whoever writes a workflow picks the URL the server
 * calls. The kiln alert workflow calls the site's own mock pager, which `pagerUrlPlugin` above
 * addresses as `localhost`, so the server's loopback has to be allowed or the demo's only HTTP
 * step fails with "Request refused". Both the name and the addresses are listed: the integration
 * tests start their pager on 127.0.0.1. When PUBLIC_KILN_PAGER_URL names another host, that host
 * is allowed too; for a pager on the public internet the entry changes nothing.
 *
 * This also lets a workflow an admin builds call any port on the server's own loopback. A site
 * that runs something private next to its server should point the workflow at a real pager and
 * leave this option out.
 */
const internalHttpHosts = (): string[] => {
  const hosts = new Set(['localhost', '127.0.0.1', '::1'])
  const configured = process.env.PUBLIC_KILN_PAGER_URL
  if (configured && URL.canParse(configured)) {
    // An IPv6 address is written in brackets in a URL and without them in the allow list.
    hosts.add(new URL(configured).hostname.replace(/^\[|\]$/g, ''))
  }
  return [...hosts]
}

/**
 * Runs the automation queue every minute, without dropping other plugins' crons. The plugin's
 * scheduled-triggers task is registered with a Payload `schedule` on this queue; Payload's
 * autoRun handles that schedule (queues the task) and then runs the queue, so scheduled
 * workflows fire at most about a minute after their cron time. Without a runner for this queue
 * they would never fire.
 */
const automationJobs: Plugin = (config) => {
  const jobs: JobsConfig = config.jobs ?? {}
  const autoRun = jobs.autoRun
  const ours = [{ cron: '* * * * *', queue: AUTOMATION_QUEUE }]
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
 * A custom payload-automation step that mails the studio's admins: all of them, or the one whose
 * id is given as `adminId`. The morning report and the studio digest send their email with it.
 *
 * It exists so that no workflow has to be shown an email address in order to send staff mail.
 * A workflow that looked the admins up itself would need `users.email` in `FIELD_POLICY`, and
 * that rule cannot tell an admin from a member, so every workflow could then read every member's
 * address. The built-in send-email step would also keep the addresses: a run stores each step's
 * resolved input (its `to`) and its output (the mail server's answer, which repeats the accepted
 * recipients). This step takes the subject and the text, finds the recipients on the server and
 * returns how many there were, so neither the run nor the job that ran the step holds an
 * address.
 *
 * `adminId` only narrows the recipients among the admins. An id that is not an admin's fails
 * the step, so a workflow cannot use it to mail a member.
 */
export const EmailAdminsStepTask: TaskConfig<typeof EMAIL_ADMINS_STEP> = {
  slug: EMAIL_ADMINS_STEP,
  inputSchema: [
    { name: 'subject', type: 'text', required: true },
    { name: 'text', type: 'textarea', required: true, admin: { description: 'Plain text body.' } },
    {
      name: 'adminId',
      type: 'number',
      admin: {
        description:
          'Mail only the admin with this user id. Leave empty to mail every admin. Fails when the user is not an admin.',
      },
    },
  ],
  outputSchema: [
    {
      name: 'recipients',
      type: 'number',
      admin: { description: 'How many admins the message was sent to.' },
    },
  ],
  handler: async ({ input, req }) => {
    const { subject, text, adminId } = input ?? {}
    if (typeof subject !== 'string' || !subject || typeof text !== 'string' || !text) {
      return { errorMessage: 'A subject and a text are required', state: 'failed' }
    }
    const only = adminId === undefined || adminId === null ? null : Number(adminId)
    if (only !== null && !Number.isFinite(only)) {
      return { errorMessage: 'adminId is not a user id', state: 'failed' }
    }

    // Read with full access whatever the workflow runs as: the addresses never leave this
    // function, and who the admins are is not for the workflow's author to narrow or widen.
    const { docs } = await req.payload.find({
      collection: 'users',
      where: {
        and: [{ role: { equals: 'admin' } }, ...(only === null ? [] : [{ id: { equals: only } }])],
      },
      select: { email: true },
      pagination: false,
      depth: 0,
      overrideAccess: true,
    })
    const addresses = docs.map((admin) => admin.email).filter(Boolean)
    if (only !== null && addresses.length === 0) {
      return { errorMessage: `User ${only} is not a studio admin`, state: 'failed' }
    }
    if (addresses.length === 0) return { output: { recipients: 0 }, state: 'succeeded' }

    try {
      await req.payload.sendEmail({ to: addresses.join(', '), subject, text })
    } catch (error) {
      // A mail server names the address it refuses, and a step's error is stored on the run.
      let message = error instanceof Error ? error.message : 'Failed to send email'
      for (const address of addresses) message = message.replaceAll(address, '[admin]')
      return { errorMessage: message, state: 'failed' }
    }
    return { output: { recipients: addresses.length }, state: 'succeeded' }
  },
}

/**
 * What workflows may see of the site's documents. The plugin applies a collection's rule wherever
 * one of its documents enters a workflow: the trigger document of a hook, the output of the
 * document steps, and documents populated inside either through relationships, at any depth. A
 * field a rule leaves out is absent from stored runs, from step inputs and outputs, from the jobs
 * that run the steps, and from what conditions and step inputs are evaluated against, so no
 * workflow can copy it into another document. That holds for the workflows seeded from code and
 * for the ones admins build in the panel, whatever access they run with.
 *
 * Runs are read by every admin and kept as history, so a collection that a workflow of the site
 * reads gets an allowlist with exactly the fields those workflows use (src/seed/automation.ts).
 * A field added to such a collection later stays hidden until it is listed here. `id`,
 * `createdAt` and `updatedAt` are always kept by the plugin and need no entry.
 *
 * - `orders`: the order number (named in the low-stock warning), the payment status (the trigger
 *   condition of "Shop order paid") and each line's product and quantity (which products to check
 *   and how many pieces were sold). Not listed, and therefore never in a run: `accessToken`,
 *   which opens the order without signing in and which the ecommerce plugin hides from everyone,
 *   admins included; the customer's email address, name and addresses; the amounts.
 * - `bookings`: the status (trigger condition, and what the digest and morning report count),
 *   the session, and the member as an id only, which is all "Booking confirmed" uses. A hook
 *   hands over the booking with its member populated; `member.id` says so on the booking itself
 *   instead of relying on the `users` rule below.
 * - `sessions`: the workshop (to read its title) and the start time.
 * - `workshops`: the title.
 * - `products`: the title and the stock figures the low-stock check compares.
 * - `users`: nothing but the id. No workflow can read an email address, a name or a role from
 *   `users`, directly or through a relationship that points at a user (a booking's member, an
 *   invoice's customer). A workflow can still find users by querying, for instance on `role`: a
 *   query does not need the field to be visible, and "Shop order paid" finds the admin to notify
 *   that way. Mail to the admins goes through `EmailAdminsStepTask` above, which looks their
 *   addresses up itself.
 * - `studio-log`: the title and message, which the digest and morning report email. The log is
 *   public, apart from the booking an entry is about.
 * - `emails` and `notifications`: nothing. The workflows only count them or create them, and both
 *   hold message bodies and recipients.
 * - `site-settings`: the opening hours.
 *
 * Collections no workflow of the site reads have no allowlist: a workflow an admin builds may
 * read them, with that admin's access. Two kinds of field are denied there by name:
 *
 * - Values that work as a credential: a payment's return token (it lets a browser open the order
 *   the payment is for) and the URLs that carry it; a push subscription's endpoint and keys; and
 *   the session id that identifies a guest's cart.
 * - A payment's and a refund's `providerData`, as a whole. Billing keeps the return token and
 *   Stripe's client secret out of it since 0.14, but what is left is the provider's own answer:
 *   with Mollie the customer's name and bank account (`details`) and the link to the payment
 *   page (`_links.checkout`, the same URL as the denied `checkoutUrl`), with Stripe the
 *   PaymentIntent with its receipt email and shipping address. Its keys are the provider's and
 *   change with the provider's API, so a list of the ones to leave out would not stay complete.
 * - The copies of an order's customer details that sit one relationship away from the order: an
 *   invoice's customer and billing address, and the recipients and bodies in the mail outbox.
 *   A membership (`subscriptions`) keeps the same customer details, which it copies onto each of
 *   its invoices, and they are denied there too.
 *   Without these, reading a payment with its invoice would bring back the email address the
 *   `orders` rule leaves out.
 *
 * `hiddenFields` additionally leaves out every field the config itself hides or guards with
 * read access (password hashes and reset tokens, a webhook trigger's secret hash), so a field
 * that is hidden when it is added to a collection is hidden from workflows without an entry here.
 * `hideFromExpressions` makes the denied and hidden fields unreadable in conditions and step
 * inputs as well; fields left out by an allowlist always are.
 *
 * The plugin cannot apply these rules to data it cannot tie to a collection: the data handed to
 * a manual, webhook or scheduled trigger, and the output of custom steps and of the HTTP request
 * step. On this site those carry no document and no address: the digest's manual trigger gets
 * the id of the admin who asked for it, the kiln webhook the controller's reading, the HTTP step
 * the pager's answer, the custom steps that release unpaid orders and bookings return order
 * numbers and booking references only, and
 * the one that mails the admins returns how many it mailed. A
 * custom step that returns documents must clean them itself with the plugin's
 * `applyFieldPolicy`.
 */
export const FIELD_POLICY = {
  collections: {
    orders: { allow: ['orderNumber', 'paymentStatus', 'items.product', 'items.quantity'] },
    bookings: { allow: ['status', 'session', 'member.id'] },
    sessions: { allow: ['workshop', 'startsAt'] },
    workshops: { allow: ['title'] },
    products: { allow: ['title', 'inventory', 'variants.inventory'] },
    users: { allow: [] },
    'studio-log': { allow: ['title', 'message'] },
    emails: { allow: [] },
    notifications: { allow: [] },
    payments: { deny: ['returnToken', 'redirectUrl', 'checkoutUrl', 'providerData'] },
    refunds: { deny: ['providerData'] },
    invoices: { deny: ['customerInfo', 'billingAddress'] },
    subscriptions: { deny: ['customerInfo', 'billingAddress'] },
    'mail-outbox': { deny: ['to', 'cc', 'html', 'text', 'headers'] },
    'push-subscriptions': { deny: ['endpoint', 'p256dh', 'auth'] },
    carts: { deny: ['sessionId'] },
  },
  globals: { 'site-settings': { allow: ['openingHours'] } },
  hiddenFields: true,
  hideFromExpressions: true,
} satisfies NonNullable<WorkflowsPluginConfig['fieldPolicy']>

export const automation: Plugin[] = [
  studioLogPlugin,
  pagerUrlPlugin,
  workflowsPlugin({
    collectionTriggers: { bookings: { afterChange: true }, orders: { afterChange: true } },
    globalTriggers: { 'site-settings': { afterChange: true } },
    steps: [
      HttpRequestStepTask,
      CreateDocumentStepTask,
      ReadDocumentStepTask,
      UpdateDocumentStepTask,
      DeleteDocumentStepTask,
      SendEmailStepTask,
      CancelStaleOrdersStepTask,
      ReleaseUnpaidBookingsStepTask,
      EmailAdminsStepTask,
    ],
    seedWorkflows: automationWorkflows({ webhookSecret }),
    // Runs store `users:<id>` as triggeredBy instead of an email, and keep the acting user out of
    // the stored trigger snapshot.
    stripUserData: true,
    // Look for due scheduled triggers every minute, on the queue automationJobs runs.
    scheduledTriggers: { tick: '* * * * *', queue: AUTOMATION_QUEUE },
    fieldPolicy: FIELD_POLICY,
    httpStep: { allowInternalAddresses: internalHttpHosts() },
    // Whose access a workflow's steps act with is the workflow's "Run as" setting:
    // - The workflows seeded from code run as `system`, with full access. They need it: "Shop
    //   order paid" reads guest orders and "Booking confirmed" writes notifications for members,
    //   in requests made by visitors who may do neither.
    // - A workflow an admin builds in the panel runs as its author, the admin who last saved
    //   it, with that account's access at the time of the run. That is the plugin's default.
    // Nobody may save a `system` workflow through the panel or the API. The site has one staff
    // role, and what an admin may not do is exactly what must stay closed to workflows they
    // write: with full access a read step could search orders on their access token and learn it
    // from the number of matches. Granting this would also not make the seeded workflows
    // editable: the plugin locks those, their triggers and their steps for everyone, whatever
    // this function answers; they are changed in src/seed/automation.ts.
    runAs: { allowSystem: () => false },
  }),
  automationJobs,
]
