import http from 'http'
import type { AddressInfo } from 'net'

import { runScheduledTriggers, triggerWorkflowById } from '@xtr-dev/payload-automation/server'
import { randomUUID } from 'crypto'
import { Cron } from 'croner'
import { createLocalReq, type Endpoint, type Payload, type PayloadRequest } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { runStudioDigest } from '@/lib/automation'
import { addToCart, placeOrder, STALE_ORDER_MINUTES, type ShopOrder } from '@/lib/shop'
import type {
  AutomationTrigger,
  Order,
  Payment,
  User,
  Workflow,
  WorkflowRun,
} from '@/payload-types'
import { FIELD_POLICY } from '@/plugins/automation'
import { seed, type SeedContext } from '@/seed'
import {
  DEV_WEBHOOK_SECRET,
  EMAIL_ADMINS_STEP,
  KILN_ALERT_THRESHOLD_C,
  KILN_ALERT_WEBHOOK_PATH,
  KILN_PAGER_STEP,
  MORNING_REPORT_TIMEZONE,
  WORKFLOW_SLUGS,
} from '@/seed/automation'

import { getTestPayload, type TestPayload } from '../helpers/payload'

/**
 * What workflows can see and do on the site.
 *
 * - The field policy in src/plugins/automation.ts: a run holds the listed fields of an order, a
 *   booking and the documents its steps read, and nothing else of them. In particular an order's
 *   access token and the customer's email address never reach a stored run or a job, whichever
 *   trigger started the run and whatever its steps return.
 * - No workflow sees a user's email address, a member's or an admin's: not by reading `users`,
 *   not through a relationship, and not by mailing the admins, which a custom step does without
 *   showing the workflow who they are.
 * - Run as: the seeded workflows act with full access, a workflow an admin builds acts as that
 *   admin, and nobody can save a full-access workflow through the API.
 *
 * The last test sweeps every run and job this file produced, so the tests before it exist to
 * produce runs through every kind of trigger and step as much as to check their own claims.
 */

let t: TestPayload
let payload: Payload
let ctx: SeedContext
let mara: User

/** Stands in for the site's mock pager, which needs a running HTTP server. */
let pager: http.Server

/** Access tokens of the orders placed in this file. None may appear in a run or a job. */
const tokens: string[] = []
/** Return tokens of their payments, which open the order for a day. Same rule. */
const returnTokens: string[] = []
/** What identifies the customers of those orders. Same rule. */
const customerDetails: string[] = []

const GUEST_EMAIL = 'guest-policy@kiln.test'
const DELIVERY = {
  firstName: 'Guusje',
  lastName: 'Gastvrouw',
  address1: 'Pottenbakkerspad 7',
  city: 'Zandvoort',
  postalCode: '2042 ZZ',
  country: 'NL',
}

const ALWAYS_KEPT = ['createdAt', 'id', 'updatedAt']
const keysOf = (value: unknown): string[] => Object.keys(value as object).sort()

const workflowBySlug = async (slug: string): Promise<Workflow> =>
  (await payload.find({ collection: 'workflows', where: { slug: { equals: slug } }, depth: 1 }))
    .docs[0]

const runsOfWorkflow = async (id: number | string): Promise<WorkflowRun[]> =>
  (
    await payload.find({
      collection: 'workflow-runs',
      where: { workflow: { equals: id } },
      sort: '-createdAt',
      depth: 0,
      limit: 100,
    })
  ).docs

const runsOf = async (slug: string) => runsOfWorkflow((await workflowBySlug(slug)).id)

const relId = (value: unknown) =>
  value && typeof value === 'object' ? (value as { id: number }).id : value

