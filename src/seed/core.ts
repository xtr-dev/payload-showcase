import type { Payload } from 'payload'

import { slugify } from '@/hooks/slugify'
import { richText } from '@/lib/richtext'
import type { Booking, Session, Workshop } from '@/payload-types'

import { perms, STAFF_ROLES } from '@/permissions'

import { MEMBERSHIP_PLANS, SEED_USERS, TESTIMONIALS, WORKSHOPS } from './data'
import { uploadPhoto } from './media'
import type { SeedContext } from './types'

/** Site collections owned by the core seed, in an order that is safe to delete. */
export const CORE_COLLECTIONS = [
  'bookings',
  'sessions',
  'workshops',
  'membership-plans',
  'media',
  'users',
] as const

/** Removes every document from the core collections. */
export const resetCore = async (payload: Payload): Promise<void> => {
  for (const collection of CORE_COLLECTIONS) {
    await payload.delete({ collection, where: { id: { exists: true } }, overrideAccess: true })
  }
}

const atDaysFromNow = (inDays: number, hourUtc: number): string => {
  const date = new Date()
  date.setUTCDate(date.getUTCDate() + inDays)
  date.setUTCHours(hourUtc, 0, 0, 0)
  return date.toISOString()
}

/**
 * The small line above the homepage's heading. It says what the studio is and that it is by
 * the sea, which the photos and the texts are about, and names no town: the studio is
 * fictional, and a real place name would tell a visitor where to look for it.
 */
export const HERO_EYEBROW = 'Ceramics studio by the sea'

/**
 * What the seed wrote for a database that an earlier version filled, when the hero line and
 * the alt text of the dune photo named the town of Zandvoort. src/lib/keptData.ts replaces
 * exactly these texts at the next start and leaves anything an editor wrote alone.
 */
export const FORMER_TOWN_TEXTS = {
  heroEyebrow: 'Ceramics studio · Zandvoort aan Zee',
  dunesAlt:
    'A sandy path along a post fence and dune grass, leading down to the beach at Zandvoort.',
} as const

