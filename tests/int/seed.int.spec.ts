import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { configuredDemoAccounts, getDemoAccounts } from '@/lib/demoAccounts'
import { seed } from '@/seed'
import { MEMBERSHIP_PLANS, SEED_USERS, WORKSHOPS } from '@/seed/data'
import { PRODUCT_SEEDS } from '@/seed/ecommerce'

import { getTestPayload, type TestPayload } from '../helpers/payload'

let t: TestPayload
let payload: Payload

beforeAll(async () => {
  t = await getTestPayload()
  payload = t.payload
})

afterAll(async () => {
  await t?.cleanup()
})

const counts = async () => {
  const of = async (
    collection: 'users' | 'workshops' | 'sessions' | 'bookings' | 'media' | 'membership-plans',
  ) => (await payload.count({ collection })).totalDocs
  return {
    users: await of('users'),
    workshops: (await payload.find({ collection: 'workshops', draft: true, limit: 0 })).totalDocs,
    sessions: await of('sessions'),
    bookings: await of('bookings'),
    media: await of('media'),
    plans: await of('membership-plans'),
  }
}

describe('seed', () => {
  it('creates the demo data', async () => {
    const ctx = await seed(payload)
    const sessionCount = WORKSHOPS.reduce((n, w) => n + w.sessions.length, 0)

    expect(await counts()).toEqual({
      users: 1 + SEED_USERS.members.length,
      workshops: WORKSHOPS.length + 1, // plus one draft
      sessions: sessionCount,
      bookings: 3,
      // One per workshop and per shop product, plus hero and about art.
      media: WORKSHOPS.length + PRODUCT_SEEDS.length + 2,
      plans: MEMBERSHIP_PLANS.length,
    })
    expect(ctx.workshops.every((w) => w._status === 'published')).toBe(true)
    expect(ctx.sessions.every((s) => new Date(s.startsAt) > new Date())).toBe(true)
  })

  it('creates working logins with the documented credentials', async () => {
    const admin = await payload.login({
      collection: 'users',
      data: { email: SEED_USERS.admin.email, password: SEED_USERS.admin.password },
    })
    expect(admin.user?.role).toBe('admin')

    for (const member of SEED_USERS.members) {
      const { user } = await payload.login({
        collection: 'users',
        data: { email: member.email, password: member.password },
      })
      expect(user?.role).toBe('member')
    }
  })

  it('offers the seeded accounts in the login picker, members first', async () => {
    const accounts = await getDemoAccounts(payload, {})
    expect(accounts.map((a) => `${a.name}, ${a.role}`)).toEqual([
      'Mara Visser, member',
      'Jonas de Wit, member',
      'Ilse Bakker, admin',
    ])
    for (const account of accounts) {
      expect(account.about).not.toBe('')
      const { user } = await payload.login({
        collection: 'users',
        data: { email: account.email, password: account.password },
      })
      expect(user?.role).toBe(account.role)
    }
  })

  it('leaves the admin out of the picker, or switches it off, by environment variable', async () => {
    const withoutAdmin = await getDemoAccounts(payload, { DEMO_LOGIN_PICKER_ADMIN: 'false' })
    expect(withoutAdmin.map((a) => a.role)).toEqual(['member', 'member'])
    expect(await getDemoAccounts(payload, { DEMO_LOGIN_PICKER: 'false' })).toEqual([])
    expect(configuredDemoAccounts({ DEMO_LOGIN_PICKER: 'true' })).toHaveLength(3)
  })

  it('lists only the demo accounts that exist with their seeded role', async () => {
    const [mara] = SEED_USERS.members
    const { docs } = await payload.find({
      collection: 'users',
      where: { email: { equals: mara.email } },
    })
    await payload.update({ collection: 'users', id: docs[0].id, data: { role: 'admin' } })
    try {
      const accounts = await getDemoAccounts(payload, {})
      expect(accounts.map((a) => a.email)).not.toContain(mara.email)
      expect(accounts).toHaveLength(2)
    } finally {
      await payload.update({ collection: 'users', id: docs[0].id, data: { role: 'member' } })
    }
  })

  // The picker says in one line what each account has. These are the facts behind those lines
  // (`ABOUT` in src/lib/demoAccounts.ts).
  it('gives each demo account what the login picker says it has', async () => {
    const [maraSeed, jonasSeed] = SEED_USERS.members
    const byEmail = async (email: string) =>
      (await payload.find({ collection: 'users', where: { email: { equals: email } }, depth: 1 }))
        .docs[0]
    const bookingStatuses = async (member: number) =>
      (await payload.find({ collection: 'bookings', where: { member: { equals: member } } })).docs
        .map((b) => b.status)
        .sort()
    const unread = async (member: number) =>
      (
        await payload.count({
          collection: 'notifications',
          where: { and: [{ recipient: { equals: member } }, { isRead: { not_equals: true } }] },
        })
      ).totalDocs

    const mara = await byEmail(maraSeed.email)
    expect(mara.membershipStatus).toBe('active')
    expect((mara.membershipPlan as { name: string }).name).toBe('Studio Member')
    expect(await bookingStatuses(mara.id)).toEqual(['paid', 'pending'])
    expect(await unread(mara.id)).toBeGreaterThan(0)
    expect(mara.newsletter).toBe(true)

    const jonas = await byEmail(jonasSeed.email)
    expect(jonas.membershipStatus).toBe('none')
    expect(jonas.membershipPlan ?? null).toBeNull()
    expect(await bookingStatuses(jonas.id)).toEqual(['paid'])
    const { docs: failed } = await payload.find({
      collection: 'payments',
      where: { status: { equals: 'failed' } },
      depth: 1,
    })
    expect(failed).toHaveLength(1)
    expect((failed[0].invoice as { customer: number }).customer).toBe(jonas.id)
  })

  it('fills the homepage and site settings', async () => {
    const home = await payload.findGlobal({ slug: 'home' })
    expect(home.hero?.heading).toBeTruthy()
    expect(home.heroVariantB?.heading).toBeTruthy()
    expect(home.featuredWorkshops).toHaveLength(3)
    expect(home.testimonials?.length).toBeGreaterThan(0)

    const settings = await payload.findGlobal({ slug: 'site-settings' })
    expect(settings.siteName).toBe('Kiln & Co.')
  })

  it('keeps seat counts consistent with the seeded bookings', async () => {
    const { docs: bookings } = await payload.find({ collection: 'bookings', depth: 2 })
    for (const booking of bookings) {
      const session = booking.session as { seatsLeft: number; workshop: { capacity: number } }
      expect(session.seatsLeft).toBe(session.workshop.capacity - 1)
    }
  })

  it('can be re-run and resets to the same state', async () => {
    const before = await counts()
    await seed(payload)
    expect(await counts()).toEqual(before)
  })
})
