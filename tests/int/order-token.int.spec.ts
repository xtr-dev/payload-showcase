import { GRAPHQL_POST } from '@payloadcms/next/routes'
import { processEmails } from '@xtr-dev/payload-mailing'
import { randomUUID } from 'crypto'
import {
  createLocalReq,
  handleEndpoints,
  type CollectionSlug,
  type Endpoint,
  type Payload,
  type SendEmailOptions,
} from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { getMailboxMessage } from '@/lib/mailbox'
import { MAIL_QUEUES, TEMPLATES } from '@/lib/mailing'
import { MAIL_OUTBOX_SLUG } from '@/lib/mailOutbox'
import {
  ORDER_GRANT_COOKIE,
  ORDER_GRANT_TTL_SECONDS,
  ORDER_TOKEN_PLACEHOLDER,
  fillOrderLinks,
  orderGrantCookie,
  orderPath,
  ordersWithPlaceholder,
  redactOrderLinks,
  signOrderGrant,
  verifyOrderGrant,
} from '@/lib/orderLinks'
import {
  addToCart,
  getOrderForPaymentReturn,
  getOrderForVisitor,
  ORDER_RETURN_WINDOW_MS,
  placeOrder,
  type ShopOrder,
} from '@/lib/shop'
import type { Email, Order, Payment, User } from '@/payload-types'
import { resolveOrderToken } from '@/plugins/mailing'
import { seed, type SeedContext } from '@/seed'
import { SEED_USERS } from '@/seed/data'

import { getTestPayload, type TestPayload } from '../helpers/payload'

/**
 * A shop order's access token opens the order without signing in, and the ecommerce plugin hides
 * it from the API and the admin panel for everyone. These tests check that the site does not hand
 * it to admins some other way (through the payment's return URL, the stored order emails or the
 * demo mailbox) while guests and members still reach their order after paying and from the emails.
 */

let t: TestPayload
let payload: Payload
let ctx: SeedContext
let mara: User
let jonas: User
/** A REST/GraphQL session of the seeded admin. */
let adminJwt: string
/** Access tokens of every order placed in this file, for the sweep at the end. */
const tokens: string[] = []

/** The mailing plugin's stored stand-in for the `orderToken` send-time variable. */
const SEND_TIME_PLACEHOLDER = /~~send-time\.orderToken\.[0-9a-f]+~~/

const DELIVERY = {
  firstName: 'Guus',
  lastName: 'Gast',
  address1: 'Vloedlijnpad 7',
  city: 'Zandvoort',
  postalCode: '2042 SD',
  country: 'NL',
}

beforeAll(async () => {
  t = await getTestPayload()
  payload = t.payload
  ctx = await seed(payload)
  ;[mara, jonas] = ctx.members
  const login = await payload.login({
    collection: 'users',
    data: { email: SEED_USERS.admin.email, password: SEED_USERS.admin.password },
  })
  adminJwt = login.token!
})

afterAll(async () => {
  await t?.cleanup()
})

/** Calls the REST API the way a signed-in admin's browser or script would. */
const restAsAdmin = async (
  path: string,
  write?: { method: 'PATCH' | 'POST'; body: unknown },
): Promise<{ status: number; body: string }> => {
  const res = await handleEndpoints({
    config: payload.config,
    request: new Request(`http://localhost/api${path}`, {
      method: write?.method ?? 'GET',
      headers: {
        Authorization: `JWT ${adminJwt}`,
        ...(write ? { 'Content-Type': 'application/json' } : {}),
      },
      body: write ? JSON.stringify(write.body) : undefined,
    }),
  })
  return { status: res.status, body: await res.text() }
}