/** What a step of a run returned. Outputs are stored as JSON, so their shape is not typed. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const output = (run: WorkflowRun, slug: string): Record<string, any> =>
  run.stepResults?.find((step) => step.slug === slug)?.output as Record<string, unknown>

const paymentOf = async (order: Pick<Order, 'id'>): Promise<Payment> =>
  (
    await payload.find({
      collection: 'payments',
      where: { order: { equals: order.id } },
      sort: '-createdAt',
      limit: 1,
      depth: 0,
    })
  ).docs[0]

/** Pays a test-provider payment the way its checkout page does. */
const pay = async (payment: Payment): Promise<void> => {
  const process = payload.config.endpoints.find(
    (e: Endpoint) => e.path === '/payload-billing/test/process' && e.method === 'post',
  )!
  const req = await createLocalReq({}, payload)
  req.json = async () => ({
    providerId: payment.providerId,
    scenarioId: 'instant-success',
    method: 'ideal',
  })
  expect((await process.handler(req)).status).toBe(200)
  for (let i = 0; i < 50; i++) {
    const current = await payload.findByID({ collection: 'payments', id: payment.id })
    if (current.status !== payment.status) return
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error(`Payment ${payment.id} was not settled`)
}

/** Places an order for one piece of `title`, as `user` or as a guest. */
const placeOrderFor = async (title: string, user?: User): Promise<ShopOrder> => {
  const session = randomUUID()
  const { docs } = await payload.find({
    collection: 'products',
    where: { title: { equals: title } },
    limit: 1,
  })
  await addToCart(payload, session, { productId: docs[0].id, quantity: 1 })
  const { order } = await placeOrder(payload, session, user ?? null, {
    ...DELIVERY,
    email: user ? undefined : GUEST_EMAIL,
  })
  expect(order.accessToken).toMatch(/^[A-Za-z0-9_-]{43}$/)
  tokens.push(order.accessToken!)
  return order
}

const paidOrder = async (title: string, user?: User): Promise<Order> => {
  const order = await placeOrderFor(title, user)
  const payment = await paymentOf(order)
  expect(payment.returnToken).toBeTruthy()
  returnTokens.push(payment.returnToken!)
  await pay(payment)
  return payload.findByID({ collection: 'orders', id: order.id, depth: 0 })
}

/** Creates a step the way an admin does in the panel: through the API, with access control. */
const stepAs = async (
  user: User,
  type: 'create-document' | 'read-document' | typeof EMAIL_ADMINS_STEP,
  name: string,
  config: Record<string, unknown>,
) =>
  (
    await payload.create({
      collection: 'automation-steps',
      data: { name, type, config },
      user,
      overrideAccess: false,
    })
  ).id

/** The captured mail with this subject, as the server reads the outbox. */
const outboxWithSubject = async (subject: Record<string, string>) =>
  (
    await payload.find({
      collection: 'mail-outbox',
      where: { subject },
      sort: '-createdAt',
      depth: 0,
      limit: 100,
    })
  ).docs

const triggerAs = async (user: User, data: Partial<AutomationTrigger> & { name: string }) =>
  (
    await payload.create({
      collection: 'automation-triggers',
      data: data as AutomationTrigger,
      user,
      overrideAccess: false,
    })
  ).id

/** Starts a workflow through its manual trigger, in a request by `user`. */
const runManually = async (workflow: Workflow, user: User, data: Record<string, unknown> = {}) => {
  const req = await createLocalReq({ user: { ...user, collection: 'users' } }, payload)
  const result = await triggerWorkflowById(payload, String(workflow.id), 'manual', data, req)
  return payload.findByID({ collection: 'workflow-runs', id: result.runId!, depth: 0 })
}

beforeAll(async () => {
  pager = http.createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ paged: true, onCall: 'Ines (kiln technician)', ticket: 'PG-TEST1' }))
    })
  })
  await new Promise<void>((resolve) => pager.listen(0, '127.0.0.1', resolve))
  process.env.PUBLIC_KILN_PAGER_URL = `http://127.0.0.1:${(pager.address() as AddressInfo).port}/`

  t = await getTestPayload()
  payload = t.payload
  ctx = await seed(payload)
  mara = ctx.members[0]
  customerDetails.push(GUEST_EMAIL, DELIVERY.lastName, DELIVERY.address1, DELIVERY.postalCode)
})

afterAll(async () => {
  await t?.cleanup()
  await new Promise((resolve) => pager?.close(resolve))
})

