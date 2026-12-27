import { GRAPHQL_POST } from '@payloadcms/next/routes'
import {
  createLocalReq,
  handleEndpoints,
  type CollectionSlug,
  type Endpoint,
  type Payload,
} from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import {
  DEMO_DATA_COLLECTIONS,
  DEMO_DATA_FIELD,
  documentsWithoutMarker,
  markDemoData,
  VIEWER_COLLECTIONS,
  VIEWER_GLOBALS,
} from '@/access/viewer'
import { beginBookingCheckout } from '@/lib/checkout'
import { recordExperimentEvent } from '@/lib/experiments'
import { notifyMember, setFollowedChannels } from '@/lib/notifications'
import { addToCart, placeOrder } from '@/lib/shop'
import type { Booking, Order, Payment, User } from '@/payload-types'
import { seed, type SeedContext } from '@/seed'
import { SEED_USERS } from '@/seed/data'

import { getTestPayload, type TestPayload } from '../helpers/payload'

/**
 * The read-only demo account reads the seeded demo data and nothing a visitor of the demo
 * entered. A visitor registers, books, orders, pays and gets mail here, a guest orders, and a
 * visitor who signed in as a seeded member orders too. Then everything the viewer can reach is
 * searched for what they typed.
 */

let t: TestPayload
let payload: Payload
let ctx: SeedContext
let viewer: User
let viewerJwt: string
let adminJwt: string
let visitor: User
let visitorBooking: Booking
let visitorOrder: Pick<Order, 'id' | 'orderNumber'>
/** Ids per collection of the documents that came into being through the visitors' actions. */
const byVisitors: Record<string, Array<number | string>> = {}

/** Strings only the visitors typed. None may reach the viewer, in any form. */
const SECRETS = {
  name: 'Vera Bezoeker',
  email: 'vera.bezoeker@example.org',
  street: 'Geheimstraat 99',
  notes: 'allergic-to-celadon-dust',
  guestEmail: 'gast.geheim@example.org',
  guestStreet: 'Verborgenpad 3',
  asMemberStreet: 'Verstoptelaan 7',
  pushEndpoint: 'https://push.example.org/visitor-device-secret',
  visitorCookie: 'vid-visitor-cookie-secret',
  cartSession: 'cart-session-of-vera-000000000001',
} as const

const address = (street: string) => ({
  firstName: 'Vera',
  lastName: 'Bezoeker',
  address1: street,
  city: 'Zandvoort',
  postalCode: '2042 SD',
  country: 'NL',
})

