import fs from 'fs'
import path from 'path'
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { configuredDemoAccounts, getDemoAccounts } from '@/lib/demoAccounts'
import type { Media } from '@/payload-types'
import { membershipOf } from '@/lib/membership'
import { seed } from '@/seed'
import { MEMBERSHIP_PLANS, SEED_USERS, WORKSHOPS } from '@/seed/data'
import { PRODUCT_SEEDS } from '@/seed/ecommerce'
import { PHOTO_DIR } from '@/seed/media'
import { PHOTOS } from '@/seed/photos'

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
      // The admin, the read-only viewer, the instructor and the members.
      users: 3 + SEED_USERS.members.length,
      // Plus one draft, and the wheel time of src/seed/subscriptions.ts with its four sessions.
      workshops: WORKSHOPS.length + 2,
      sessions: sessionCount + 4,
      bookings: 3,
      // One per workshop and per shop product, plus the two homepage heroes, the two pictures
      // of the homepage's studio section, and the membership and gift card pages.
      media: WORKSHOPS.length + PRODUCT_SEEDS.length + 6,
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
    expect(accounts.map((a) => `${a.name}, ${a.kind}`)).toEqual([
      'Mara Visser, member',
      'Jonas de Wit, member',
      'Lotte Smit, member',
      'Noor Hendriks, instructor, admin panel',
      'Pim Jansen, admin panel, read-only',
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
    expect(withoutAdmin.map((a) => a.role)).toEqual([
      'member',
      'member',
      'member',
      'staff',
      'viewer',
    ])
    expect(await getDemoAccounts(payload, { DEMO_LOGIN_PICKER: 'false' })).toEqual([])
    expect(configuredDemoAccounts({ DEMO_LOGIN_PICKER: 'true' })).toHaveLength(6)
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
      expect(accounts).toHaveLength(5)
    } finally {
      await payload.update({ collection: 'users', id: docs[0].id, data: { role: 'member' } })
    }
  })

  // The picker says in one line what each account has. These are the facts behind those lines
  // (`ABOUT` in src/lib/demoAccounts.ts).
  it('gives each demo account what the login picker says it has', async () => {
    const [maraSeed, jonasSeed, lotteSeed] = SEED_USERS.members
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

    const membership = async (member: number) => {
      const found = await membershipOf(payload, member)
      const price = found?.price as { product?: { name: string } } | undefined
      return { status: found?.status, plan: price?.product?.name }
    }

    const mara = await byEmail(maraSeed.email)
    expect(await membership(mara.id)).toEqual({ status: 'active', plan: 'Studio Member' })
    expect(await bookingStatuses(mara.id)).toEqual(['paid', 'pending'])
    expect(await unread(mara.id)).toBeGreaterThan(0)
    expect(mara.newsletter).toBe(true)

    const jonas = await byEmail(jonasSeed.email)
    expect(await membership(jonas.id)).toEqual({ status: 'past_due', plan: 'Open Studio' })
    expect(await bookingStatuses(jonas.id)).toEqual(['paid'])
    // His first card payment for a booking, and this month's membership payment.
    const { docs: failed } = await payload.find({
      collection: 'payments',
      where: { status: { equals: 'failed' } },
      depth: 1,
    })
    expect(failed).toHaveLength(2)
    expect(failed.every((p) => (p.invoice as { customer: number }).customer === jonas.id)).toBe(
      true,
    )

    const lotte = await byEmail(lotteSeed.email)
    expect(await membership(lotte.id)).toEqual({ status: 'canceled', plan: 'Open Studio' })
    expect(await bookingStatuses(lotte.id)).toEqual([])
  })

  it('fills the homepage and site settings', async () => {
    const home = await payload.findGlobal({ slug: 'home' })
    expect(home.hero?.heading).toBeTruthy()
    expect(home.heroVariantB?.heading).toBeTruthy()
    expect(home.featuredWorkshops).toHaveLength(3)
    expect(home.testimonials?.length).toBeGreaterThan(0)

    const settings = await payload.findGlobal({ slug: 'site-settings' })
    expect(settings.siteName).toBe('Kiln & Co.')

    // Each hero variant of the A/B test has its own photo, and the pages without a document of
    // their own get theirs from the site settings.
    const filename = (media: unknown) => (media as Media | null | undefined)?.filename
    expect(filename(home.hero?.image)).toBe(PHOTOS.heroA.file)
    expect(filename(home.heroVariantB?.image)).toBe(PHOTOS.heroB.file)
    expect(filename(home.about?.image)).toBe(PHOTOS.aboutShelves.file)
    expect(filename(home.about?.secondImage)).toBe(PHOTOS.aboutDunes.file)
    expect(filename(settings.pageImages?.membership)).toBe(PHOTOS.membership.file)
    expect(filename(settings.pageImages?.giftCards)).toBe(PHOTOS.giftCards.file)
  })

  it('stores every photo with its alt text and the smaller sizes the pages load', async () => {
    const { docs } = await payload.find({ collection: 'media', limit: 100 })
    const byName = new Map(docs.map((doc) => [doc.filename, doc]))
    for (const photo of Object.values(PHOTOS)) {
      const doc = byName.get(photo.file)
      expect(doc, photo.file).toBeDefined()
      expect(doc!.alt).toBe(photo.alt)
      expect(doc!.mimeType).toBe('image/webp')
      expect(doc!.width, photo.file).toBeGreaterThanOrEqual(720)
      expect(doc!.sizes?.small?.width).toBe(480)
      expect(doc!.sizes?.small?.url).toMatch(/\.webp$/)
      // The dune photo is 720 pixels wide: no 800 pixel copy is made of a narrower original.
      if (doc!.width! > 800) expect(doc!.sizes?.medium?.width).toBe(800)
      for (const name of [doc!.filename, doc!.sizes?.small?.filename]) {
        expect(fs.existsSync(path.join(process.env.MEDIA_DIR!, name!)), name!).toBe(true)
      }
    }
    // The products without a photo keep their illustration, which has no smaller copies.
    const illustrations = docs.filter((doc) => doc.mimeType === 'image/svg+xml')
    expect(illustrations.map((doc) => doc.filename).sort()).toEqual([
      'shop-kc-bowl.svg',
      'shop-kc-raku.svg',
    ])
    expect(illustrations.every((doc) => !doc.sizes?.small?.url)).toBe(true)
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

describe('seed photos', () => {
  const photos = Object.values(PHOTOS)

  it('has a file for every listed photo, and no file that is not listed', () => {
    expect(fs.readdirSync(PHOTO_DIR).sort()).toEqual(photos.map((photo) => photo.file).sort())
  })

  it('keeps every file small enough to commit and to serve to a phone', () => {
    for (const photo of photos) {
      const { size } = fs.statSync(path.join(PHOTO_DIR, photo.file))
      expect(size, photo.file).toBeLessThan(200_000)
    }
  })

  it('credits every photo in CREDITS.md', () => {
    const credits = fs.readFileSync(path.resolve(process.cwd(), 'CREDITS.md'), 'utf8')
    for (const photo of photos) {
      const row = credits.split('\n').find((line) => line.includes(`\`${photo.file}\``))
      expect(row, photo.file).toBeDefined()
      expect(row).toContain(`[${photo.photographer}](${photo.profileUrl})`)
      expect(row).toContain(`(${photo.sourceUrl})`)
    }
  })

  it('describes every photo in one sentence that does not announce itself as a picture', () => {
    for (const photo of photos) {
      expect(photo.alt, photo.file).toMatch(/^[A-Z].*\.$/)
      expect(photo.alt, photo.file).not.toMatch(/\b(image|photo|picture) of\b/i)
      expect(photo.alt.length, photo.file).toBeLessThanOrEqual(125)
    }
  })
})