describe('seeded workflows', () => {
  it('run with full access and stay locked, for admins too', async () => {
    const { docs } = await payload.find({ collection: 'workflows', limit: 20, depth: 0 })
    expect(docs).toHaveLength(Object.keys(WORKFLOW_SLUGS).length)
    expect(docs.map((workflow) => [workflow.readOnly, workflow.runAs])).toEqual(
      docs.map(() => [true, 'system']),
    )

    // Not editable through the API, by anyone: the plugin's read-only lock comes before any
    // question of who may save a full-access workflow.
    const seeded = await workflowBySlug(WORKFLOW_SLUGS.orderPaid)
    await expect(
      payload.update({
        collection: 'workflows',
        id: seeded.id,
        data: { description: 'Edited by an admin' },
        user: ctx.admin,
        overrideAccess: false,
      }),
    ).rejects.toThrow()
    // Nor by taking over what it does: its steps are locked with it.
    const step = (seeded.steps![0].step as { id: number }).id
    await expect(
      payload.update({
        collection: 'automation-steps',
        id: step,
        data: { config: { collectionSlug: 'orders' } },
        user: ctx.admin,
        overrideAccess: false,
      }),
    ).rejects.toThrow()
    expect((await workflowBySlug(WORKFLOW_SLUGS.orderPaid)).description).toBe(seeded.description)
  })

  it('show a workflow the listed fields of an order and nothing else', async () => {
    // Clay is under its low-stock threshold, so the run also creates the admin's notification,
    // whose `order` relationship comes back populated.
    const order = await paidOrder('Stoneware clay 5 kg', mara)
    expect(order.customerEmail).toBe(mara.email)

    const [run] = await runsOf(WORKFLOW_SLUGS.orderPaid)
    expect(run.status).toBe('completed')
    expect(run.runAs).toBe('system')
    expect(run.stepResults?.map((step) => [step.slug, step.status])).toEqual([
      ['read-products', 'succeeded'],
      ['find-admin', 'succeeded'],
      ['write-studio-log', 'succeeded'],
      ['warn-low-stock', 'succeeded'],
    ])

    const allowed = [...ALWAYS_KEPT, 'items', 'orderNumber', 'paymentStatus'].sort()
    const trigger = run.triggerData as { doc: Order; previousDoc: Order }
    for (const doc of [trigger.doc, trigger.previousDoc]) {
      expect(keysOf(doc)).toEqual(allowed)
      expect(doc.items.map(keysOf)).toEqual([['id', 'product', 'quantity']])
    }
    expect(trigger.doc).toMatchObject({
      id: order.id,
      orderNumber: order.orderNumber,
      paymentStatus: 'paid',
      items: [{ quantity: 1 }],
    })
    expect(trigger.previousDoc.paymentStatus).toBe('pending')

    // The documents the steps read and wrote are cut down by their own collection's rule.
    expect(keysOf(output(run, 'read-products').docs[0])).toEqual(
      [...ALWAYS_KEPT, 'inventory', 'title', 'variants'].sort(),
    )
    // The admin to warn was found by a query on `role`; the run holds their id and no more.
    expect(output(run, 'find-admin').doc.id).toBe(ctx.admin.id)
    expect(keysOf(output(run, 'find-admin').doc)).toEqual(ALWAYS_KEPT)
    expect(keysOf(output(run, 'write-studio-log').doc)).toEqual(
      [...ALWAYS_KEPT, 'message', 'title'].sort(),
    )
    expect(keysOf(output(run, 'warn-low-stock').doc)).toEqual(ALWAYS_KEPT)

    for (const hidden of [
      order.accessToken!,
      mara.email,
      ctx.admin.email,
      DELIVERY.lastName,
      DELIVERY.address1,
    ]) {
      expect(JSON.stringify(run)).not.toContain(hidden)
    }

    // The workflow still did its work with what it was shown.
    const { docs: warnings } = await payload.find({
      collection: 'notifications',
      where: { order: { equals: order.id }, channel: { equals: 'orders' } },
      depth: 0,
    })
    expect(warnings).toHaveLength(1)
    expect(warnings[0].recipient).toBe(ctx.admin.id)
    expect(JSON.stringify(warnings[0].message)).toContain(`After order ${order.orderNumber}`)
  })

  it('show a workflow the listed fields of a booking and nothing else', async () => {
    const booking = ctx.bookings.find((b) => relId(b.member) === mara.id && b.status === 'pending')!
    await payload.update({ collection: 'bookings', id: booking.id, data: { status: 'paid' } })

    const [run] = await runsOf(WORKFLOW_SLUGS.bookingConfirmed)
    expect(run.status).toBe('completed')
    expect(run.stepResults?.every((step) => step.status === 'succeeded')).toBe(true)
    const trigger = run.triggerData as { doc: Record<string, unknown> }
    expect(keysOf(trigger.doc)).toEqual([...ALWAYS_KEPT, 'member', 'session', 'status'].sort())
    // The hook hands over the member populated; the run keeps who it is, not their address.
    expect(trigger.doc.member).toEqual({ id: mara.id })
    expect(trigger.doc.status).toBe('paid')

    expect(keysOf(output(run, 'read-session').doc)).toEqual(
      [...ALWAYS_KEPT, 'startsAt', 'workshop'].sort(),
    )
    // Workshops have drafts; the plugin keeps `_status` with the always-kept fields.
    expect(keysOf(output(run, 'read-workshop').doc)).toEqual(
      [...ALWAYS_KEPT, '_status', 'title'].sort(),
    )
    // The confirmation email was found, and none of it (recipient, body) is in the run.
    const found = output(run, 'find-confirmation-email')
    expect(found.totalDocs).toBe(1)
    expect(keysOf(found.docs[0])).toEqual(ALWAYS_KEPT)
    expect(JSON.stringify(run)).not.toContain(booking.reference)
    expect(JSON.stringify(run)).not.toContain(mara.email)
  })
})

