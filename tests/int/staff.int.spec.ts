import { handleEndpoints, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { DEMO_DATA_FIELD } from '@/access/viewer'
import type { Booking, Workshop } from '@/payload-types'
import { perms, STAFF_ROLES } from '@/permissions'
import { seed, type SeedContext } from '@/seed'
import { SEED_USERS } from '@/seed/data'

import { getTestPayload, type TestPayload } from '../helpers/payload'

/**
 * Studio staff and the permissions plugin (src/permissions.ts). The seeded instructor holds the
 * Instructor role in the two workshops she teaches, through one grant each. These tests hold her
 * to that over REST, the way her browser in the admin panel reaches the server, and check that
 * members, visitors and the admin are where they were before the plugin.
 */

let t: TestPayload
let payload: Payload
let ctx: SeedContext
const jwt: Record<string, string> = {}
/** The two workshops the instructor teaches, and one she does not. */
let hers: Workshop[]
let other: Workshop

type Answer = { status: number; json: any } // eslint-disable-line @typescript-eslint/no-explicit-any

const rest = async (
  who: 'admin' | 'instructor' | 'mara' | 'jonas' | null,
  path: string,
  write?: { method: 'POST' | 'PATCH' | 'DELETE'; body?: unknown },
): Promise<Answer> => {
  const res = await handleEndpoints({
    config: payload.config,
    request: new Request(`http://localhost/api${path}`, {
      method: write?.method ?? 'GET',
      headers: {
        ...(who ? { Authorization: `JWT ${jwt[who]}` } : {}),
        ...(write?.body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: write?.body === undefined ? undefined : JSON.stringify(write.body),
    }),
  })
  const text = await res.text()
  let json: unknown = null
  try {
    json = JSON.parse(text)
  } catch {
    // Not JSON: the status is what the test looks at.
  }
  return { status: res.status, json }
}

const relId = (value: unknown): number =>
  value && typeof value === 'object' ? (value as { id: number }).id : (value as number)

const publicTitle = async (workshop: Workshop): Promise<string> =>
  (await rest(null, `/workshops/${workshop.id}`)).json.title

beforeAll(async () => {
  t = await getTestPayload()
  payload = t.payload
  ctx = await seed(payload)
  const accounts = {
    admin: SEED_USERS.admin,
    instructor: SEED_USERS.instructor,
    mara: SEED_USERS.members[0],
    jonas: SEED_USERS.members[1],
  }
  for (const [who, account] of Object.entries(accounts)) {
    const login = await payload.login({
      collection: 'users',
      data: { email: account.email, password: account.password },
    })
    jwt[who] = login.token!
  }
  const taught: readonly string[] = SEED_USERS.instructor.teaches
  hers = ctx.workshops.filter((w) => taught.includes(w.title))
  other = ctx.workshops.find((w) => !taught.includes(w.title))!
})

afterAll(async () => {
  await t?.cleanup()
})

describe('the seeded roles and grants', () => {
  it('creates the staff roles with the capabilities the code lists', async () => {
    const { docs } = await payload.find({ collection: 'roles', sort: 'key', depth: 0 })
    expect(docs.map((role) => [role.key, role.capabilities])).toEqual(
      [...STAFF_ROLES]
        .sort((a, b) => a.key.localeCompare(b.key))
        .map((role) => [role.key, [...role.capabilities]]),
    )
  })

  it('gives the instructor one grant per workshop she teaches, and no role of her own', async () => {
    expect(hers).toHaveLength(2)
    expect(ctx.instructor.role).toBe('staff')
    const instructor = await payload.findByID({ collection: 'users', id: ctx.instructor.id })
    expect(instructor.roles ?? []).toEqual([])
    const { docs } = await payload.find({ collection: 'permission-grants', depth: 0 })
    expect(docs.map((grant) => [grant.holder.value, grant.scope.value]).sort()).toEqual(
      hers.map((workshop) => [ctx.instructor.id, workshop.id]).sort(),
    )
    expect(
      docs.every((grant) => (grant as unknown as Record<string, unknown>)[DEMO_DATA_FIELD]),
    ).toBe(true)
  })

  it('puts the roles back and makes the grants once when the seed runs again', async () => {
    const [role] = (
      await payload.find({ collection: 'roles', where: { key: { equals: 'instructor' } } })
    ).docs
    await payload.update({
      collection: 'roles',
      id: role.id,
      data: { capabilities: ['workshops:read', 'workshops:publish'] },
    })
    ctx = await seed(payload)
    const again = await payload.findByID({ collection: 'roles', id: role.id })
    expect(again.capabilities).toEqual([...STAFF_ROLES[0].capabilities])
    expect((await payload.count({ collection: 'permission-grants' })).totalDocs).toBe(2)
    const taught: readonly string[] = SEED_USERS.instructor.teaches
    hers = ctx.workshops.filter((w) => taught.includes(w.title))
    other = ctx.workshops.find((w) => !taught.includes(w.title))!
    for (const [who, account] of Object.entries({
      admin: SEED_USERS.admin,
      instructor: SEED_USERS.instructor,
      mara: SEED_USERS.members[0],
      jonas: SEED_USERS.members[1],
    })) {
      jwt[who] = (
        await payload.login({
          collection: 'users',
          data: { email: account.email, password: account.password },
        })
      ).token!
    }
  }, 240_000)
})

describe('the instructor', () => {
  it('may open the admin panel, and a member may not', async () => {
    const access = payload.collections.users.config.access
    const as = (user: unknown) =>
      ({ req: { user: { ...(user as object), collection: 'users' }, payload } }) as never
    expect(await access.admin!(as(ctx.instructor))).toBe(true)
    expect(await access.admin!(as(ctx.members[0]))).toBe(false)
  })

  it('holds the Instructor role in her two workshops and nothing everywhere', async () => {
    const me = (await rest('instructor', '/permissions/me')).json
    expect(me.global).toEqual([])
    expect(me.superUser).toBe(false)
    expect(Object.keys(me.scopes.workshops).map(Number).sort()).toEqual(
      hers.map((w) => w.id).sort(),
    )
    for (const capabilities of Object.values(me.scopes.workshops)) {
      expect([...(capabilities as string[])].sort()).toEqual(
        [...STAFF_ROLES[0].capabilities].sort(),
      )
    }
  })

  it('reads the bookings of her workshops only', async () => {
    const all = await payload.find({ collection: 'bookings', depth: 0, limit: 100 })
    const expected = all.docs
      .filter((booking) => hers.some((w) => w.id === relId(booking.workshop)))
      .map((booking) => booking.id)
      .sort()
    expect(expected.length).toBeGreaterThan(0)
    expect(expected.length).toBeLessThan(all.docs.length)
    const seen = await rest('instructor', '/bookings?depth=0&limit=100')
    expect(seen.status).toBe(200)
    expect(seen.json.docs.map((booking: Booking) => booking.id).sort()).toEqual(expected)

    const foreign = all.docs.find((booking) => !expected.includes(booking.id))!
    expect((await rest('instructor', `/bookings/${foreign.id}`)).status).toBe(404)
    expect(
      (
        await rest('instructor', `/bookings/${expected[0]}`, {
          method: 'PATCH',
          body: { notes: 'x' },
        })
      ).status,
    ).toBe(403)
    expect(
      (await rest('instructor', `/bookings/${expected[0]}`, { method: 'DELETE' })).status,
    ).toBe(403)
  })

  it('does not read a booking that a visitor made in one of her workshops', async () => {
    // The instructor account is shared by every visitor of the demo. What another visitor books
    // after the seed carries no demo data marker, and the shared account does not read it.
    const session = ctx.sessions.find(
      (s) =>
        relId(s.workshop) === hers[0].id &&
        !ctx.bookings.some((booking) => relId(booking.session) === s.id),
    )!
    const visitor = await payload.create({
      collection: 'users',
      data: {
        name: 'Vera Bezoeker',
        email: 'vera@example.org',
        password: 'pw-123456',
        role: 'member',
      },
    })
    const booking = await payload.create({
      collection: 'bookings',
      data: {
        member: visitor.id,
        session: session.id,
        status: 'pending',
        notes: 'allergic to cobalt',
      },
    })
    try {
      expect(relId(booking.workshop)).toBe(hers[0].id)
      const seen = await rest('instructor', '/bookings?depth=0&limit=100')
      expect(seen.json.docs.map((b: Booking) => b.id)).not.toContain(booking.id)
      expect((await rest('instructor', `/bookings/${booking.id}`)).status).toBe(404)
      expect(JSON.stringify(seen.json)).not.toContain('cobalt')
      // A member of staff with an account of their own reads it: the rule is about the shared
      // demo account, not about the role.
      const own = await payload.create({
        collection: 'users',
        data: {
          name: 'Eigen Docent',
          email: 'docent@example.org',
          password: 'pw-123456',
          role: 'staff',
        },
      })
      const [role] = (
        await payload.find({ collection: 'roles', where: { key: { equals: 'instructor' } } })
      ).docs
      await payload.create({
        collection: 'permission-grants',
        data: {
          holder: { relationTo: 'users', value: own.id },
          scope: { relationTo: 'workshops', value: hers[0].id },
          roles: [role.id],
        },
      })
      const found = await payload.find({
        collection: 'bookings',
        user: { ...own, collection: 'users' },
        overrideAccess: false,
        depth: 0,
      })
      expect(found.docs.map((b) => b.id)).toContain(booking.id)
      expect(found.docs.every((b) => relId(b.workshop) === hers[0].id)).toBe(true)
      await payload.delete({ collection: 'users', id: own.id })
    } finally {
      await payload.delete({ collection: 'bookings', id: booking.id })
      await payload.delete({ collection: 'users', id: visitor.id })
    }
  })

  it('saves a change to her own workshop as a draft, and the public page keeps the published text', async () => {
    const [workshop] = hers
    const before = await publicTitle(workshop)
    const draft = await rest('instructor', `/workshops/${workshop.id}?draft=true`, {
      method: 'PATCH',
      body: { title: 'A title only the studio sees', _status: 'draft' },
    })
    expect(draft.status).toBe(200)
    expect(await publicTitle(workshop)).toBe(before)
    expect((await rest(null, `/workshops/${workshop.id}`)).json._status).toBe('published')
    // What a visitor pays and reads comes from the published workshop, not from her draft.
    const priced = await rest('instructor', `/workshops/${workshop.id}?draft=true`, {
      method: 'PATCH',
      body: { price: 1, _status: 'draft' },
    })
    expect(priced.status).toBe(200)
    const session = ctx.sessions.find(
      (s) =>
        relId(s.workshop) === workshop.id &&
        !ctx.bookings.some((booking) => relId(booking.session) === s.id),
    )!
    const booked = await rest('jonas', '/bookings', {
      method: 'POST',
      body: { session: session.id },
    })
    expect(booked.status).toBe(201)
    expect(booked.json.doc.amount).toBe(workshop.price)
    await payload.delete({ collection: 'bookings', id: booked.json.doc.id })
    // She reads her own draft back, which the public does not.
    const mine = await rest('instructor', `/workshops/${workshop.id}?draft=true`)
    expect(mine.json.title).toBe('A title only the studio sees')
    // Asking for drafts gives the public nothing more: the newest version is a draft now, and
    // the public reads published versions only.
    expect((await rest(null, `/workshops/${workshop.id}?draft=true`)).status).toBe(404)
  })

  it('cannot publish, unpublish or write to the published workshop', async () => {
    const [workshop] = hers
    const before = await publicTitle(workshop)
    // An update that names the published status is refused by the access function, with
    // Payload's own message. The others are refused by the collection's hook, which says why.
    const refused = /not allowed|Publishing them needs the capability workshops:publish/
    const attempts: Array<[string, string, unknown]> = [
      [
        'publish',
        `/workshops/${workshop.id}?draft=true`,
        { title: 'Defaced', _status: 'published' },
      ],
      [
        'publish without draft',
        `/workshops/${workshop.id}`,
        { title: 'Defaced', _status: 'published' },
      ],
      ['plain update', `/workshops/${workshop.id}`, { title: 'Defaced' }],
      ['unpublish', `/workshops/${workshop.id}`, { _status: 'draft' }],
    ]
    for (const [name, path, body] of attempts) {
      const answer = await rest('instructor', path, { method: 'PATCH', body })
      expect(answer.status, name).toBe(403)
      expect(answer.json.errors[0].message, name).toMatch(refused)
    }
    const bulk = await rest('instructor', `/workshops?where[id][equals]=${workshop.id}`, {
      method: 'PATCH',
      body: { title: 'Defaced' },
    })
    expect(bulk.status).toBe(403)
    const versions = await rest(
      'instructor',
      `/workshops/versions?where[parent][equals]=${workshop.id}&limit=1`,
    )
    expect(versions.status).toBe(200)
    const restore = await rest('instructor', `/workshops/versions/${versions.json.docs[0].id}`, {
      method: 'POST',
    })
    expect(restore.status).toBe(403)
    expect(await publicTitle(workshop)).toBe(before)
    expect((await rest(null, `/workshops/${workshop.id}`)).json._status).toBe('published')
    // The panel asks this to decide whether to show the Publish button.
    const access = payload.collections.workshops.config.access
    const req = { user: { ...ctx.instructor, collection: 'users' }, payload, context: {} } as never
    expect(await access.update!({ req, id: workshop.id, data: { _status: 'published' } })).toBe(
      false,
    )
    expect(await access.update!({ req, id: workshop.id, data: { _status: 'draft' } })).not.toBe(
      false,
    )
  })

  it('reads another workshop as the public does and cannot change it', async () => {
    expect((await rest('instructor', `/workshops/${other.id}`)).status).toBe(200)
    for (const path of [`/workshops/${other.id}?draft=true`, `/workshops/${other.id}`]) {
      const answer = await rest('instructor', path, {
        method: 'PATCH',
        body: { title: 'Mine now' },
      })
      expect(answer.status, path).toBe(403)
    }
    expect(await publicTitle(other)).toBe(other.title)
    // The unpublished workshop is nobody's to see without a role.
    const drafts = await rest(
      'instructor',
      '/workshops?draft=true&where[_status][equals]=draft&limit=100',
    )
    expect(
      drafts.json.docs
        .map((w: Workshop) => w.id)
        .every((id: number) => hers.some((w) => w.id === id)),
    ).toBe(true)
  })

  it('cannot create or delete a workshop, plan a session or move a booking', async () => {
    const session = ctx.sessions.find((s) => relId(s.workshop) === hers[0].id)!
    const attempts: Array<[string, 'POST' | 'PATCH' | 'DELETE', unknown]> = [
      ['/workshops', 'POST', { title: 'New', summary: 'x', price: 1, capacity: 1, duration: 60 }],
      [`/workshops/${hers[0].id}`, 'DELETE', undefined],
      [
        '/sessions',
        'POST',
        { workshop: hers[0].id, startsAt: new Date(Date.now() + 864e5).toISOString() },
      ],
      [`/sessions/${session.id}`, 'PATCH', { status: 'cancelled' }],
      [`/sessions/${session.id}`, 'DELETE', undefined],
    ]
    for (const [path, method, body] of attempts) {
      expect((await rest('instructor', path, { method, body })).status, `${method} ${path}`).toBe(
        403,
      )
    }
  })

  it('cannot give herself or anyone a role, a capability or a grant', async () => {
    const [role] = (await payload.find({ collection: 'roles', where: { key: { equals: 'shop' } } }))
      .docs
    const self = await rest('instructor', `/users/${ctx.instructor.id}`, {
      method: 'PATCH',
      body: { roles: [role.id] },
    })
    expect(self.status).toBe(403)
    const capability = await rest('instructor', `/users/${ctx.instructor.id}`, {
      method: 'PATCH',
      body: { capabilities: ['*'] },
    })
    expect(capability.status).toBe(403)
    const kilnRole = await rest('instructor', `/users/${ctx.instructor.id}`, {
      method: 'PATCH',
      body: { role: 'admin' },
    })
    expect(kilnRole.json?.doc?.role ?? 'staff').toBe('staff')
    const grant = await rest('instructor', '/permission-grants', {
      method: 'POST',
      body: {
        holder: { relationTo: 'users', value: ctx.instructor.id },
        scope: { relationTo: 'workshops', value: other.id },
        capabilities: ['workshops:update'],
      },
    })
    expect(grant.status).toBe(403)
    const editRole = await rest('instructor', `/roles/${role.id}`, {
      method: 'PATCH',
      body: { capabilities: ['*'] },
    })
    expect(editRole.status).toBe(403)
    const after = await payload.findByID({ collection: 'users', id: ctx.instructor.id })
    expect(after.role).toBe('staff')
    expect(after.roles ?? []).toEqual([])
    expect(after.capabilities ?? []).toEqual([])
    expect((await payload.count({ collection: 'permission-grants' })).totalDocs).toBe(2)
  })

  it('reads the accounts of the people who booked her workshops, and changes none', async () => {
    const seen = await rest('instructor', '/bookings?depth=0&limit=100')
    const attendees = [...new Set<number>(seen.json.docs.map((b: Booking) => relId(b.member)))]
    expect(attendees.length).toBeGreaterThan(0)
    const users = await rest('instructor', '/users?depth=0&limit=100')
    expect(users.status).toBe(200)
    expect(users.json.docs.map((doc: { id: number }) => doc.id).sort()).toEqual(
      [ctx.instructor.id, ...attendees].sort(),
    )
    // The admin and the viewer booked nothing with her, so she does not read them.
    expect((await rest('instructor', `/users/${ctx.admin.id}`)).status).toBe(404)
    expect(
      (
        await rest('instructor', `/users/${attendees[0]}`, {
          method: 'PATCH',
          body: { newsletter: true },
        })
      ).status,
    ).toBe(403)
    // A booking read with its relations filled in names the member.
    const [first] = (await rest('instructor', '/bookings?depth=1&limit=1')).json.docs
    expect(typeof first.member.name).toBe('string')
  })

  it('is no shop administrator and reads nobody else’s orders or payments', async () => {
    for (const collection of ['orders', 'payments', 'refunds', 'invoices'] as const) {
      const answer = await rest('instructor', `/${collection}?depth=0&limit=100`)
      expect(answer.status, collection).toBe(200)
      expect(answer.json.docs, collection).toEqual([])
    }
    const [product] = (await payload.find({ collection: 'products', limit: 1 })).docs
    expect(
      (
        await rest('instructor', `/products/${product.id}`, {
          method: 'PATCH',
          body: { title: 'x' },
        })
      ).status,
    ).toBe(403)
  })

  it('keeps the name, email and password of the shared account', async () => {
    const answer = await rest('instructor', `/users/${ctx.instructor.id}`, {
      method: 'PATCH',
      body: { name: 'Somebody else' },
    })
    expect(answer.status).toBe(400)
  })
})

describe('a role that an admin edits in the panel', () => {
  it('lets the instructor publish from her next request once the role holds workshops:publish', async () => {
    const [workshop] = hers
    const [role] = (
      await payload.find({ collection: 'roles', where: { key: { equals: 'instructor' } } })
    ).docs
    const edit = await rest('admin', `/roles/${role.id}`, {
      method: 'PATCH',
      body: { capabilities: [...STAFF_ROLES[0].capabilities, 'workshops:publish'] },
    })
    expect(edit.status).toBe(200)
    try {
      const published = await rest('instructor', `/workshops/${workshop.id}`, {
        method: 'PATCH',
        body: { summary: 'A summary the instructor published.', _status: 'published' },
      })
      expect(published.status).toBe(200)
      expect((await rest(null, `/workshops/${workshop.id}`)).json.summary).toBe(
        'A summary the instructor published.',
      )
      // Still within her own workshops only.
      expect(
        (
          await rest('instructor', `/workshops/${other.id}`, {
            method: 'PATCH',
            body: { summary: 'x', _status: 'published' },
          })
        ).status,
      ).toBe(403)
    } finally {
      await payload.update({
        collection: 'roles',
        id: role.id,
        data: { capabilities: [...STAFF_ROLES[0].capabilities] },
      })
      perms.invalidateRoles(payload)
    }
  })
})

describe('the Shop role', () => {
  it('makes a member of staff a shop administrator and nothing else', async () => {
    const [role] = (await payload.find({ collection: 'roles', where: { key: { equals: 'shop' } } }))
      .docs
    const shopkeeper = await payload.create({
      collection: 'users',
      data: {
        name: 'Sanne Winkel',
        email: 'sanne@example.org',
        password: 'pw-123456',
        role: 'staff',
        roles: [role.id],
      },
    })
    jwt.shop = (
      await payload.login({
        collection: 'users',
        data: { email: 'sanne@example.org', password: 'pw-123456' },
      })
    ).token!
    const as = (path: string, write?: Parameters<typeof rest>[2]) =>
      rest('shop' as never, path, write)
    try {
      const orders = await payload.count({ collection: 'orders' })
      expect((await as('/orders?limit=1')).json.totalDocs).toBe(orders.totalDocs)
      const payments = await payload.count({ collection: 'payments' })
      expect((await as('/payments?limit=1')).json.totalDocs).toBe(payments.totalDocs)
      const [product] = (await payload.find({ collection: 'products', limit: 1 })).docs
      const edit = await as(`/products/${product.id}`, {
        method: 'PATCH',
        body: { summary: 'Edited by the shop.' },
      })
      expect(edit.status).toBe(200)
      await payload.update({
        collection: 'products',
        id: product.id,
        data: { summary: product.summary },
      })
      // Nothing of the studio's own collections.
      expect((await as('/bookings?limit=100')).json.docs).toEqual([])
      expect(
        (await as(`/workshops/${other.id}?draft=true`, { method: 'PATCH', body: { title: 'x' } }))
          .status,
      ).toBe(403)
      expect(
        (
          await as(
            `/payments/${(await payload.find({ collection: 'payments', limit: 1 })).docs[0].id}`,
            { method: 'PATCH', body: { status: 'failed' } },
          )
        ).status,
      ).toBe(403)
    } finally {
      await payload.delete({ collection: 'users', id: shopkeeper.id })
    }
  })
})

describe('everybody else is where they were', () => {
  it('the admin reads and writes everything, drafts included', async () => {
    const workshops = await rest('admin', '/workshops?draft=true&limit=100')
    expect(workshops.json.totalDocs).toBe(ctx.workshops.length + 1)
    expect((await rest('admin', '/bookings?limit=100')).json.totalDocs).toBe(ctx.bookings.length)
    const edit = await rest('admin', `/workshops/${other.id}`, {
      method: 'PATCH',
      body: { featured: other.featured, _status: 'published' },
    })
    expect(edit.status).toBe(200)
    const me = (await rest('admin', '/permissions/me')).json
    expect(me.superUser).toBe(true)
  })

  it('a member reads their own bookings and no draft, and writes neither', async () => {
    const mine = await rest('mara', '/bookings?depth=0&limit=100')
    expect(mine.json.docs.length).toBeGreaterThan(0)
    expect(mine.json.docs.every((b: Booking) => relId(b.member) === ctx.members[0].id)).toBe(true)
    expect((await rest('mara', '/workshops?draft=true&limit=100')).json.totalDocs).toBe(
      ctx.workshops.length,
    )
    expect(
      (
        await rest('mara', `/workshops/${other.id}?draft=true`, {
          method: 'PATCH',
          body: { title: 'x' },
        })
      ).status,
    ).toBe(403)
    expect(
      (
        await rest('mara', `/bookings/${mine.json.docs[0].id}`, {
          method: 'PATCH',
          body: { status: 'paid' },
        })
      ).status,
    ).toBe(403)
    expect((await rest('mara', '/permissions/me')).json).toMatchObject({
      global: [],
      scopes: {},
      superUser: false,
    })
  })

  it('a visitor reads published workshops and their sessions, and no booking', async () => {
    expect((await rest(null, '/workshops?limit=100')).json.totalDocs).toBe(ctx.workshops.length)
    expect((await rest(null, '/sessions?limit=100')).json.totalDocs).toBe(ctx.sessions.length)
    expect((await rest(null, '/bookings')).status).toBe(403)
    expect((await rest(null, '/roles')).status).toBe(403)
    expect((await rest(null, '/permission-grants')).status).toBe(403)
  })

  it('a member still books a session over REST, for themselves', async () => {
    const session = ctx.sessions.find(
      (s) => !ctx.bookings.some((booking) => relId(booking.session) === s.id),
    )!
    const made = await rest('jonas', '/bookings', {
      method: 'POST',
      body: { session: session.id, member: ctx.members[0].id, workshop: other.id },
    })
    expect(made.status).toBe(201)
    expect(relId(made.json.doc.member)).toBe(ctx.members[1].id)
    expect(relId(made.json.doc.workshop)).toBe(relId(session.workshop))
    await payload.delete({ collection: 'bookings', id: made.json.doc.id })
  })
})
