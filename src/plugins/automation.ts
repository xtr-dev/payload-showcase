import { randomBytes, randomUUID } from 'crypto'

import {
  CreateDocumentStepTask,
  DeleteDocumentStepTask,
  HttpRequestStepTask,
  ReadDocumentStepTask,
  SendEmailStepTask,
  UpdateDocumentStepTask,
  workflowsPlugin,
} from '@xtr-dev/payload-automation/server'
import type {
  CollectionBeforeChangeHook,
  CollectionConfig,
  Endpoint,
  JobsConfig,
  Plugin,
} from 'payload'

import { anyone, isAdmin, isAdminField } from '@/access'
import { AUTOMATION_QUEUE, automationWorkflows, DEV_WEBHOOK_SECRET } from '@/seed/automation'

import { CancelStaleOrdersStepTask } from './ecommerce'
import { extendCollection } from './utils'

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
 * - "Morning kiln-room report": a scheduled (cron) trigger, every morning at 07:00 studio time;
 *   fired by the plugin's `automation-scheduled-triggers` job task on the `automation` queue,
 *   which `automationJobs` below runs every minute.
 * - "Shop order paid": an orders afterChange hook; logs the order and, when a product in it is
 *   down to its low-stock threshold, warns the admin in their inbox.
 * - "Release unpaid orders": a scheduled trigger every minute with a custom step
 *   (`CancelStaleOrdersStepTask` from src/plugins/ecommerce.ts) that cancels shop orders left
 *   unpaid for 30 minutes, so their stock goes back on sale. Runs that released nothing are
 *   discarded (`discardRunWhen`), so the run history only shows the ones that did.
 *
 * Retries, error handling, run timeouts and `discardRunWhen` are declared in the seed definitions
 * and kept in line with them by the plugin on every boot.
 *
 * Env: AUTOMATION_WEBHOOK_SECRET (the kiln alert webhook secret) and, optionally,
 * PUBLIC_KILN_PAGER_URL (where the alert workflow's HTTP step posts; defaults to this site).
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
 * Fields the automation plugin keeps away from workflows. `accessToken` is a shop order's secret:
 * whoever has it can open the order without signing in, and the ecommerce plugin hides it from the
 * API and the admin panel for everyone, admins included. A hook-triggered workflow is handed the
 * order as server code reads it, with the token, and admins read runs and can write workflows.
 *
 * - The field is named rather than left to `hiddenFields: true`. That option would also take
 *   out `studio-log.booking`, which is only hidden from the public and is useful in runs, which
 *   only admins read.
 * - `hideFromExpressions` also removes the token from what conditions and step inputs are
 *   evaluated against. Without it a workflow could name the field (`{{trigger.doc.accessToken}}`)
 *   and write it into any document. No workflow of the site needs the token.
 *
 * With this the plugin leaves the token out of the stored trigger data, out of step inputs that
 * copy the order, and out of the output of the document steps when they read or write `orders`.
 */
const REDACT_FIELDS = {
  collections: { orders: ['accessToken'] },
  hideFromExpressions: true,
}

/** Keys removed from everything stored on a workflow run, at any depth. See `stripRunSecrets`. */
const RUN_SECRET_KEYS = new Set(REDACT_FIELDS.collections.orders)

/** A copy of `value` without the RUN_SECRET_KEYS, at any depth. */
const withoutRunSecrets = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(withoutRunSecrets)
  // Only plain objects are walked; a Date or other class instance is stored as it is.
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) {
    return value
  }
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !RUN_SECRET_KEYS.has(key))
      .map(([key, child]) => [key, withoutRunSecrets(child)]),
  )
}

/**
 * Covers the one place `redactFields` does not reach: an order that is populated inside a
 * document of another collection. The plugin redacts a step's output by the collection the step
 * works on, and the "Shop order paid" workflow creates a notification, whose `order` relationship
 * comes back populated, token included. So the token is also dropped, under any key path, from
 * every run before it is written.
 *
 * This cleans what a run stores. It does not stop a workflow from reading the token through such
 * a relationship in an expression; the workflows defined in src/seed/automation.ts do not.
 */
const stripRunSecrets: CollectionBeforeChangeHook = ({ data }) =>
  withoutRunSecrets(data) as typeof data

const keepOrderTokensOutOfRuns = extendCollection('workflow-runs', (collection) => ({
  ...collection,
  hooks: {
    ...collection.hooks,
    beforeChange: [...(collection.hooks?.beforeChange ?? []), stripRunSecrets],
  },
}))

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
    ],
    seedWorkflows: automationWorkflows({ webhookSecret }),
    // Runs store `users:<id>` as triggeredBy instead of an email, and keep the acting user out of
    // the stored trigger snapshot.
    stripUserData: true,
    // Look for due scheduled triggers every minute, on the queue automationJobs runs.
    scheduledTriggers: { tick: '* * * * *', queue: AUTOMATION_QUEUE },
    redactFields: REDACT_FIELDS,
  }),
  keepOrderTokensOutOfRuns,
  automationJobs,
]