describe('a workflow built by an admin', () => {
  /** A second admin, so that "the author" is someone other than the seeded admin. */
  let ines: User
  let workflow: Workflow

  beforeAll(async () => {
    ines = await payload.create({
      collection: 'users',
      data: { name: 'Ines', email: 'ines-admin@kiln.test', password: 'password123', role: 'admin' },
    })
  })

  it('runs as the admin who saved it, and sees no more of an order than a seeded one', async () => {
    const order = await paidOrder('Breakfast bowl')
    const payment = await paymentOf(order)

    // Every way a workflow could get at the order: the trigger document by field name and as a
    // whole, reading the order again, and reaching it through the documents that point at it.
    const readOrder = await stepAs(ines, 'read-document', 'Probe: read order', {
      collectionSlug: 'orders',
      id: '{{trigger.doc.id}}',
      depth: 2,
    })
    const readPayment = await stepAs(ines, 'read-document', 'Probe: read payment', {
      collectionSlug: 'payments',
      where: { order: { equals: '{{trigger.doc.id}}' } },
      depth: 2,
    })
    const readEmails = await stepAs(ines, 'read-document', 'Probe: read emails', {
      collectionSlug: 'emails',
      where: { order: { equals: '{{trigger.doc.id}}' } },
      depth: 2,
    })
    const writeLog = await stepAs(ines, 'create-document', 'Probe: write log', {
      collectionSlug: 'studio-log',
      data: {
        title: 'Policy probe',
        source: 'manual',
        message:
          '{{"number:" & trigger.doc.orderNumber & " token:" & $string(trigger.doc.accessToken) & ' +
          '$string(steps.`read-order`.output.doc.accessToken) & ' +
          '$string(steps.`read-payment`.output.docs[0].order.accessToken) & ' +
          '" email:" & $string(trigger.doc.customerEmail) & ' +
          '$string(steps.`read-payment`.output.docs[0].order.customerEmail) & ' +
          '" return:" & $string(steps.`read-payment`.output.docs[0].returnToken) & ' +
          '" whole:" & $string(trigger) & $string(steps)}}',
      },
    })
    const trigger = await triggerAs(ines, {
      name: 'Probe: order changed',
      type: 'collection-hook',
      collectionSlug: 'orders',
      hook: 'afterChange',
    })
    workflow = await payload.create({
      collection: 'workflows',
      data: {
        name: 'Policy probe',
        enabled: true,
        _status: 'published',
        triggers: [trigger],
        steps: [
          { step: readOrder, slug: 'read-order' },
          { step: readPayment, slug: 'read-payment' },
          { step: readEmails, slug: 'read-emails' },
          {
            step: writeLog,
            slug: 'write-log',
            dependencies: [
              { slug: 'read-order' },
              { slug: 'read-payment' },
              { slug: 'read-emails' },
            ],
          },
        ],
      },
      user: ines,
      overrideAccess: false,
    })
    // Nothing was asked for: a workflow saved through the API runs as its author.
    expect(workflow.runAs).toBe('author')
    expect(workflow.runAsAuthor).toMatchObject({ relationTo: 'users' })

    try {
      // The seeded admin changes the order; the workflow still acts as Ines, who saved it.
      await payload.update({
        collection: 'orders',
        id: order.id,
        data: { notes: 'Fragile' },
        user: ctx.admin,
        overrideAccess: false,
      })
    } finally {
      await payload.update({ collection: 'workflows', id: workflow.id, data: { enabled: false } })
    }

    const runs = await runsOfWorkflow(workflow.id)
    expect(runs).toHaveLength(1)
    const [run] = runs
    expect(run.status).toBe('completed')
    expect(run.runAs).toBe('author')
    expect(run.runAsUser).toEqual({ relationTo: 'users', value: String(ines.id) })
    expect(run.stepResults?.map((step) => step.status)).toEqual(Array(4).fill('succeeded'))

    // The run saw the order: the listed fields, in the trigger and in both documents read.
    const listed = [...ALWAYS_KEPT, 'items', 'orderNumber', 'paymentStatus'].sort()
    expect(keysOf((run.triggerData as { doc: Order }).doc)).toEqual(listed)
    expect(keysOf(output(run, 'read-order').doc)).toEqual(listed)
    const readPaymentDoc = output(run, 'read-payment').docs[0]
    expect(readPaymentDoc.id).toBe(payment.id)
    expect(keysOf(readPaymentDoc.order)).toEqual(listed)
    expect(readPaymentDoc.order.orderNumber).toBe(order.orderNumber)
    // The payment has no allowlist, only its credentials are denied.
    expect(readPaymentDoc.amount).toBe(payment.amount)
    expect(readPaymentDoc).not.toHaveProperty('returnToken')
    expect(readPaymentDoc).not.toHaveProperty('redirectUrl')
    expect(readPaymentDoc).not.toHaveProperty('providerData')
    expect(output(run, 'read-emails').totalDocs).toBeGreaterThan(0)
    expect(output(run, 'read-emails').docs.map(keysOf)).toEqual(
      output(run, 'read-emails').docs.map(() => ALWAYS_KEPT),
    )

    // And no expression could name what the policy leaves out.
    const { docs: log } = await payload.find({
      collection: 'studio-log',
      where: { title: { equals: 'Policy probe' } },
    })
    expect(log).toHaveLength(1)
    expect(log[0].message).toMatch(
      new RegExp(`^number:${order.orderNumber} token: email: return: whole:\\{`),
    )
    for (const secret of [order.accessToken!, payment.returnToken!, GUEST_EMAIL]) {
      expect(log[0].message).not.toContain(secret)
      expect(JSON.stringify(run)).not.toContain(secret)
    }
  })

  it('is refused what its author may not do', async () => {
    // An admin cannot read an order's access token, so cannot search on it either. With full
    // access this step would tell a workflow, one query at a time, what the token is.
    const guess = await stepAs(ines, 'read-document', 'Probe: guess token', {
      collectionSlug: 'orders',
      where: { accessToken: { like: 'a' } },
    })
    const manual = await triggerAs(ines, { name: 'Probe: by hand', type: 'manual' })
    const guessing = await payload.create({
      collection: 'workflows',
      data: {
        name: 'Token guess',
        enabled: true,
        _status: 'published',
        triggers: [manual],
        steps: [{ step: guess, slug: 'guess' }],
      },
      user: ines,
      overrideAccess: false,
    })
    const run = await runManually(guessing, ines)
    expect(run.status).toBe('failed')
    expect(run.stepResults?.[0]).toMatchObject({ slug: 'guess', status: 'failed' })
    expect(run.stepResults?.[0].error).toContain('accessToken')
    expect(run.stepResults?.[0].output ?? null).toBeNull()
  })

  it('acts with the access its author has when it runs, not when it was saved', async () => {
    const writeLog = await stepAs(ines, 'create-document', 'Probe: note', {
      collectionSlug: 'studio-log',
      data: { title: 'Note by a workflow', source: 'manual' },
    })
    const manual = await triggerAs(ines, { name: 'Probe: note by hand', type: 'manual' })
    const noting = await payload.create({
      collection: 'workflows',
      data: {
        name: 'Note taker',
        enabled: true,
        _status: 'published',
        triggers: [manual],
        steps: [{ step: writeLog, slug: 'note' }],
      },
      user: ines,
      overrideAccess: false,
    })
    const notes = async () =>
      (
        await payload.count({
          collection: 'studio-log',
          where: { title: { equals: 'Note by a workflow' } },
        })
      ).totalDocs

    // Whoever starts it, the run acts as Ines: an admin, who may write to the studio log.
    expect((await runManually(noting, ctx.admin)).status).toBe('completed')
    expect(await notes()).toBe(1)

    // Ines stops being an admin. Members cannot write to the studio log, so neither can the
    // workflow she left behind, even when an admin starts it.
    await payload.update({ collection: 'users', id: ines.id, data: { role: 'member' } })
    const refused = await runManually(noting, ctx.admin)
    expect(refused.status).toBe('failed')
    expect(refused.runAs).toBe('author')
    expect(refused.stepResults?.[0].error).toMatch(
      new RegExp(
        `runs as its author \\(users:${ines.id}\\), who may not create documents in "studio-log"`,
      ),
    )
    expect(await notes()).toBe(1)
  })

  it('gets no email address from users, read directly or reached through a relationship', async () => {
    const everyone = (await payload.find({ collection: 'users', depth: 0, pagination: false })).docs
    expect(everyone.length).toBeGreaterThan(ctx.members.length)
    const invoices = await payload.find({
      collection: 'invoices',
      where: { customer: { equals: mara.id } },
      depth: 0,
    })
    expect(invoices.totalDocs).toBeGreaterThan(0)

    // The seeded admin may read every user and every invoice, so access control is not what
    // keeps the addresses out of this run.
    const readUsers = await stepAs(ctx.admin, 'read-document', 'Probe: read users', {
      collectionSlug: 'users',
      limit: 200,
      depth: 2,
    })
    const readOneUser = await stepAs(ctx.admin, 'read-document', 'Probe: read one user', {
      collectionSlug: 'users',
      id: mara.id,
      depth: 2,
    })
    const readInvoices = await stepAs(ctx.admin, 'read-document', 'Probe: read invoices', {
      collectionSlug: 'invoices',
      where: { customer: { equals: mara.id } },
      depth: 2,
    })
    const readBookings = await stepAs(ctx.admin, 'read-document', 'Probe: read bookings', {
      collectionSlug: 'bookings',
      where: { member: { equals: mara.id } },
      depth: 2,
    })
    const writeLog = await stepAs(ctx.admin, 'create-document', 'Probe: write addresses', {
      collectionSlug: 'studio-log',
      data: {
        title: 'Address probe',
        source: 'manual',
        message:
          '{{"users:" & $string($count(steps.`read-users`.output.docs)) & ' +
          '" emails:" & $join(steps.`read-users`.output.docs.email, ",") & ' +
          '$string(steps.`read-user`.output.doc.email) & ' +
          '$string(steps.`read-invoices`.output.docs[0].customer.email) & ' +
          '$string(steps.`read-bookings`.output.docs[0].member.email) & ' +
          '" names:" & $join(steps.`read-users`.output.docs.name, ",") & ' +
          '" whole:" & $string(steps)}}',
      },
    })
    const manual = await triggerAs(ctx.admin, { name: 'Probe: addresses by hand', type: 'manual' })
    const probing = await payload.create({
      collection: 'workflows',
      data: {
        name: 'Address probe',
        enabled: true,
        _status: 'published',
        triggers: [manual],
        steps: [
          { step: readUsers, slug: 'read-users' },
          { step: readOneUser, slug: 'read-user' },
          { step: readInvoices, slug: 'read-invoices' },
          { step: readBookings, slug: 'read-bookings' },
          {
            step: writeLog,
            slug: 'write-log',
            dependencies: [
              { slug: 'read-users' },
              { slug: 'read-user' },
              { slug: 'read-invoices' },
              { slug: 'read-bookings' },
            ],
          },
        ],
      },
      user: ctx.admin,
      overrideAccess: false,
    })
    const run = await runManually(probing, ctx.admin)
    expect(run.status).toBe('completed')
    expect(run.stepResults?.map((step) => step.status)).toEqual(Array(5).fill('succeeded'))

    // The workflow did read the users, all of them: it got who they are and nothing about them.
    const users = output(run, 'read-users').docs as Record<string, unknown>[]
    expect(users.map((user) => user.id).sort()).toEqual(everyone.map((user) => user.id).sort())
    expect(users.map(keysOf)).toEqual(users.map(() => ALWAYS_KEPT))
    expect(output(run, 'read-user').doc).toMatchObject({ id: mara.id })
    expect(keysOf(output(run, 'read-user').doc)).toEqual(ALWAYS_KEPT)

    // Reached through a relationship, a user is cut down the same way.
    const invoice = output(run, 'read-invoices').docs[0]
    expect(invoice.customer).toMatchObject({ id: mara.id })
    expect(keysOf(invoice.customer)).toEqual(ALWAYS_KEPT)
    expect(invoice).not.toHaveProperty('customerInfo')
    const booking = output(run, 'read-bookings').docs[0]
    expect(booking.member).toEqual({ id: mara.id })

    // And no expression could name an address or a name.
    const { docs: log } = await payload.find({
      collection: 'studio-log',
      where: { title: { equals: 'Address probe' } },
    })
    expect(log).toHaveLength(1)
    expect(log[0].message).toMatch(new RegExp(`^users:${everyone.length} emails: names: whole:\\{`))
    for (const user of everyone) {
      expect(log[0].message).not.toContain(user.email)
      expect(JSON.stringify(run)).not.toContain(user.email)
    }
  })

  it('can mail the admins without learning who they are, and nobody else', async () => {
    const manual = await triggerAs(ctx.admin, { name: 'Probe: mail by hand', type: 'manual' })
    const mailing = async (name: string, subject: string, adminId?: number) =>
      payload.create({
        collection: 'workflows',
        data: {
          name,
          enabled: true,
          _status: 'published',
          triggers: [manual],
          steps: [
            {
              step: await stepAs(ctx.admin, EMAIL_ADMINS_STEP, name, {
                subject,
                text: 'Sent by a workflow an admin built.',
                ...(adminId === undefined ? {} : { adminId }),
              }),
              slug: 'mail',
            },
          ],
        },
        user: ctx.admin,
        overrideAccess: false,
      })
    const admins = (
      await payload.find({
        collection: 'users',
        where: { role: { equals: 'admin' } },
        depth: 0,
        pagination: false,
      })
    ).docs

    const toAll = await runManually(await mailing('Mail the admins', 'Probe: to admins'), ctx.admin)
    expect(toAll.status).toBe('completed')
    expect(output(toAll, 'mail')).toEqual({ recipients: admins.length })
    const [delivered] = await outboxWithSubject({ equals: 'Probe: to admins' })
    expect([...delivered.to].sort()).toEqual(admins.map((admin) => admin.email).sort())
    for (const admin of admins) expect(JSON.stringify(toAll)).not.toContain(admin.email)

    // The step narrows its recipients to one admin, never to someone who is not one.
    const toMember = await runManually(
      await mailing('Mail a member', 'Probe: to a member', mara.id),
      ctx.admin,
    )
    expect(toMember.status).toBe('failed')
    expect(toMember.stepResults?.[0].error).toContain(`User ${mara.id} is not a studio admin`)
    expect(await outboxWithSubject({ equals: 'Probe: to a member' })).toEqual([])
    expect(JSON.stringify(toMember)).not.toContain(mara.email)
  })

  it('cannot be given full access by an admin', async () => {
    const manual = await triggerAs(ctx.admin, { name: 'Probe: system by hand', type: 'manual' })
    const data = {
      name: 'Wants full access',
      enabled: true,
      _status: 'published' as const,
      triggers: [manual],
      steps: [],
    }
    await expect(
      payload.create({
        collection: 'workflows',
        data: { ...data, runAs: 'system' },
        user: ctx.admin,
        overrideAccess: false,
      }),
    ).rejects.toMatchObject({ data: { errors: [expect.objectContaining({ path: 'runAs' })] } })

    const own = await payload.create({
      collection: 'workflows',
      data,
      user: ctx.admin,
      overrideAccess: false,
    })
    expect(own.runAs).toBe('author')
    await expect(
      payload.update({
        collection: 'workflows',
        id: own.id,
        data: { runAs: 'system' },
        user: ctx.admin,
        overrideAccess: false,
      }),
    ).rejects.toMatchObject({ data: { errors: [expect.objectContaining({ path: 'runAs' })] } })
    // Everything else about a workflow stays open to admins.
    const renamed = await payload.update({
      collection: 'workflows',
      id: own.id,
      data: { name: 'Has what its author has' },
      user: ctx.admin,
      overrideAccess: false,
    })
    expect(renamed).toMatchObject({ name: 'Has what its author has', runAs: 'author' })
  })
})