const rest = async (
  jwt: string,
  requestPath: string,
  write?: { method: 'POST' | 'PATCH'; body?: unknown },
): Promise<{ status: number; body: string }> => {
  const res = await handleEndpoints({
    config: payload.config,
    request: new Request(`http://localhost/api${requestPath}`, {
      method: write?.method ?? 'GET',
      headers: {
        Authorization: `JWT ${jwt}`,
        ...(write?.body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: write?.body === undefined ? undefined : JSON.stringify(write.body),
    }),
  })
  return { status: res.status, body: await res.text() }
}

const graphql = async (query: string): Promise<string> => {
  const res = await GRAPHQL_POST(payload.config)(
    new Request('http://localhost/api/graphql', {
      method: 'POST',
      headers: { Authorization: `JWT ${viewerJwt}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query }),
    }),
  )
  return res.text()
}

const jwtOf = async (account: { email: string; password: string }): Promise<string> =>
  (await payload.login({ collection: 'users', data: account })).token!

/** Pays a test-provider payment the way its checkout page does, and waits until it is settled. */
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

const latestPayment = async (where: Record<string, { equals: number }>): Promise<Payment> =>
  (await payload.find({ collection: 'payments', where, sort: '-createdAt', limit: 1, depth: 0 }))
    .docs[0]

const putBowlInCart = async (session: string): Promise<void> => {
  const { docs } = await payload.find({
    collection: 'products',
    where: { title: { equals: 'Breakfast bowl' } },
    limit: 1,
  })
  await addToCart(payload, session, { productId: docs[0].id, quantity: 1 })
}

const orderBowl = async (session: string, user: User | null, street: string, email?: string) => {
  await putBowlInCart(session)
  const { order } = await placeOrder(payload, session, user, { ...address(street), email })
  return order
}

/** Sends the queued mail and runs the queued workflow steps. */
const runJobs = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await payload.jobs.run({ allQueues: true, limit: 200 })
}

beforeAll(async () => {
  t = await getTestPayload()
  payload = t.payload
  ctx = await seed(payload)
  viewer = ctx.viewer
  // What the seed queued (its emails) is delivered now, after the seed: the outbox entries that
  // result were not there when the seed marked its data, so they are not demo data.
  await runJobs()
  viewerJwt = await jwtOf(SEED_USERS.viewer)
  adminJwt = await jwtOf(SEED_USERS.admin)

  // --- A visitor registers and books a workshop, pays, and is refunded by the admin.
  visitor = await payload.create({
    collection: 'users',
    data: {
      name: SECRETS.name,
      email: SECRETS.email,
      password: 'visitor-password',
      role: 'member',
    },
    overrideAccess: false,
  })
  visitorBooking = await payload.create({
    collection: 'bookings',
    data: {
      session: ctx.sessions[5].id,
      member: visitor.id,
      status: 'pending',
      notes: SECRETS.notes,
    },
    user: visitor,
    overrideAccess: false,
  })
  await beginBookingCheckout({ payload, booking: visitorBooking, user: visitor })
  await pay(await latestPayment({ booking: { equals: visitorBooking.id } }))

  // --- The visitor orders from the shop, pays, and the admin ships the order.
  visitorOrder = await orderBowl(SECRETS.cartSession, visitor, SECRETS.street)
  await pay(await latestPayment({ order: { equals: visitorOrder.id } }))
  await payload.update({ collection: 'orders', id: visitorOrder.id, data: { status: 'shipped' } })
  // A cart that is still open.
  await putBowlInCart(SECRETS.cartSession)

  // --- A guest orders, and so does a visitor who signed in as the seeded member Mara.
  const guestOrder = await orderBowl(
    'cart-session-of-a-guest-000000000002',
    null,
    SECRETS.guestStreet,
    SECRETS.guestEmail,
  )
  await pay(await latestPayment({ order: { equals: guestOrder.id } }))
  await orderBowl('cart-session-as-mara-000000000003', ctx.members[0], SECRETS.asMemberStreet)

  // --- What else the site stores per visitor.
  await setFollowedChannels(payload, visitor, [])
  await notifyMember(payload, visitor.id, {
    title: `Hello ${SECRETS.name}`,
    message: SECRETS.notes,
  })
  await payload.create({
    collection: 'push-subscriptions',
    data: { user: visitor.id, endpoint: SECRETS.pushEndpoint, p256dh: 'key', auth: 'auth' },
  })
  await recordExperimentEvent(payload, {
    experiment: 'home-hero',
    variant: 'a',
    type: 'exposure',
    visitorId: SECRETS.visitorCookie,
  })
  // The admin refunds the visitor's booking, and one of the seeded member Jonas.
  expect(
    (await rest(adminJwt, `/bookings/${visitorBooking.id}/refund`, { method: 'POST' })).status,
  ).toBe(200)
  const jonasBooking = ctx.bookings.find(
    (b) => b.status === 'paid' && relId(b.member) === ctx.members[1].id,
  )!
  expect(
    (await rest(adminJwt, `/bookings/${jonasBooking.id}/refund`, { method: 'POST' })).status,
  ).toBe(200)

  await runJobs()

  for (const collection of DEMO_DATA_COLLECTIONS) {
    const { docs } = await payload.find({
      collection,
      where: { [DEMO_DATA_FIELD]: { not_equals: true } },
      depth: 0,
      pagination: false,
    })
    byVisitors[collection] = docs.map((doc) => doc.id)
  }
}, 240_000)

afterAll(async () => {
  await t?.cleanup()
})

const relId = (value: unknown) =>
  value && typeof value === 'object' ? (value as { id: number }).id : value

const expectNoSecrets = (text: string, where: string): void => {
  for (const [what, secret] of Object.entries(SECRETS)) {
    expect(text.includes(secret), `${where} contains the visitor's ${what}`).toBe(false)
  }
  if (visitorOrder.orderNumber) {
    expect(text.includes(visitorOrder.orderNumber), `${where} contains the order number`).toBe(
      false,
    )
  }
  if (visitorBooking.reference) {
    expect(text.includes(visitorBooking.reference), `${where} contains the booking reference`).toBe(
      false,
    )
  }
}

describe('the demo data marker', () => {
  it('is on what the seed made', async () => {
    for (const user of [ctx.admin, ctx.viewer, ...ctx.members]) {
      expect((await payload.findByID({ collection: 'users', id: user.id }))[DEMO_DATA_FIELD]).toBe(
        true,
      )
    }
    const bookings = await payload.find({
      collection: 'bookings',
      where: { id: { in: ctx.bookings.map((b) => b.id) } },
    })
    expect(bookings.docs.every((booking) => booking[DEMO_DATA_FIELD] === true)).toBe(true)
  })

  it('cannot be set by a visitor, through any API', async () => {
    const tried = await payload.create({
      collection: 'users',
      data: {
        name: 'Tries',
        email: 'tries@example.org',
        password: 'password123',
        role: 'member',
        [DEMO_DATA_FIELD]: true,
      },
      overrideAccess: false,
    })
    // The registering visitor is not shown the marker either: only staff reads it.
    expect(tried[DEMO_DATA_FIELD]).toBeUndefined()
    expect((await payload.findByID({ collection: 'users', id: tried.id }))[DEMO_DATA_FIELD]).toBe(
      false,
    )
    const jwt = await jwtOf({ email: 'tries@example.org', password: 'password123' })
    const patched = await rest(jwt, `/users/${tried.id}`, {
      method: 'PATCH',
      body: { [DEMO_DATA_FIELD]: true, name: 'Tries again' },
    })
    expect(patched.status).toBe(200)
    const after = await payload.findByID({ collection: 'users', id: tried.id })
    expect(after.name).toBe('Tries again')
    expect(after[DEMO_DATA_FIELD]).toBe(false)

    // Server code with full access cannot set it either, on a new or an existing document.
    const forced = await payload.create({
      collection: 'users',
      data: {
        name: 'F',
        email: 'forced@example.org',
        password: 'password123',
        role: 'member',
        [DEMO_DATA_FIELD]: true,
      },
    })
    expect(forced[DEMO_DATA_FIELD]).toBe(false)
    const updated = await payload.update({
      collection: 'users',
      id: forced.id,
      data: { [DEMO_DATA_FIELD]: true },
    })
    expect(updated[DEMO_DATA_FIELD]).toBe(false)
    // And an update leaves it on a seeded document.
    const mara = await payload.update({
      collection: 'users',
      id: ctx.members[0].id,
      data: { newsletter: true },
    })
    expect(mara[DEMO_DATA_FIELD]).toBe(true)
  })

  it('stays off what a later seed finds in the database', async () => {
    // `seed` resets the core collections; a visitor's push subscription and experiment event
    // are in collections it does not clear.
    const before = byVisitors['push-subscriptions']
    expect(before).toHaveLength(1)
    const unmarked = await documentsWithoutMarker(payload)
    // Each one is listed as its id and the moment it was created.
    expect(unmarked['push-subscriptions'].map((entry) => entry.split(' ')[0])).toEqual(
      before.map(String),
    )
    await markDemoData(payload, { except: unmarked })
    const push = await payload.findByID({ collection: 'push-subscriptions', id: before[0] })
    expect(push[DEMO_DATA_FIELD]).not.toBe(true)
  })
})

describe('what the visitors’ actions left behind', () => {
  // Proves that the scenario reached the collections it is meant to test.
  it('is in every collection that holds visitors’ data', () => {
    for (const collection of [
      'users',
      'bookings',
      'orders',
      'carts',
      'payments',
      'invoices',
      'refunds',
      'emails',
      'mail-outbox',
      'notifications',
      'channel-subscriptions',
      'push-subscriptions',
      'experiment-events',
      'workflow-runs',
    ]) {
      expect(byVisitors[collection]?.length ?? 0, collection).toBeGreaterThan(0)
    }
  })

  it('is stored where an admin can read it', async () => {
    const outbox = await payload.find({ collection: 'mail-outbox', pagination: false })
    expect(JSON.stringify(outbox.docs)).toContain(SECRETS.email)
    expect(JSON.stringify(outbox.docs)).toContain(SECRETS.guestEmail)
    const orders = await rest(adminJwt, '/orders?limit=100&depth=0')
    expect(orders.body).toContain(SECRETS.street)
    expect(orders.body).toContain(SECRETS.asMemberStreet)
  })
})

describe('the viewer and visitors’ data', () => {
  it('reads only demo data from the collections that hold visitors’ data', async () => {
    for (const collection of DEMO_DATA_COLLECTIONS) {
      const seen = await payload.find({
        collection,
        user: viewer,
        overrideAccess: false,
        depth: 0,
        pagination: false,
      })
      const marked = await payload.count({
        collection,
        where: { [DEMO_DATA_FIELD]: { equals: true } },
      })
      expect(seen.docs.length, collection).toBe(marked.totalDocs)
      expect(
        seen.docs.every((doc) => (doc as { demoData?: boolean | null })[DEMO_DATA_FIELD] === true),
        collection,
      ).toBe(true)
      const ids: Array<number | string> = seen.docs.map((doc) => doc.id)
      expect(
        byVisitors[collection].filter((id) => ids.includes(id)),
        collection,
      ).toEqual([])
      const counted = await payload.count({ collection, user: viewer, overrideAccess: false })
      expect(counted.totalDocs, collection).toBe(marked.totalDocs)
    }
  })

  it('sees the demo data: the seeded accounts, bookings, payments and sent mail', async () => {
    const count = async (collection: CollectionSlug) =>
      (await payload.count({ collection, user: viewer, overrideAccess: false })).totalDocs
    expect(await count('users')).toBe(3 + SEED_USERS.members.length)
    expect(await count('bookings')).toBe(ctx.bookings.length)
    for (const collection of ['payments', 'invoices', 'emails', 'notifications', 'workflow-runs']) {
      expect(await count(collection as CollectionSlug), collection).toBeGreaterThan(0)
    }
    const users = await rest(viewerJwt, '/users?limit=100')
    expect(users.body).toContain(SEED_USERS.members[0].email)
    // Password hashes and reset tokens are not part of what anyone reads, and Payload shows a
    // user's sessions to that user only: the admin is signed in here and its list comes back empty.
    for (const hidden of ['"hash"', '"salt"', 'resetPasswordToken', 'loginAttempts']) {
      expect(users.body).not.toContain(hidden)
    }
    const { docs } = JSON.parse(users.body) as { docs: Array<{ id: number; sessions?: unknown[] }> }
    expect(docs.find((doc) => doc.id === ctx.admin.id)?.sessions ?? []).toEqual([])
  })

  it('finds none of a visitor’s documents by id', async () => {
    for (const [collection, ids] of Object.entries(byVisitors)) {
      for (const id of ids) {
        await expect(
          payload.findByID({
            collection: collection as CollectionSlug,
            id,
            user: viewer,
            overrideAccess: false,
          }),
          `${collection} ${id}`,
        ).rejects.toThrow()
        const res = await rest(viewerJwt, `/${collection}/${id}`)
        expect([403, 404], `${collection} ${id}`).toContain(res.status)
        expectNoSecrets(res.body, `GET /${collection}/${id}`)
      }
    }
  })

  it('finds nothing a visitor typed in any collection or global, at any depth, over REST', async () => {
    for (const collection of payload.config.collections) {
      const rule = VIEWER_COLLECTIONS[collection.slug]
      const res = await rest(viewerJwt, `/${collection.slug}?limit=1000&depth=4`)
      // Preferences are reached by key only (see viewer.int.spec.ts).
      // 501: Payload gives its migrations collection no REST endpoints at all.
      const closed = collection.endpoints === false ? 501 : 403
      expect(res.status, collection.slug).toBe(rule === 'none' || rule === 'own' ? closed : 200)
      expectNoSecrets(res.body, `GET /${collection.slug}`)
      if (collection.versions) {
        expectNoSecrets(
          (await rest(viewerJwt, `/${collection.slug}/versions?limit=1000&depth=4`)).body,
          `GET /${collection.slug}/versions`,
        )
      }
    }
    for (const global of payload.config.globals) {
      const res = await rest(viewerJwt, `/globals/${global.slug}?depth=4`)
      expect(res.status, global.slug).toBe(VIEWER_GLOBALS[global.slug] === 'all' ? 200 : 403)
      expectNoSecrets(res.body, `GET /globals/${global.slug}`)
    }
  })

  it('finds nothing by searching for it', async () => {
    const searches = [
      `/users?where[email][equals]=${SECRETS.email}`,
      `/users?where[email][like]=bezoeker`,
      `/users?where[name][like]=Vera`,
      `/orders?where[customerEmail][equals]=${SECRETS.guestEmail}`,
      `/orders?where[shippingAddress.address1][like]=Geheimstraat`,
      `/orders?where[user.email][equals]=${SECRETS.email}`,
      `/bookings?where[notes][like]=allergic`,
      `/bookings?where[member.email][equals]=${SECRETS.email}`,
      `/payments?where[member.email][equals]=${SECRETS.email}`,
      `/payments?where[booking.notes][like]=allergic`,
      `/invoices?where[customer.email][equals]=${SECRETS.email}`,
      `/mail-outbox?where[to][equals]=${SECRETS.email}`,
      `/emails?where[recipient.email][equals]=${SECRETS.email}`,
      `/notifications?where[recipient.email][equals]=${SECRETS.email}`,
      `/push-subscriptions?where[endpoint][like]=visitor-device`,
      `/experiment-events?where[visitorId][equals]=${SECRETS.visitorCookie}`,
      `/carts?where[sessionId][equals]=${SECRETS.cartSession}`,
    ]
    for (const search of searches) {
      const res = await rest(viewerJwt, search)
      expectNoSecrets(res.body, search)
      // A search by a field of a related document (`user.email`) is refused outright: the viewer
      // reads only part of the related collection, and the permissions plugin answers no query
      // that filters through a collection the caller reads in part. The other searches run and
      // find nothing.
      const throughRelationship =
        /where\[\w+\.\w+\]/.test(search) && !search.includes('shippingAddress')
      expect(res.status, search).toBe(throughRelationship ? 400 : 200)
      if (!throughRelationship) {
        expect((JSON.parse(res.body) as { totalDocs: number }).totalDocs, search).toBe(0)
      }
    }
    // The public studio log is the one fully readable collection that points at a booking.
    // Payload refuses a query on a field the user may not read, and the viewer may not read it.
    const logBooking = payload.collections['studio-log'].config.fields.find(
      (field) => 'name' in field && field.name === 'booking',
    ) as { access?: { read?: (args: { req: unknown }) => unknown } }
    expect(
      await logBooking.access?.read?.({ req: { user: { ...viewer, collection: 'users' } } }),
    ).toBe(false)
    // The same searches do find something for an admin, so they are valid queries.
    const asAdmin = await rest(adminJwt, `/users?where[email][equals]=${SECRETS.email}`)
    expect((JSON.parse(asAdmin.body) as { totalDocs: number }).totalDocs).toBe(1)
  })

  it('gets a relationship to a visitor’s document as nothing, not as the document', async () => {
    // The workflow that ran for the visitor's booking wrote a public studio log entry about it.
    const log = await payload.find({
      collection: 'studio-log',
      where: { booking: { equals: visitorBooking.id } },
    })
    expect(log.docs.length).toBeGreaterThan(0)
    const seen = await payload.findByID({
      collection: 'studio-log',
      id: log.docs[0].id,
      user: viewer,
      overrideAccess: false,
      depth: 3,
    })
    expect(seen.booking ?? null).toBeNull()

    // An admin has the visitor's order open: the lock names the order and is not the order.
    await payload.create({
      collection: 'payload-locked-documents',
      data: {
        document: { relationTo: 'orders', value: visitorOrder.id },
        user: { relationTo: 'users', value: visitor.id },
      },
    })
    const locks = await rest(viewerJwt, '/payload-locked-documents?depth=4&limit=100')
    expect(locks.status).toBe(200)
    expectNoSecrets(locks.body, 'GET /payload-locked-documents')
  })

  it('does not get a visitor-era refund through the join on a seeded payment', async () => {
    const jonasBooking = ctx.bookings.find(
      (b) => b.status === 'paid' && relId(b.member) === ctx.members[1].id,
    )!
    const payment = await latestPayment({ booking: { equals: jonasBooking.id } })
    const full = await payload.findByID({ collection: 'payments', id: payment.id, depth: 0 })
    expect(full.refunds?.docs?.length).toBe(1)
    const seen = await payload.findByID({
      collection: 'payments',
      id: payment.id,
      depth: 2,
      user: viewer,
      overrideAccess: false,
    })
    expect(seen.refunds?.docs ?? []).toEqual([])
    const overRest = await rest(viewerJwt, `/payments/${payment.id}?depth=2`)
    expect((JSON.parse(overRest.body) as Payment).refunds?.docs ?? []).toEqual([])
  })

  it('finds nothing through GraphQL', async () => {
    const queries = [
      `query { Users(limit: 1000) { totalDocs docs { id name email } } }`,
      `query { Users(where: { email: { equals: "${SECRETS.email}" } }) { totalDocs docs { id name email } } }`,
      `query { Orders(limit: 1000) { totalDocs docs { id orderNumber customerEmail user { email name } } } }`,
      `query { Bookings(limit: 1000) { totalDocs docs { id reference notes member { email name } payment { id } } } }`,
      `query { Payments(limit: 1000) { totalDocs docs { id description member { email } booking { notes } } } }`,
      `query { Notifications(limit: 1000) { totalDocs docs { id title recipient { email } } } }`,
      `query { User(id: ${visitor.id}) { id name email } }`,
      `query { Order(id: ${visitorOrder.id}) { id customerEmail } }`,
      `query { Booking(id: ${visitorBooking.id}) { id notes } }`,
    ]
    for (const query of queries) expectNoSecrets(await graphql(query), query)

    const users = JSON.parse(await graphql(queries[0])) as {
      data: { Users: { totalDocs: number } }
    }
    expect(users.data.Users.totalDocs).toBe(3 + SEED_USERS.members.length)
    const one = JSON.parse(await graphql(queries[1])) as { data: { Users: { totalDocs: number } } }
    expect(one.data.Users.totalDocs).toBe(0)
  })

  it('reads no queued job', async () => {
    await expect(
      payload.find({ collection: 'payload-jobs', user: viewer, overrideAccess: false }),
    ).rejects.toThrow(/not allowed/i)
    expect((await rest(viewerJwt, '/payload-jobs')).status).toBe(403)
  })
})

// Runs last: it seeds the database again.
describe('seeding a database again', () => {
  const marked = async (collection: 'users' | 'bookings' | 'payments') =>
    (await payload.find({ collection, limit: 1000, depth: 0, pagination: false })).docs.map(
      (doc) => doc.demoData,
    )

  // The whole seed runs again, which can take more than the default minute while the other test
  // files run beside it: hence the longer timeout.
  it('marks the new demo data although its ids were a visitor’s before', async () => {
    // A database from before the marker existed: nothing in it is demo data, and the rows the
    // seed makes after the reset get the ids of the rows it deleted.
    for (const collection of DEMO_DATA_COLLECTIONS) {
      await payload.db.updateMany({
        collection,
        data: { [DEMO_DATA_FIELD]: false },
        where: { id: { exists: true } },
        returning: false,
      })
    }
    expect((await marked('users')).some(Boolean)).toBe(false)

    await seed(payload)
    const users = await marked('users')
    expect(users).toHaveLength(3 + SEED_USERS.members.length)
    expect(users.every((value) => value === true)).toBe(true)
    for (const collection of ['bookings', 'payments'] as const) {
      const values = await marked(collection)
      expect(values.length, collection).toBeGreaterThan(0)
      expect(
        values.every((value) => value === true),
        collection,
      ).toBe(true)
    }
  }, 180_000)

  it('leaves a document that survives the reset as it was', async () => {
    const [survivor] = (await payload.find({ collection: 'users', limit: 1, sort: 'id' })).docs
    await payload.db.updateMany({
      collection: 'users',
      data: { [DEMO_DATA_FIELD]: false },
      where: { id: { equals: survivor.id } },
      returning: false,
    })
    const before = await documentsWithoutMarker(payload)
    expect(before.users).toHaveLength(1)
    await markDemoData(payload, { except: before })
    const after = await payload.findByID({ collection: 'users', id: survivor.id })
    expect(after.demoData).toBe(false)
    // Put back for whoever runs after this.
    await markDemoData(payload)
  })
})