export const seedCore = async (payload: Payload): Promise<SeedContext> => {
  // The order in which the first four accounts are made decides their ids, and a member's id decides
  // whether they are inside the 50% rollout of `new-booking-flow`: the feature-flags plugin
  // hashes the flag's name with the id. In this order the first member (id 2) is inside it and
  // the second (id 3) is not, so the two demo logins show one booking form each.
  // tests/int/featureFlags.int.spec.ts fails when a change here, or in the plugin's hash, makes
  // that untrue.
  const admin = await payload.create({ collection: 'users', data: { ...SEED_USERS.admin } })

  const plans = []
  for (const plan of MEMBERSHIP_PLANS) {
    plans.push(
      await payload.create({
        collection: 'membership-plans',
        data: { ...plan, perks: plan.perks.map((perk) => ({ perk })) },
      }),
    )
  }

  const renewsAt = new Date()
  renewsAt.setUTCMonth(renewsAt.getUTCMonth() + 1)
  const members = []
  for (const [i, member] of SEED_USERS.members.entries()) {
    members.push(
      await payload.create({
        collection: 'users',
        data: {
          ...member,
          // The first member has an active membership so the account area has something to show.
          ...(i === 0
            ? {
                membershipPlan: plans[1].id,
                membershipStatus: 'active' as const,
                membershipRenewsAt: renewsAt.toISOString(),
              }
            : {}),
        },
      }),
    )
  }

  const viewer = await payload.create({ collection: 'users', data: { ...SEED_USERS.viewer } })

  // After the other accounts, so that their ids stay what the comment above relies on.
  const { teaches, ...instructorAccount } = SEED_USERS.instructor
  const instructor = await payload.create({ collection: 'users', data: instructorAccount })

  const workshops: Workshop[] = []
  const sessions: Session[] = []
  const sessionsByWorkshop: Session[][] = []
  for (const w of WORKSHOPS) {
    const image = await uploadPhoto(payload, w.photo)
    const workshop = await payload.create({
      collection: 'workshops',
      data: {
        title: w.title,
        slug: slugify(w.title),
        summary: w.summary,
        description: richText(...w.description, { h: 'What’s included' }, { ul: w.bullets }),
        price: w.price,
        capacity: w.capacity,
        format: w.format,
        level: w.level,
        duration: w.duration,
        weeks: w.weeks,
        instructor: w.instructor,
        featured: w.featured,
        images: [image.id],
        _status: 'published',
      },
    })
    workshops.push(workshop)
    const own: Session[] = []
    for (const s of w.sessions) {
      own.push(
        await payload.create({
          collection: 'sessions',
          depth: 0,
          data: {
            workshop: workshop.id,
            startsAt: atDaysFromNow(s.inDays, s.hourUtc),
            status: 'scheduled',
          },
        }),
      )
    }
    sessions.push(...own)
    sessionsByWorkshop.push(own)
  }

  // One unpublished draft, to demonstrate that the public only sees published workshops.
  await payload.create({
    collection: 'workshops',
    draft: true,
    data: {
      title: 'Raku Firing Weekend (draft)',
      slug: 'raku-firing-weekend',
      summary: 'Not announced yet: a weekend of raku firing on the beach.',
      price: 18500,
      capacity: 6,
      format: 'one-off',
      level: 'advanced',
      duration: 480,
      _status: 'draft',
    },
  })

  // The staff roles exist since the server started (src/plugins/permissions.ts). An admin may
  // have changed them in the panel since, and a seed brings the demo back to a known state.
  const roles = new Map<string, number>()
  for (const role of STAFF_ROLES) {
    const { docs } = await payload.find({
      collection: 'roles',
      where: { key: { equals: role.key } },
      depth: 0,
      limit: 1,
    })
    if (!docs[0]) throw new Error(`The role "${role.key}" does not exist. Restart the server.`)
    await payload.update({
      collection: 'roles',
      id: docs[0].id,
      data: {
        label: role.label,
        description: role.description,
        capabilities: [...role.capabilities],
      },
    })
    roles.set(role.key, docs[0].id)
  }
  // Roles are kept in memory for a few seconds. The grants below should count at once.
  perms.invalidateRoles(payload)

  // One grant per workshop the instructor teaches: the Instructor role within that workshop.
  // The grants of an earlier seed went with the accounts and workshops that `resetCore` deleted.
  for (const title of teaches) {
    const workshop = workshops.find((w) => w.title === title)
    if (!workshop) throw new Error(`The instructor teaches "${title}", which is not a workshop.`)
    await payload.create({
      collection: 'permission-grants',
      data: {
        holder: { relationTo: 'users', value: instructor.id },
        scope: { relationTo: 'workshops', value: workshop.id },
        roles: [roles.get('instructor')!],
      },
    })
  }

  const sessionOf = (workshopIndex: number, n = 0) => sessionsByWorkshop[workshopIndex][n]

  const bookings: Booking[] = []
  const bookingSeeds: Array<{ member: number; session: Session; status: Booking['status'] }> = [
    { member: 0, session: sessionOf(0), status: 'paid' },
    { member: 0, session: sessionOf(3), status: 'pending' },
    { member: 1, session: sessionOf(2), status: 'paid' },
  ]
  for (const b of bookingSeeds) {
    bookings.push(
      await payload.create({
        collection: 'bookings',
        data: { member: members[b.member].id, session: b.session.id, status: b.status },
      }),
    )
  }

  const heroImage = await uploadPhoto(payload, 'heroA')
  const heroImageB = await uploadPhoto(payload, 'heroB')
  const aboutImage = await uploadPhoto(payload, 'aboutShelves')
  const aboutSecondImage = await uploadPhoto(payload, 'aboutDunes')
  const membershipImage = await uploadPhoto(payload, 'membership')
  const giftCardsImage = await uploadPhoto(payload, 'giftCards')

  await payload.updateGlobal({
    slug: 'home',
    data: {
      hero: {
        eyebrow: HERO_EYEBROW,
        heading: 'Get your hands in the clay.',
        subheading:
          'Small, unhurried pottery classes in a sunny studio two streets from the sea. Come for an evening, stay for a six-week course, or make the studio yours as a member.',
        ctaLabel: 'Find a workshop',
        ctaHref: '/workshops',
        image: heroImage.id,
      },
      heroVariantB: {
        eyebrow: 'New to pottery?',
        heading: 'Your first bowl is one evening away.',
        subheading:
          'No experience needed. We provide the clay, a wheel and an apron, and we fire and glaze your best piece afterwards. The class has eight seats.',
        ctaLabel: 'Book a beginner class',
        ctaHref: `/workshops/${workshops[0].slug}`,
        image: heroImageB.id,
      },
      featuredHeading: 'Start here',
      featuredWorkshops: workshops.filter((w) => w.featured).map((w) => w.id),
      about: {
        heading: 'A small studio with a big kiln',
        body: richText(
          'Kiln & Co. started in 2019 in a former boat shed. Today it is a working studio with eight wheels, a glaze kitchen and three kilns (gas, electric and wood), run by potters Ilse and Noor.',
          'We keep classes small so there is time for everyone, and we fire everything you make in our own kilns. Members use the studio during opening hours and help shape what we teach next.',
        ),
        image: aboutImage.id,
        secondImage: aboutSecondImage.id,
      },
      testimonials: TESTIMONIALS,
    },
  })

  await payload.updateGlobal({
    slug: 'site-settings',
    data: {
      siteName: 'Kiln & Co.',
      tagline: 'Pottery workshops & studio membership by the sea',
      announcement: 'New dates for the Six-Week Wheel Course are open for booking.',
      openingHours: [
        { days: 'Tue – Fri', hours: '10:00 – 22:00' },
        { days: 'Sat – Sun', hours: '10:00 – 17:00' },
        { days: 'Mon', hours: 'Closed (kiln day)' },
      ],
      social: [
        { label: 'Instagram', url: 'https://instagram.com/' },
        { label: 'Newsletter', url: '/showcase#mailing' },
      ],
      pageImages: { membership: membershipImage.id, giftCards: giftCardsImage.id },
    },
  })

  return { admin, viewer, members, instructor, workshops, sessions, bookings, plans }
}