describe('triggers and steps the field policy does not reach', () => {
  it('manual trigger: the digest stores who asked for it as an id, and mails only them', async () => {
    const summary = await runStudioDigest(payload, ctx.admin)
    expect(summary.status).toBe('completed')
    expect(summary.emailed).toBe(true)
    const run = await payload.findByID({ collection: 'workflow-runs', id: summary.id, depth: 0 })
    expect((run.triggerData as { data: unknown }).data).toEqual({
      requestedBy: ctx.admin.id,
      requestedAt: expect.any(String),
    })
    expect(output(run, 'email-digest')).toEqual({ recipients: 1 })
    expect(JSON.stringify(run)).not.toContain(ctx.admin.email)

    const [delivered] = await outboxWithSubject({ equals: 'Kiln & Co. studio digest' })
    expect(delivered.to).toEqual([ctx.admin.email])
  })

  it('webhook trigger and HTTP step: the kiln alert stores the reading and the pager’s answer', async () => {
    const endpoint = payload.config.endpoints.find(
      (e) => e.path === '/automation/webhooks/:webhookPath',
    ) as Endpoint
    const reading = { kiln: 'Big Bertha', temperatureC: KILN_ALERT_THRESHOLD_C + 30 }
    const req = (await createLocalReq(
      {
        req: {
          headers: new Headers({ 'x-webhook-secret': DEV_WEBHOOK_SECRET }),
          routeParams: { webhookPath: KILN_ALERT_WEBHOOK_PATH },
          url: `http://localhost/api/automation/webhooks/${KILN_ALERT_WEBHOOK_PATH}`,
          json: async () => reading,
        } as Partial<PayloadRequest>,
      },
      payload,
    )) as PayloadRequest
    expect((await endpoint.handler(req)).status).toBe(200)

    const [run] = await runsOf(WORKFLOW_SLUGS.kilnAlert)
    expect(run.status).toBe('completed')
    expect((run.triggerData as { doc: unknown }).doc).toEqual(reading)
    expect(output(run, KILN_PAGER_STEP).data).toEqual({
      paged: true,
      onCall: 'Ines (kiln technician)',
      ticket: 'PG-TEST1',
    })
    expect(JSON.stringify(run)).not.toContain(DEV_WEBHOOK_SECRET)
  })

  it('scheduled triggers and the custom steps: order numbers and a recipient count only', async () => {
    // An order that was never paid, old enough for "Release unpaid orders" to cancel it.
    const unpaid = await placeOrderFor('Breakfast bowl')
    await payload.db.updateOne({
      collection: 'orders',
      id: unpaid.id,
      data: { createdAt: new Date(Date.now() - (STALE_ORDER_MINUTES + 5) * 60_000).toISOString() },
    })

    // A second admin, so that "the admins" is more than the one the seed creates.
    await payload.create({
      collection: 'users',
      data: { name: 'Noor', email: 'noor-admin@kiln.test', password: 'password123', role: 'admin' },
    })

    // The next 07:00 studio time is due for the morning report, and for the every-minute
    // release as well.
    const report = await workflowBySlug(WORKFLOW_SLUGS.morningReport)
    const trigger = report.triggers![0] as AutomationTrigger
    const occurrence = new Cron(trigger.schedule!, { timezone: MORNING_REPORT_TIMEZONE }).nextRun(
      new Date(trigger.lastFiredAt!),
    )!
    await runScheduledTriggers(payload, { now: new Date(occurrence.getTime() + 30_000) })

    const [released] = await runsOf(WORKFLOW_SLUGS.releaseUnpaidOrders)
    expect(released.status).toBe('completed')
    expect(keysOf(released.triggerData)).not.toContain('doc')
    expect(output(released, 'cancel-unpaid-orders')).toEqual({
      cancelled: 1,
      orderNumbers: [unpaid.orderNumber],
    })

    const [morning] = await runsOf(WORKFLOW_SLUGS.morningReport)
    expect(morning.status).toBe('completed')
    expect(morning.stepResults?.map((step) => [step.slug, step.status])).toEqual([
      ['find-classes-today', 'succeeded'],
      ['count-pending-bookings', 'succeeded'],
      ['write-studio-log', 'succeeded'],
      ['email-admins', 'succeeded'],
    ])

    // The report reached every admin, in one message.
    const admins = (
      await payload.find({
        collection: 'users',
        where: { role: { equals: 'admin' } },
        depth: 0,
        pagination: false,
      })
    ).docs
    expect(admins.length).toBeGreaterThanOrEqual(2)
    const reports = await outboxWithSubject({ like: 'Morning report:' })
    expect(reports).toHaveLength(1)
    expect([...reports[0].to].sort()).toEqual(admins.map((admin) => admin.email).sort())
    expect(reports[0].text).toContain('waiting for payment.')

    // The run knows what was sent and to how many, not to whom.
    const emailStep = morning.stepResults!.find((step) => step.slug === 'email-admins')!
    expect(emailStep.input).toEqual({ subject: reports[0].subject, text: reports[0].text })
    expect(emailStep.output).toEqual({ recipients: admins.length })
    for (const admin of admins) expect(JSON.stringify(morning)).not.toContain(admin.email)
  })
})

