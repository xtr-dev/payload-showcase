import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { getMailboxMessage } from '@/lib/mailbox'
import { MAIL_OUTBOX_SLUG } from '@/lib/mailOutbox'
import { MAIL_QUEUES, TEMPLATES } from '@/lib/mailing'
import { pointStoredLinksAtSite } from '@/lib/storedLinks'
import { seed } from '@/seed'

import { getTestPayload, type TestPayload } from '../helpers/payload'

/**
 * The Docker image seeds its demo data while it is built, without NEXT_PUBLIC_SERVER_URL, and
 * the container gets the variable when it starts. These tests seed the same way and then start
 * "on a host": the links in the seeded mail have to follow.
 */

const HOST = 'https://kiln.example'
const DEFAULT = 'http://localhost:3000'
const MAIL_COLLECTIONS = ['emails', MAIL_OUTBOX_SLUG, 'email-templates'] as const

let t: TestPayload
let payload: Payload
const envBefore = process.env.NEXT_PUBLIC_SERVER_URL

/** Every stored mail document and template, as one string per collection. */
const stored = async (): Promise<Record<string, string>> => {
  const result: Record<string, string> = {}
  for (const collection of MAIL_COLLECTIONS) {
    const { docs } = await payload.find({ collection, limit: 1000, depth: 0 })
    expect(docs.length, collection).toBeGreaterThan(0)
    result[collection] = JSON.stringify(docs)
  }
  return result
}

beforeAll(async () => {
  delete process.env.NEXT_PUBLIC_SERVER_URL
  t = await getTestPayload()
  payload = t.payload
  await seed(payload)
})

afterAll(async () => {
  if (envBefore === undefined) delete process.env.NEXT_PUBLIC_SERVER_URL
  else process.env.NEXT_PUBLIC_SERVER_URL = envBefore
  await t?.cleanup()
})

describe('links in stored mail', () => {
  it('are left alone while the site has no address of its own', async () => {
    const before = await stored()
    expect(before.emails).toContain(`${DEFAULT}/account`)
    expect(await pointStoredLinksAtSite(payload)).toBe(0)
    process.env.NEXT_PUBLIC_SERVER_URL = `${DEFAULT}/`
    expect(await pointStoredLinksAtSite(payload)).toBe(0)
    expect(await stored()).toEqual(before)
  })

  it('point at the site once it starts with NEXT_PUBLIC_SERVER_URL', async () => {
    const before = await payload.find({ collection: 'emails', limit: 1000, depth: 0, sort: 'id' })
    process.env.NEXT_PUBLIC_SERVER_URL = `${HOST}/`
    expect(await pointStoredLinksAtSite(payload)).toBeGreaterThan(0)

    const after = await stored()
    for (const collection of MAIL_COLLECTIONS) {
      expect(after[collection], collection).not.toContain(DEFAULT)
      expect(after[collection], collection).toContain(HOST)
    }

    // Only the address changed: the same documents with the same status, dates and demo mark.
    const emails = await payload.find({ collection: 'emails', limit: 1000, depth: 0, sort: 'id' })
    expect(JSON.parse(JSON.stringify(emails.docs).replaceAll(HOST, DEFAULT))).toEqual(before.docs)
    expect(emails.docs.some((email) => email.status === 'pending')).toBe(true)
    for (const email of emails.docs) {
      expect((email.variables as { siteUrl?: string }).siteUrl, email.subject).toBe(HOST)
    }

    const { docs: templates } = await payload.find({ collection: 'email-templates', limit: 100 })
    expect(templates).toHaveLength(Object.keys(TEMPLATES).length)
    for (const template of templates) {
      expect((template.sampleVariables as { siteUrl?: string }).siteUrl, template.slug).toBe(HOST)
    }

    // A second start finds nothing to do.
    expect(await pointStoredLinksAtSite(payload)).toBe(0)
  })

  it('reach the member: the mailbox shows them and a seeded reminder is delivered with them', async () => {
    const { docs: users } = await payload.find({
      collection: 'users',
      where: { email: { equals: 'mara@kiln.test' } },
    })
    const mara = users[0]
    const { docs: captured } = await payload.find({
      collection: MAIL_OUTBOX_SLUG,
      where: { subject: { equals: 'Welcome to Kiln & Co., Mara' } },
    })
    const shown = await getMailboxMessage(payload, captured[0], mara)
    expect(shown.html).toContain(`href="${HOST}/workshops"`)
    expect(shown.text).toContain(`${HOST}/account#settings`)

    // The reminder was rendered by the seed and waits for its send time. Made due, the job
    // queue sends what is stored.
    const { docs: reminders } = await payload.find({
      collection: 'emails',
      where: { templateSlug: { equals: TEMPLATES.classReminder }, status: { equals: 'pending' } },
      sort: 'id',
      limit: 1,
    })
    const reminder = reminders[0]
    expect(reminder.html).toContain(`href="${HOST}/account"`)
    await payload.update({
      collection: 'emails',
      id: reminder.id,
      data: { scheduledAt: new Date(Date.now() - 60_000).toISOString() },
    })
    await payload.update({
      collection: 'payload-jobs',
      where: { taskSlug: { equals: 'process-email' } },
      data: { waitUntil: new Date(Date.now() - 60_000).toISOString() },
    })
    await payload.jobs.run({ queue: MAIL_QUEUES.default, limit: 100 })
    const { docs: delivered } = await payload.find({
      collection: MAIL_OUTBOX_SLUG,
      where: { subject: { equals: reminder.subject } },
      sort: '-id',
      limit: 1,
    })
    expect(delivered).toHaveLength(1)
    expect(delivered[0].html).toContain(`href="${HOST}/account"`)
    expect(delivered[0].html).not.toContain(DEFAULT)
  })
})

describe('the sample variables of a seeded template', () => {
  it('take the site address from the environment the seed runs in', async () => {
    // Still set from the tests above; a reseed writes the templates again.
    await seed(payload)
    const { docs } = await payload.find({ collection: 'email-templates', limit: 100 })
    for (const template of docs) {
      expect((template.sampleVariables as { siteUrl?: string }).siteUrl, template.slug).toBe(HOST)
    }
  })
})