/** Runs a GraphQL query as the signed-in admin. */
const graphqlAsAdmin = async (query: string): Promise<{ status: number; body: string }> => {
  const res = await GRAPHQL_POST(payload.config)(
    new Request('http://localhost/api/graphql', {
      method: 'POST',
      headers: { Authorization: `JWT ${adminJwt}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query }),
    }),
  )
  return { status: res.status, body: await res.text() }
}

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

/** Places an order for one breakfast bowl, as `user` or as a guest with `email`. */
const order = async ({ user, email }: { user?: User; email?: string }): Promise<ShopOrder> => {
  const session = randomUUID()
  const { docs } = await payload.find({
    collection: 'products',
    where: { title: { equals: 'Breakfast bowl' } },
    limit: 1,
  })
  await addToCart(payload, session, { productId: docs[0].id, quantity: 1 })
  const placed = await placeOrder(payload, session, user ?? null, { ...DELIVERY, email })
  expect(placed.order.accessToken).toMatch(/^[A-Za-z0-9_-]{43}$/)
  tokens.push(placed.order.accessToken!)
  // Nothing checkout hands back to the browser carries the token.
  expect(placed.redirectTo).not.toContain(placed.order.accessToken)
  return placed.order
}

const emailsFor = async (placed: Pick<Order, 'id'>, templateSlug: string): Promise<Email[]> =>
  (
    await payload.find({
      collection: 'emails',
      where: { order: { equals: placed.id }, templateSlug: { equals: templateSlug } },
      depth: 0,
    })
  ).docs

/**
 * The messages for `address` that the mail transport is given while `run` executes. Earlier tests
 * leave their own order emails in the queue, so the same run delivers those as well.
 */
const captureSends = async (
  address: string,
  run: () => Promise<unknown>,
): Promise<SendEmailOptions[]> => {
  const spy = vi.spyOn(payload.email, 'sendEmail')
  try {
    await run()
    return spy.mock.calls
      .map(([message]) => message as SendEmailOptions)
      .filter((message) => JSON.stringify(message.to).includes(address))
  } finally {
    spy.mockRestore()
  }
}

const deliver = () => payload.jobs.run({ queue: MAIL_QUEUES.priority, limit: 100 })

const outboxFor = async (address: string, subjectPart = 'order') =>
  (
    await payload.find({
      collection: MAIL_OUTBOX_SLUG,
      where: { to: { equals: address }, subject: { contains: subjectPart } },
      sort: '-createdAt',
    })
  ).docs

describe('order grants', () => {
  const SECRET = 'a-signing-secret'
  const NOW = 1_800_000_000_000

  it('accepts only an unexpired grant for the same order and secret', () => {
    const grant = signOrderGrant(SECRET, 'ORD-1-001', NOW)
    expect(grant).toMatch(/^\d{13}\.[A-Za-z0-9_-]{43}$/)
    expect(verifyOrderGrant(SECRET, 'ORD-1-001', grant, NOW)).toBe(true)
    expect(
      verifyOrderGrant(SECRET, 'ORD-1-001', grant, NOW + ORDER_GRANT_TTL_SECONDS * 1000 - 1),
    ).toBe(true)

    expect(verifyOrderGrant(SECRET, 'ORD-1-001', grant, NOW + ORDER_GRANT_TTL_SECONDS * 1000)).toBe(
      false,
    )
    expect(verifyOrderGrant(SECRET, 'ORD-1-002', grant, NOW)).toBe(false)
    expect(verifyOrderGrant('another-secret', 'ORD-1-001', grant, NOW)).toBe(false)

    // A later expiry with the old signature, a damaged signature and things that are not grants.
    const [expiresAt, signature] = grant.split('.')
    expect(
      verifyOrderGrant(SECRET, 'ORD-1-001', `${Number(expiresAt) + 1}.${signature}`, NOW),
    ).toBe(false)
    const damaged = `${expiresAt}.${signature.slice(0, -1)}${signature.endsWith('A') ? 'B' : 'A'}`
    expect(verifyOrderGrant(SECRET, 'ORD-1-001', damaged, NOW)).toBe(false)
    for (const wrong of [undefined, null, '', expiresAt, `${expiresAt}.`, [grant], { grant }, 42]) {
      expect(verifyOrderGrant(SECRET, 'ORD-1-001', wrong, NOW), JSON.stringify(wrong)).toBe(false)
    }
    expect(verifyOrderGrant(SECRET, undefined, grant, NOW)).toBe(false)
  })

  it('makes a cookie that scripts cannot read and that only the order page receives', () => {
    const cookie = orderGrantCookie(SECRET, 'ORD-1-001', { secure: true })
    expect(cookie).toMatchObject({
      name: ORDER_GRANT_COOKIE,
      httpOnly: true,
      sameSite: 'lax',
      secure: true,
      path: '/shop/orders/ORD-1-001',
      maxAge: ORDER_GRANT_TTL_SECONDS,
    })
    expect(verifyOrderGrant(SECRET, 'ORD-1-001', cookie.value)).toBe(true)
    expect(orderGrantCookie(SECRET, 'ORD-1-001').secure).toBe(false)
  })
})

describe('order link placeholders', () => {
  const token = 'A'.repeat(20) + '-_' + 'b'.repeat(21)
  const link = (number: string, t: string) => `https://kiln.test/shop/orders/${number}?t=${t}`

  it('fills in the token for one order only, and takes it out again', () => {
    const stored = `<a href="${link('ORD-1-001', ORDER_TOKEN_PLACEHOLDER)}">Follow</a> ${link('ORD-1-002', ORDER_TOKEN_PLACEHOLDER)}`
    expect(ordersWithPlaceholder(stored)).toEqual(['ORD-1-001', 'ORD-1-002'])
    const sent = fillOrderLinks(stored, 'ORD-1-001', token)
    expect(sent).toContain(link('ORD-1-001', token))
    expect(sent).toContain(link('ORD-1-002', ORDER_TOKEN_PLACEHOLDER))
    expect(redactOrderLinks(sent)).toBe(stored)
  })

  it('leaves text alone that only looks like the placeholder', () => {
    // A customer can type anything as their name; only an order link's `t` value is replaced.
    const body = `Thank you, ${ORDER_TOKEN_PLACEHOLDER}. /shop/orders/ORD-1-001`
    expect(ordersWithPlaceholder(body)).toEqual([])
    expect(fillOrderLinks(body, 'ORD-1-001', token)).toBe(body)
    expect(redactOrderLinks(`/shop/orders/ORD-1-001?t=short`)).toBe(
      '/shop/orders/ORD-1-001?t=short',
    )
  })

  it('gives the token of an order email to the order’s own customer only', () => {
    // The stored email as the mailing plugin hands it to the resolver: the link still has the
    // plugin's placeholder, and `order` is the populated order.
    const html = `<a href="${link('ORD-1-001', '~~send-time.orderToken.0123abcd~~')}">Follow</a>`
    const own = { orderNumber: 'ORD-1-001', accessToken: token, customerEmail: 'Guus@Kiln.test' }
    const resolve = (email: Record<string, unknown>, names = ['orderToken']) =>
      resolveOrderToken({
        email: { to: ['guus@kiln.test'], subject: 'Your order', html, ...email },
        names,
        payload,
      } as unknown as Parameters<typeof resolveOrderToken>[0])
    expect(resolve({ order: own })).toEqual({ orderToken: token })
    // Not populated, deleted, without a token, or a different order than the one linked.
    for (const order of [
      7,
      null,
      undefined,
      { orderNumber: 'ORD-1-001' },
      { orderNumber: 'ORD-1-002', accessToken: token, customerEmail: 'guus@kiln.test' },
    ]) {
      expect(() => resolve({ order }), JSON.stringify(order)).toThrow(/could not be loaded/)
    }
    // The token goes to the order's own customer and to nobody else, also not as a copy: an
    // admin can create or readdress an email document, and must not get the token that way.
    for (const recipients of [
      { to: ['admin@kiln.test'] },
      { to: ['guus@kiln.test', 'admin@kiln.test'] },
      { cc: ['admin@kiln.test'] },
      { bcc: ['admin@kiln.test'] },
      { to: [] },
    ]) {
      expect(() => resolve({ order: own, ...recipients }), JSON.stringify(recipients)).toThrow(
        /only sent to the address on its order/,
      )
    }
    // The site has one send-time variable. A name it does not know gets no value.
    expect(() => resolve({ order: own }, ['orderToken', 'resetToken'])).toThrow(/resetToken/)
  })
})

describe('the order access token and admins', () => {
  it('keeps the token off the payment, and lets a guest back in through the return link', async () => {
    const placed = await order({ email: 'return@kiln.test' })
    const token = placed.accessToken!
    const number = placed.orderNumber!
    const payment = await paymentOf(placed)

    expect(payment.returnToken).toMatch(/^[0-9a-f]{32}$/)
    expect(payment.redirectUrl).toBe(`/shop/orders/return?t=${payment.returnToken}`)
    expect(JSON.stringify(payment)).not.toContain(token)

    // What an admin gets of the payment: Local API with access control, REST and GraphQL.
    const local = await payload.find({
      collection: 'payments',
      where: { order: { equals: placed.id } },
      depth: 2,
      user: ctx.admin,
      overrideAccess: false,
    })
    expect(local.totalDocs).toBe(1)
    expect(JSON.stringify(local)).not.toContain(token)
    const rest = await restAsAdmin(`/payments/${payment.id}?depth=2`)
    expect(rest.status).toBe(200)
    expect(rest.body).toContain(payment.returnToken)
    expect(rest.body).not.toContain(token)
    const gql = await graphqlAsAdmin(
      `{ Payment(id: ${payment.id}) { redirectUrl returnToken metadata providerData order { orderNumber } } }`,
    )
    expect(gql.status).toBe(200)
    expect(gql.body).toContain(number)
    expect(gql.body).not.toContain(token)

    // The way back from the provider: the return token names the order and earns a grant, and
    // the grant opens the order page without the access token.
    await pay(payment)
    expect(await getOrderForPaymentReturn(payload, payment.returnToken)).toEqual({
      orderNumber: number,
      grant: true,
    })
    const cookie = orderGrantCookie(payload.secret, number)
    expect(cookie.path).toBe(orderPath(placed))
    expect(cookie.value).not.toContain(token)
    const granted = verifyOrderGrant(payload.secret, number, cookie.value)
    expect(granted).toBe(true)
    const seen = await getOrderForVisitor(payload, number, { granted })
    expect(seen).toMatchObject({ id: placed.id, status: 'processing', paymentStatus: 'paid' })

    // No grant, or a grant for another order, shows nothing; neither does the return token used
    // as if it were the access token.
    expect(await getOrderForVisitor(payload, number, {})).toBeNull()
    expect(await getOrderForVisitor(payload, number, { granted: false, user: mara })).toBeNull()
    expect(await getOrderForVisitor(payload, number, { token: payment.returnToken })).toBeNull()
    const other = await order({ email: 'other@kiln.test' })
    expect(verifyOrderGrant(payload.secret, other.orderNumber, cookie.value)).toBe(false)

    // A return link stops handing out grants a day after the payment was started, and anything
    // that is not the return token of a shop payment leads nowhere.
    const late = new Date(payment.createdAt).getTime() + ORDER_RETURN_WINDOW_MS
    expect(await getOrderForPaymentReturn(payload, payment.returnToken, late - 1)).toMatchObject({
      grant: true,
    })
    expect(await getOrderForPaymentReturn(payload, payment.returnToken, late)).toEqual({
      orderNumber: number,
      grant: false,
    })
    for (const wrong of [undefined, null, '', token, '0'.repeat(32), [payment.returnToken]]) {
      expect(await getOrderForPaymentReturn(payload, wrong), JSON.stringify(wrong)).toBeNull()
    }
    const { docs: bookingPayments } = await payload.find({
      collection: 'payments',
      where: { and: [{ booking: { exists: true } }, { returnToken: { exists: true } }] },
      limit: 1,
    })
    expect(bookingPayments).toHaveLength(1)
    expect(await getOrderForPaymentReturn(payload, bookingPayments[0].returnToken)).toBeNull()
  })

  it('lets a member back in after paying, signed in or through the return link', async () => {
    const placed = await order({ user: jonas })
    const number = placed.orderNumber!
    const payment = await paymentOf(placed)
    expect(payment.redirectUrl).toBe(`/shop/orders/return?t=${payment.returnToken}`)
    await pay(payment)

    expect((await getOrderForVisitor(payload, number, { user: jonas }))?.id).toBe(placed.id)
    expect(await getOrderForVisitor(payload, number, { user: mara })).toBeNull()
    // Returning in a browser where they are not signed in (a banking app's browser, say).
    expect(await getOrderForPaymentReturn(payload, payment.returnToken)).toEqual({
      orderNumber: number,
      grant: true,
    })
    expect((await getOrderForVisitor(payload, number, { granted: true }))?.id).toBe(placed.id)
  })

  it('stores a guest’s order emails without the token and sends them with it', async () => {
    const address = 'guest-mail@kiln.test'
    const placed = await order({ email: address })
    const token = placed.accessToken!
    const number = placed.orderNumber!
    await pay(await paymentOf(placed))

    const [confirmation] = await emailsFor(placed, TEMPLATES.orderConfirmation)
    // The `emails` document holds the mailing plugin's placeholder for the send-time variable.
    const storedLink = new RegExp(`/shop/orders/${number}\\?t=${SEND_TIME_PLACEHOLDER.source}`)
    expect(confirmation.html).toMatch(storedLink)
    expect(confirmation.text).toMatch(storedLink)
    expect((confirmation.variables as { orderToken: string }).orderToken).toMatch(
      new RegExp(`^${SEND_TIME_PLACEHOLDER.source}$`),
    )
    expect(JSON.stringify(confirmation)).not.toContain(token)

    // The message the transport gets has the working link, in both parts.
    const [sent, ...more] = await captureSends(address, deliver)
    expect(more).toHaveLength(0)
    expect(sent.to).toEqual([address])
    const workingLink = `/shop/orders/${number}?t=${token}`
    expect(sent.html).toContain(workingLink)
    expect(sent.text).toContain(workingLink)
    expect(`${sent.html}${sent.text}${sent.subject}`).not.toContain('send-time')
    // That link is what lets the guest in.
    const fromEmail = /\/shop\/orders\/([A-Za-z0-9-]+)\?t=([A-Za-z0-9_-]+)/.exec(String(sent.html))!
    expect((await getOrderForVisitor(payload, fromEmail[1], { token: fromEmail[2] }))?.id).toBe(
      placed.id,
    )

    // Sending changed nothing about what is stored.
    const afterSend = await payload.findByID({
      collection: 'emails',
      id: confirmation.id,
      depth: 2,
    })
    expect(afterSend.status).toBe('sent')
    expect(afterSend.html).toBe(confirmation.html)

    // The shipped email works the same way.
    await payload.update({ collection: 'orders', id: placed.id, data: { status: 'shipped' } })
    const [shipped] = await emailsFor(placed, TEMPLATES.orderShipped)
    expect(shipped.html).toMatch(storedLink)
    expect(JSON.stringify(shipped)).not.toContain(token)
    const [sentShipped] = await captureSends(address, deliver)
    expect(sentShipped.subject).toContain('has shipped')
    expect(sentShipped.html).toContain(workingLink)

    // What an admin reads of both emails: Local API with access control, REST and GraphQL.
    for (const email of [confirmation, shipped]) {
      const local = await payload.findByID({
        collection: 'emails',
        id: email.id,
        depth: 2,
        user: ctx.admin,
        overrideAccess: false,
      })
      expect(local.html).toMatch(storedLink)
      expect(JSON.stringify(local)).not.toContain(token)
      const rest = await restAsAdmin(`/emails/${email.id}?depth=2`)
      expect(rest.status).toBe(200)
      expect(rest.body).toMatch(SEND_TIME_PLACEHOLDER)
      expect(rest.body).not.toContain(token)
      const gql = await graphqlAsAdmin(
        `{ Email(id: ${email.id}) { html text variables order { orderNumber } } }`,
      )
      expect(gql.status).toBe(200)
      expect(gql.body).toMatch(SEND_TIME_PLACEHOLDER)
      expect(gql.body).not.toContain(token)
    }

    // The demo outbox holds what the transport received, minus the token: a readable stand-in
    // is where the token was, and never the plugin's placeholder. An admin sees the stand-in in
    // the collection (which the Dev outbox preview renders) and on the mailbox page.
    const outboxLink = `/shop/orders/${number}?t=${ORDER_TOKEN_PLACEHOLDER}`
    const captured = await outboxFor(address)
    expect(captured).toHaveLength(2)
    for (const message of captured) {
      expect(message.html).toContain(outboxLink)
      expect(message.text).toContain(outboxLink)
      expect(JSON.stringify(message)).not.toContain(token)
      expect(JSON.stringify(message)).not.toContain('send-time')
      const rest = await restAsAdmin(`/${MAIL_OUTBOX_SLUG}/${message.id}`)
      expect(rest.status).toBe(200)
      expect(rest.body).toContain(outboxLink)
      expect(rest.body).not.toContain(token)
      const shown = await getMailboxMessage(payload, message, ctx.admin)
      expect(shown.html).toContain(outboxLink)
      expect(JSON.stringify(shown)).not.toContain(token)
      expect(JSON.stringify(shown)).not.toContain('send-time')
    }
  })

  it('shows a member the working link in their own mailbox, and nobody else', async () => {
    const placed = await order({ user: jonas })
    const token = placed.accessToken!
    const number = placed.orderNumber!
    await pay(await paymentOf(placed))
    const [sent] = await captureSends(jonas.email, deliver)
    expect(sent.html).toContain(`/shop/orders/${number}?t=${token}`)

    const asJonas = await payload.find({
      collection: MAIL_OUTBOX_SLUG,
      where: { subject: { contains: number } },
      user: jonas,
      overrideAccess: false,
    })
    expect(asJonas.docs).toHaveLength(1)
    const message = asJonas.docs[0]
    // The stored message has no token, whoever reads it.
    expect(JSON.stringify(message)).not.toContain(token)

    const own = await getMailboxMessage(payload, message, jonas)
    expect(JSON.stringify(own)).not.toContain('send-time')
    expect(own.html).toContain(`/shop/orders/${number}?t=${token}`)
    expect(own.text).toContain(`/shop/orders/${number}?t=${token}`)
    expect((await getOrderForVisitor(payload, number, { token }))?.id).toBe(placed.id)

    // An admin, and a member the message was not sent to, get the placeholder.
    for (const viewer of [ctx.admin, mara]) {
      const shown = await getMailboxMessage(payload, message, viewer)
      expect(shown.html).toContain(`/shop/orders/${number}?t=${ORDER_TOKEN_PLACEHOLDER}`)
      expect(JSON.stringify(shown)).not.toContain(token)
    }
    // Being a recipient of the message is not enough: the order has to be the viewer's own.
    const forwarded = { ...message, to: [jonas.email, mara.email] }
    expect(JSON.stringify(await getMailboxMessage(payload, forwarded, mara))).not.toContain(token)
    // Nor is sharing an address with a guest's order: Mara's account did not place this one.
    const asGuest = await order({ email: mara.email })
    await pay(await paymentOf(asGuest))
    await captureSends(mara.email, deliver)
    const [guestMessage] = await outboxFor(mara.email, asGuest.orderNumber!)
    expect(guestMessage.html).toContain(ORDER_TOKEN_PLACEHOLDER)
    const shownToMara = await getMailboxMessage(payload, guestMessage, mara)
    expect(JSON.stringify(shownToMara)).not.toContain(asGuest.accessToken)
    // Mara cannot read the message through the API at all.
    const asMara = await payload.find({
      collection: MAIL_OUTBOX_SLUG,
      where: { subject: { contains: number } },
      user: mara,
      overrideAccess: false,
    })
    expect(asMara.totalDocs).toBe(0)
  })

  it('sends a working link when a failed order email is retried', async () => {
    const address = 'retry@kiln.test'
    const placed = await order({ email: address })
    const token = placed.accessToken!
    await pay(await paymentOf(placed))
    const [queued] = await emailsFor(placed, TEMPLATES.orderConfirmation)

    const failing = vi
      .spyOn(payload.email, 'sendEmail')
      .mockRejectedValue(new Error('SMTP is down'))
    const quiet = vi.spyOn(payload.logger, 'error').mockImplementation(() => undefined)
    try {
      await deliver()
      // The failed attempt was given the token too, and left nothing of it behind.
      expect(String(failing.mock.calls[0][0].html)).toContain(token)
      const failed = await payload.findByID({ collection: 'emails', id: queued.id, depth: 0 })
      expect(failed).toMatchObject({ status: 'pending', attempts: 1, error: 'SMTP is down' })
      expect(JSON.stringify(failed)).not.toContain(token)
      expect(JSON.stringify(quiet.mock.calls)).not.toContain(token)
    } finally {
      failing.mockRestore()
      quiet.mockRestore()
    }
    expect(await outboxFor(address)).toHaveLength(0)

    // The retry waits for the plugin's retry delay, so the failed attempt is dated back.
    await payload.update({
      collection: 'emails',
      id: queued.id,
      data: { lastAttemptAt: new Date(Date.now() - 60 * 60 * 1000).toISOString() },
    })
    const [retried] = await captureSends(address, () => processEmails(payload))
    expect(retried.to).toEqual([address])
    expect(retried.html).toContain(`/shop/orders/${placed.orderNumber}?t=${token}`)
    const after = await payload.findByID({ collection: 'emails', id: queued.id, depth: 0 })
    expect(after.status).toBe('sent')
    expect(JSON.stringify(after)).not.toContain(token)
    expect(JSON.stringify(await outboxFor(address))).not.toContain(token)
  })

  it('does not mail the token to an admin who addresses an order email to themselves', async () => {
    const placed = await order({ email: 'not-the-admin@kiln.test' })
    const token = placed.accessToken!
    await pay(await paymentOf(placed))
    await deliver()

    // An admin may read and create emails. One that links to a customer's order with the
    // placeholder copied from the real order email would have the token filled in, if the
    // recipient were not checked.
    const [real] = await emailsFor(placed, TEMPLATES.orderConfirmation)
    const placeholder = (real.variables as { orderToken: string }).orderToken
    expect(placeholder).toMatch(SEND_TIME_PLACEHOLDER)
    const link = `http://localhost:3000/shop/orders/${placed.orderNumber}?t=${placeholder}`
    const crafted = await payload.create({
      collection: 'emails',
      data: {
        to: [ctx.admin.email],
        subject: 'A copy for me',
        html: `<a href="${link}">Order</a>`,
        text: link,
        status: 'pending',
        order: placed.id,
      },
      user: ctx.admin,
      overrideAccess: false,
    })
    const quiet = vi.spyOn(payload.logger, 'error').mockImplementation(() => undefined)
    try {
      expect(await captureSends(ctx.admin.email, () => processEmails(payload))).toEqual([])
    } finally {
      quiet.mockRestore()
    }
    const after = await payload.findByID({ collection: 'emails', id: crafted.id, depth: 0 })
    expect(after.status).toBe('pending')
    expect(after.error).toContain('only sent to the address on its order')
    expect(JSON.stringify(after)).not.toContain(token)
    expect(JSON.stringify(await outboxFor(ctx.admin.email, 'A copy'))).not.toContain(token)
    await payload.delete({ collection: 'emails', id: crafted.id })
  })

  it('keeps an order’s email address as it was placed, whoever tries to change it', async () => {
    const address = 'placed-by@kiln.test'
    // Checkout is server code with full access: it sets the address when it creates the order.
    const placed = await order({ email: address })
    expect(placed.customerEmail).toBe(address)
    const number = placed.orderNumber!
    await pay(await paymentOf(placed))
    await deliver()
    const stored = async () =>
      (await payload.findByID({ collection: 'orders', id: placed.id, depth: 0 })).customerEmail

    // An admin's update is not refused: Payload leaves a field without update access out of the
    // write and saves the rest, which is also what the admin panel's "Save" sends.
    const local = await payload.update({
      collection: 'orders',
      id: placed.id,
      data: { customerEmail: ctx.admin.email, notes: 'Leave with the neighbours' },
      user: ctx.admin,
      overrideAccess: false,
    })
    expect(local).toMatchObject({ customerEmail: address, notes: 'Leave with the neighbours' })
    expect(await stored()).toBe(address)

    const rest = await restAsAdmin(`/orders/${placed.id}`, {
      method: 'PATCH',
      body: { customerEmail: ctx.admin.email, notes: 'Ring twice' },
    })
    expect(rest.status).toBe(200)
    expect(JSON.parse(rest.body).doc).toMatchObject({ customerEmail: address, notes: 'Ring twice' })
    expect(await stored()).toBe(address)

    // The update mutation requires the delivery address, so it is sent along unchanged.
    const delivery = `shippingAddress: { firstName: "Guus", lastName: "Gast", address1: "Vloedlijnpad 7", city: "Zandvoort", country: "NL" }`
    const gql = await graphqlAsAdmin(
      `mutation { updateOrder(id: ${placed.id}, data: { customerEmail: "${ctx.admin.email}", notes: "Back door", ${delivery} }) { customerEmail notes } }`,
    )
    expect(JSON.parse(gql.body)).toEqual({
      data: { updateOrder: { customerEmail: address, notes: 'Back door' } },
    })
    expect(await stored()).toBe(address)

    // The admin panel shows the field read-only on an existing order because of this permission.
    const access = JSON.parse((await restAsAdmin('/access')).body)
    const emailField = access.collections.orders.fields.customerEmail
    expect(emailField.update).not.toBe(true)
    expect(emailField.update?.permission ?? false).toBe(false)
    expect(emailField.create?.permission ?? emailField.create).toBe(true)

    // Server code with full access skips field access, so there a change is refused outright.
    for (const customerEmail of [ctx.admin.email, null]) {
      await expect(
        payload.update({ collection: 'orders', id: placed.id, data: { customerEmail } }),
        String(customerEmail),
      ).rejects.toThrow(/customerEmail|Customer Email/i)
    }
    await expect(
      payload.update({
        collection: 'orders',
        where: { id: { equals: placed.id } },
        data: { customerEmail: ctx.admin.email },
      }),
    ).resolves.toMatchObject({ docs: [], errors: [{ id: placed.id }] })
    expect(await stored()).toBe(address)
    // Writing back the address the order already has is not a change.
    await payload.update({
      collection: 'orders',
      id: placed.id,
      data: { customerEmail: address, notes: null },
    })

    // So the shipped email, and the working link in it, still go to the customer and to nobody
    // else, also when the admin sends a new address along with the status.
    const spy = vi.spyOn(payload.email, 'sendEmail')
    try {
      await payload.update({
        collection: 'orders',
        id: placed.id,
        data: { status: 'shipped', customerEmail: ctx.admin.email },
        user: ctx.admin,
        overrideAccess: false,
      })
      await deliver()
      const shipped = spy.mock.calls
        .map(([message]) => message as SendEmailOptions)
        .filter((message) => String(message.subject).includes(number))
      expect(shipped).toHaveLength(1)
      expect(shipped[0].to).toEqual([address])
      expect(shipped[0].subject).toContain('has shipped')
      expect(shipped[0].html).toContain(`/shop/orders/${number}?t=${placed.accessToken}`)
      expect(JSON.stringify(spy.mock.calls)).not.toContain(ctx.admin.email)
    } finally {
      spy.mockRestore()
    }
    const [email] = await emailsFor(placed, TEMPLATES.orderShipped)
    expect(email.to).toEqual([address])
    expect(await stored()).toBe(address)
  })

  it('lets an admin set the email address of an order they create, once', async () => {
    const { docs } = await payload.find({
      collection: 'products',
      where: { title: { equals: 'Breakfast bowl' } },
      limit: 1,
    })
    const bowl = docs[0]
    const created = await payload.create({
      collection: 'orders',
      data: {
        customerEmail: 'phoned-in@kiln.test',
        items: [{ product: bowl.id, quantity: 1, price: bowl.price, total: bowl.price }],
        subtotal: bowl.price,
        total: bowl.price,
        status: 'pending',
        paymentStatus: 'pending',
        shippingAddress: DELIVERY,
      },
      user: ctx.admin,
      overrideAccess: false,
    })
    expect(created.customerEmail).toBe('phoned-in@kiln.test')
    const full = await payload.findByID({ collection: 'orders', id: created.id, depth: 0 })
    tokens.push(full.accessToken!)

    const updated = await payload.update({
      collection: 'orders',
      id: created.id,
      data: { customerEmail: ctx.admin.email },
      user: ctx.admin,
      overrideAccess: false,
    })
    expect(updated.customerEmail).toBe('phoned-in@kiln.test')
  })

  it('keeps an order with the member who placed it, whoever tries to change that', async () => {
    const placed = await order({ user: jonas })
    const token = placed.accessToken!
    const number = placed.orderNumber!
    const workingLink = `/shop/orders/${number}?t=${token}`
    await pay(await paymentOf(placed))
    await deliver()
    const guest = await order({ email: 'no-account@kiln.test' })
    await pay(await paymentOf(guest))
    await deliver()
    const userOf = async (id: number) =>
      (await payload.findByID({ collection: 'orders', id, depth: 0 })).user ?? null

    // An admin cannot make themselves the order's user, of a member's order or of a guest's: the
    // field has no update access, so it is left out and the rest of the update is saved.
    for (const [target, before] of [
      [placed, jonas.id],
      [guest, null],
    ] as const) {
      const local = await payload.update({
        collection: 'orders',
        id: target.id,
        data: { user: ctx.admin.id, notes: 'Mine now' },
        user: ctx.admin,
        overrideAccess: false,
        depth: 0,
      })
      expect(local).toMatchObject({ notes: 'Mine now' })
      expect(local.user ?? null).toBe(before)

      const rest = await restAsAdmin(`/orders/${target.id}?depth=0`, {
        method: 'PATCH',
        body: { user: ctx.admin.id, notes: 'Still mine' },
      })
      expect(rest.status).toBe(200)
      expect(JSON.parse(rest.body).doc.notes).toBe('Still mine')
      expect(await userOf(target.id)).toBe(before)

      // Server code with full access skips field access, so there a change is refused outright.
      // Another member, nobody, or a user for a guest order: each is a change.
      for (const user of [ctx.admin.id, mara.id, null]) {
        if (user === before) continue
        await expect(
          payload.update({ collection: 'orders', id: target.id, data: { user } }),
          String(user),
        ).rejects.toThrow(/user/i)
      }
      expect(await userOf(target.id)).toBe(before)
    }
    // Writing back what the order already has is not a change.
    await payload.update({ collection: 'orders', id: placed.id, data: { user: jonas.id } })
    await payload.update({ collection: 'orders', id: guest.id, data: { user: null, notes: null } })

    const delivery = `shippingAddress: { firstName: "Guus", lastName: "Gast", address1: "Vloedlijnpad 7", city: "Zandvoort", country: "NL" }`
    const gql = await graphqlAsAdmin(
      `mutation { updateOrder(id: ${placed.id}, data: { user: ${ctx.admin.id}, notes: "Back door", ${delivery} }) { user { id } notes } }`,
    )
    expect(JSON.parse(gql.body)).toEqual({
      data: { updateOrder: { user: { id: jonas.id }, notes: 'Back door' } },
    })

    // The admin panel shows the field read-only on an existing order because of this permission.
    const access = JSON.parse((await restAsAdmin('/access')).body)
    const userField = access.collections.orders.fields.user
    expect(userField.update?.permission ?? false).toBe(false)
    expect(userField.create?.permission ?? userField.create).toBe(true)

    // The mailbox shows the working link to the member the order belongs to. An admin who takes
    // the customer's email address for their own account passes the mailbox's address check, but
    // is still not the order's user, so the link keeps its placeholder: for the member's order
    // (after moving the member to another address) and for the guest's.
    const [message] = await outboxFor(jonas.email, number)
    const [guestMessage] = await outboxFor('no-account@kiln.test', guest.orderNumber!)
    expect((await getMailboxMessage(payload, message, jonas)).html).toContain(workingLink)
    const adminEmail = ctx.admin.email
    const rename = (id: number, email: string) =>
      payload.update({
        collection: 'users',
        id,
        data: { email },
        user: ctx.admin,
        overrideAccess: false,
      })
    try {
      const asGuest = await rename(ctx.admin.id, 'no-account@kiln.test')
      const shownGuest = await getMailboxMessage(payload, guestMessage, asGuest)
      expect(shownGuest.html).toContain(ORDER_TOKEN_PLACEHOLDER)
      expect(JSON.stringify(shownGuest)).not.toContain(guest.accessToken)

      await rename(jonas.id, 'moved-away@kiln.test')
      const asJonas = await rename(ctx.admin.id, jonas.email)
      const shown = await getMailboxMessage(payload, message, asJonas)
      expect(shown.html).toContain(`/shop/orders/${number}?t=${ORDER_TOKEN_PLACEHOLDER}`)
      expect(JSON.stringify(shown)).not.toContain(token)
    } finally {
      await payload.update({ collection: 'users', id: ctx.admin.id, data: { email: adminEmail } })
      // As the admin: nobody else may change a shared demo account's address (Users.ts).
      await rename(jonas.id, jonas.email)
    }
    // The member still sees the working link, and it still opens the order.
    expect((await getMailboxMessage(payload, message, jonas)).html).toContain(workingLink)
    expect((await getOrderForVisitor(payload, number, { token }))?.id).toBe(placed.id)
  })

  it('gives a workflow written by an admin no way to read the token from the order', async () => {
    const placed = await order({ email: 'workflow@kiln.test' })
    const token = placed.accessToken!
    await pay(await paymentOf(placed))

    // Three ways a workflow could get at the order: the trigger's document by field name, the
    // whole document copied into a step input, and a step that reads the order again.
    const step = async (
      type: 'create-document' | 'read-document',
      name: string,
      config: Record<string, unknown>,
    ) =>
      (
        await payload.create({
          collection: 'automation-steps',
          data: { name, type, config },
          user: ctx.admin,
          overrideAccess: false,
        })
      ).id
    const readOrder = await step('read-document', 'Probe: read order', {
      collectionSlug: 'orders',
      id: '{{trigger.doc.id}}',
    })
    const writeLog = await step('create-document', 'Probe: write log', {
      collectionSlug: 'studio-log',
      data: {
        title: 'Token probe',
        source: 'manual',
        message:
          '{{"named:" & $string(trigger.doc.accessToken) & " reread:" & $string(steps.`read-order`.output.doc.accessToken) & " whole:" & $string(trigger.doc) & $string(steps.`read-order`.output.doc)}}',
      },
    })
    const trigger = await payload.create({
      collection: 'automation-triggers',
      data: {
        name: 'Probe: order changed',
        type: 'collection-hook',
        collectionSlug: 'orders',
        hook: 'afterChange',
      },
      user: ctx.admin,
      overrideAccess: false,
    })
    const workflow = await payload.create({
      collection: 'workflows',
      data: {
        name: 'Token probe',
        enabled: true,
        _status: 'published',
        triggers: [trigger.id],
        steps: [
          { step: readOrder, slug: 'read-order' },
          { step: writeLog, slug: 'write-log', dependencies: [{ slug: 'read-order' }] },
        ],
      },
      user: ctx.admin,
      overrideAccess: false,
    })
    try {
      await payload.update({
        collection: 'orders',
        id: placed.id,
        data: { notes: 'Fragile' },
        user: ctx.admin,
        overrideAccess: false,
      })
    } finally {
      await payload.update({ collection: 'workflows', id: workflow.id, data: { enabled: false } })
    }

    const { docs: runs } = await payload.find({
      collection: 'workflow-runs',
      where: { workflow: { equals: workflow.id } },
      depth: 0,
    })
    expect(runs).toHaveLength(1)
    expect(runs[0].status).toBe('completed')
    // The run did see the order, in its trigger data and in both steps, just not the token.
    expect(runs[0].triggerData).toMatchObject({ doc: { orderNumber: placed.orderNumber } })
    expect(runs[0].stepResults?.map((result) => result.status)).toEqual(['succeeded', 'succeeded'])
    expect(JSON.stringify(runs[0])).not.toContain(token)

    const { docs: log } = await payload.find({
      collection: 'studio-log',
      where: { title: { equals: 'Token probe' } },
    })
    expect(log).toHaveLength(1)
    expect(log[0].message).toMatch(/^named: reread: whole:\{/)
    expect(log[0].message).toContain(placed.orderNumber)
    expect(log[0].message).not.toContain('accessToken')
    expect(log[0].message).not.toContain(token)
  })

  it('leaves no order token in anything an admin can read', async () => {
    expect(tokens.length).toBeGreaterThanOrEqual(5)
    const leaks = (text: string) => tokens.filter((token) => text.includes(token))
    let documents = 0
    const swept: string[] = []
    for (const { slug } of payload.config.collections) {
      const rest = await restAsAdmin(`/${slug}?depth=2&limit=0`)
      expect(leaks(rest.body), `REST: ${slug}`).toEqual([])
      // Payload's internal collections are closed to admins or have no REST API at all.
      if (rest.status !== 200) {
        expect([403, 501], `REST: ${slug}`).toContain(rest.status)
        continue
      }
      swept.push(slug)
      const local = await payload.find({
        collection: slug as CollectionSlug,
        depth: 2,
        limit: 0,
        user: ctx.admin,
        overrideAccess: false,
      })
      documents += local.totalDocs
      expect(leaks(JSON.stringify(local)), `Local API: ${slug}`).toEqual([])
    }
    // The sweep covered every place the shop writes to, and read real data there.
    expect(swept).toEqual(
      expect.arrayContaining([
        'orders',
        'payments',
        'invoices',
        'emails',
        MAIL_OUTBOX_SLUG,
        'notifications',
        'workflow-runs',
      ]),
    )
    expect(documents).toBeGreaterThan(50)

    // Queued and finished jobs are not served to admins, but they are stored: the mail jobs
    // name their email by id and the workflow jobs carry no order document.
    const jobs = await payload.find({ collection: 'payload-jobs', depth: 0, limit: 0 })
    expect(jobs.totalDocs).toBeGreaterThan(0)
    expect(leaks(JSON.stringify(jobs))).toEqual([])
  })
})