describe('everything stored about runs', () => {
  it('holds no order token, no customer details and no email address of any user', async () => {
    expect(tokens.length).toBeGreaterThanOrEqual(3)
    expect(returnTokens.length).toBeGreaterThanOrEqual(2)

    // Read as the server reads them, without access control or field access in the way.
    const runs = await payload.find({ collection: 'workflow-runs', depth: 0, limit: 0 })
    const ranWorkflows = new Set(runs.docs.map((run) => run.workflow))
    for (const slug of Object.values(WORKFLOW_SLUGS)) {
      if (slug === WORKFLOW_SLUGS.openingHours) continue
      expect(ranWorkflows, slug).toContain((await workflowBySlug(slug)).id)
    }
    const jobs = await payload.find({ collection: 'payload-jobs', depth: 0, limit: 0 })

    const stored = JSON.stringify(runs.docs) + JSON.stringify(jobs.docs)
    expect(tokens.filter((token) => stored.includes(token))).toEqual([])
    expect(returnTokens.filter((token) => stored.includes(token))).toEqual([])
    expect(customerDetails.filter((detail) => stored.includes(detail))).toEqual([])
    // Members and admins alike, the admins the morning report and the digest were mailed to
    // included.
    const users = (await payload.find({ collection: 'users', depth: 0, pagination: false })).docs
    expect(users.some((user) => user.role === 'admin')).toBe(true)
    expect(users.some((user) => user.role === 'member')).toBe(true)
    expect(users.map((user) => user.email).filter((email) => stored.includes(email))).toEqual([])
    expect(stored).not.toMatch(/"email\\?":/)
    // No document kept either field under its own name with some other value. (The name
    // `accessToken` itself is stored once, as the query of the step that was refused.)
    expect(stored).not.toMatch(/"accessToken\\?":\s*\\?"/)
    expect(stored).not.toMatch(/"customerEmail\\?":/)
    // The policy the site runs with is the one these tests describe.
    expect(FIELD_POLICY.collections.orders.allow).toEqual([
      'orderNumber',
      'paymentStatus',
      'items.product',
      'items.quantity',
    ])
    expect(FIELD_POLICY.collections.users.allow).toEqual([])
  })
})
