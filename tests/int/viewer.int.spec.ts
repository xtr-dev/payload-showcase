import { GRAPHQL_POST } from '@payloadcms/next/routes'
import fs from 'fs'
import path from 'path'
import {
  handleEndpoints,
  type Access,
  type CollectionSlug,
  type Endpoint,
  type Field,
  type GlobalSlug,
  type Payload,
  type PayloadRequest,
} from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import {
  DEMO_DATA_FIELD,
  VIEWER_COLLECTIONS,
  VIEWER_ENDPOINTS,
  VIEWER_GLOBALS,
  VIEWER_READ_ONLY_MESSAGE,
  viewerMayCall,
} from '@/access/viewer'
import { VIEWER_SERVER_FUNCTIONS, viewerServerFunction } from '@/lib/adminServerFunctions'
import type { User } from '@/payload-types'
import { seed, type SeedContext } from '@/seed'
import { SEED_USERS } from '@/seed/data'

import { getTestPayload, type TestPayload } from '../helpers/payload'

/**
 * The read-only demo account (src/access/viewer.ts) may change nothing. These tests walk over the
 * finished config, so a collection, global or endpoint that is added later is either covered or
 * makes a test fail. What the viewer may read is in viewer-privacy.int.spec.ts.
 */

let t: TestPayload
let payload: Payload
let ctx: SeedContext
let viewer: User
let viewerJwt: string
/** A request as Payload hands it to an access function or endpoint, signed in as the viewer. */
let viewerReq: PayloadRequest

beforeAll(async () => {
  t = await getTestPayload()
  payload = t.payload
  ctx = await seed(payload)
  viewer = ctx.viewer
  const login = await payload.login({
    collection: 'users',
    data: { email: SEED_USERS.viewer.email, password: SEED_USERS.viewer.password },
  })
  viewerJwt = login.token!
  viewerReq = { user: { ...viewer, collection: 'users' }, payload } as unknown as PayloadRequest
})

afterAll(async () => {
  await t?.cleanup()
})

type Write = { method: 'POST' | 'PATCH' | 'DELETE' | 'PUT'; body?: unknown }

/** Calls the REST API with the viewer's session, the way its browser or a script would. */
const rest = async (
  requestPath: string,
  write?: Write,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: string }> => {
  const res = await handleEndpoints({
    config: payload.config,
    request: new Request(`http://localhost/api${requestPath}`, {
      method: write?.method ?? 'GET',
      headers: {
        Authorization: `JWT ${viewerJwt}`,
        ...(write?.body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...headers,
      },
      body: write?.body === undefined ? undefined : JSON.stringify(write.body),
    }),
  })
  return { status: res.status, body: await res.text() }
}

const graphql = async (query: string): Promise<{ status: number; body: string }> => {
  const res = await GRAPHQL_POST(payload.config)(
    new Request('http://localhost/api/graphql', {
      method: 'POST',
      headers: { Authorization: `JWT ${viewerJwt}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query }),
    }),
  )
  return { status: res.status, body: await res.text() }
}

const collections = () => payload.config.collections
const globals = () => payload.config.globals

describe('the viewer account', () => {
  it('is seeded, signs in and may open the admin panel', async () => {
    expect(viewer.role).toBe('viewer')
    const access = payload.collections.users.config.access
    expect(await access.admin!({ req: viewerReq })).toBe(true)
    const member = { user: { ...ctx.members[0], collection: 'users' } } as unknown as PayloadRequest
    expect(await access.admin!({ req: member })).toBe(false)
    expect((await rest('/users/me')).body).toContain(SEED_USERS.viewer.email)
  })
})

describe('every collection and global is decided for the viewer', () => {
  it('has a rule for each collection in the config, and no rule for one that is gone', () => {
    const slugs: string[] = collections().map((collection) => collection.slug)
    expect(slugs.filter((slug) => !(slug in VIEWER_COLLECTIONS))).toEqual([])
    expect(Object.keys(VIEWER_COLLECTIONS).filter((slug) => !slugs.includes(slug))).toEqual([])
  })

  it('has a rule for each global in the config, and no rule for one that is gone', () => {
    const slugs: string[] = globals().map((global) => global.slug)
    expect(slugs.filter((slug) => !(slug in VIEWER_GLOBALS))).toEqual([])
    expect(Object.keys(VIEWER_GLOBALS).filter((slug) => !slugs.includes(slug))).toEqual([])
  })

  it('has the demo data marker on exactly the collections that are read by it', () => {
    const marked = collections()
      .filter((collection) =>
        collection.fields.some((field) => 'name' in field && field.name === DEMO_DATA_FIELD),
      )
      .map((collection) => collection.slug)
      .sort()
    const expected = Object.entries(VIEWER_COLLECTIONS)
      .filter(([, rule]) => rule === 'demo')
      .map(([slug]) => slug)
      .sort()
    expect(marked).toEqual(expected)
  })

  // A document of a collection the viewer reads in full must not lead to visitors' data: a
  // relationship can be queried through (`where[booking.member.email]`) even when the related
  // document itself is not returned. Each exception here was looked at.
  it('lets no fully readable collection point at a collection with visitors’ data', () => {
    const REVIEWED = new Set([
      // Field-level read access: admins only, so the viewer can neither read nor query it.
      'studio-log.booking',
      // The admin who last saved a workflow. Only admins write workflows.
      'workflows.runAsAuthor',
      // Who is editing which document. The panel reads it; the document is never populated
      // (maxDepth 0) and the user only when the viewer may read that user.
      'payload-locked-documents.document',
      'payload-locked-documents.user',
    ])
    const relations = (fields: Field[], prefix: string): Array<{ at: string; to: string[] }> =>
      fields.flatMap((field) => {
        const here = 'name' in field && field.name ? `${prefix}${field.name}` : prefix.slice(0, -1)
        const found: Array<{ at: string; to: string[] }> = []
        if (field.type === 'relationship' || field.type === 'upload') {
          found.push({ at: here, to: [field.relationTo].flat() })
        }
        if (field.type === 'join') found.push({ at: here, to: [field.collection].flat() })
        const nested = 'name' in field && field.name ? `${here}.` : prefix
        if ('fields' in field && field.fields) found.push(...relations(field.fields, nested))
        if (field.type === 'tabs') {
          for (const tab of field.tabs) found.push(...relations(tab.fields, nested))
        }
        if (field.type === 'blocks') {
          for (const block of field.blocks) found.push(...relations(block.fields, `${here}.`))
        }
        return found
      })
    const leaks = collections()
      .filter((collection) => VIEWER_COLLECTIONS[collection.slug] === 'all')
      .flatMap((collection) =>
        relations(collection.fields, `${collection.slug}.`)
          .filter(({ to }) => to.some((slug) => VIEWER_COLLECTIONS[slug] !== 'all'))
          .map(({ at }) => at),
      )
    expect(leaks.filter((at) => !REVIEWED.has(at))).toEqual([])
  })
})

describe('the viewer changes nothing', () => {
  const WRITES = ['create', 'update', 'delete', 'unlock'] as const

  it('is refused every write by the access functions of every collection', async () => {
    for (const collection of collections()) {
      // Its own panel preferences are the one thing the viewer writes (src/access/viewer.ts).
      if (VIEWER_COLLECTIONS[collection.slug] === 'own') continue
      const access = collection.access as Record<string, Access>
      for (const operation of WRITES) {
        expect(typeof access[operation], `${collection.slug}.${operation}`).toBe('function')
        expect(await access[operation]({ req: viewerReq }), `${collection.slug}.${operation}`).toBe(
          false,
        )
      }
      // Any other operation a collection defines is closed too, apart from reading.
      for (const operation of Object.keys(access)) {
        if (['read', 'readVersions', 'admin', ...WRITES].includes(operation)) continue
        expect(await access[operation]({ req: viewerReq }), `${collection.slug}.${operation}`).toBe(
          false,
        )
      }
      const rule = VIEWER_COLLECTIONS[collection.slug]
      expect(await access.readVersions({ req: viewerReq }), `${collection.slug} versions`).toBe(
        rule === 'all',
      )
    }
  })

  it('is refused create, update and delete on every collection through the Local API', async () => {
    for (const collection of collections()) {
      if (VIEWER_COLLECTIONS[collection.slug] === 'own') continue
      const slug = collection.slug as CollectionSlug
      const as = { user: viewer, overrideAccess: false } as const
      await expect(
        payload.create({ collection: slug, data: {} as never, ...as }),
        `create ${slug}`,
      ).rejects.toThrow(/not allowed/i)
      await expect(
        payload.update({
          collection: slug,
          where: { id: { exists: true } },
          data: {} as never,
          ...as,
        }),
        `update ${slug}`,
      ).rejects.toThrow(/not allowed/i)
      await expect(
        payload.delete({ collection: slug, where: { id: { exists: true } }, ...as }),
        `delete ${slug}`,
      ).rejects.toThrow(/not allowed/i)
    }
  })

  it('is refused every write to every global', async () => {
    for (const global of globals()) {
      const access = global.access as Record<string, Access>
      expect(await access.update({ req: viewerReq }), `${global.slug}.update`).toBe(false)
      expect(await access.readVersions({ req: viewerReq }), `${global.slug} versions`).toBe(
        VIEWER_GLOBALS[global.slug] === 'all',
      )
      await expect(
        payload.updateGlobal({
          slug: global.slug as GlobalSlug,
          data: {} as never,
          user: viewer,
          overrideAccess: false,
        }),
        `update ${global.slug}`,
      ).rejects.toThrow(/not allowed/i)
    }
  })

  it('keeps the same rules for a member and an admin as before', async () => {
    const admin = { user: { ...ctx.admin, collection: 'users' } } as unknown as PayloadRequest
    const anonymous = { user: null } as unknown as PayloadRequest
    const workshops = payload.collections.workshops.config.access
    expect(await workshops.create({ req: admin })).toBe(true)
    expect(await workshops.create({ req: anonymous })).toBe(false)
    expect(await payload.collections.users.config.access.create({ req: anonymous })).toBe(true)
  })

  it('may not run, queue or cancel jobs', async () => {
    const access = payload.config.jobs.access as Record<
      string,
      (args: { req: PayloadRequest }) => unknown
    >
    for (const operation of ['run', 'queue', 'cancel']) {
      expect(await access[operation]({ req: viewerReq }), operation).toBe(false)
    }
    expect((await rest('/payload-jobs/run?allQueues=true')).status).toBe(403)
    expect((await rest('/payload-jobs/handle-schedules')).status).toBe(403)
  })
})

describe('endpoints', () => {
  type Owned = { owner: string; kind: 'collection' | 'global' | 'root'; endpoint: Endpoint }

  const allEndpoints = (): Owned[] => [
    ...collections().flatMap((collection) =>
      (collection.endpoints || []).map((endpoint): Owned => ({
        owner: collection.slug,
        kind: 'collection',
        endpoint,
      })),
    ),
    ...globals().flatMap((global) =>
      (global.endpoints || []).map((endpoint): Owned => ({
        owner: global.slug,
        kind: 'global',
        endpoint,
      })),
    ),
    ...(payload.config.endpoints || []).map((endpoint): Owned => ({
      owner: 'root',
      kind: 'root',
      endpoint,
    })),
  ]

  const mayCall = ({ owner, kind, endpoint }: Owned): boolean =>
    viewerMayCall(owner, kind, endpoint, {
      auth: Boolean(payload.collections[owner as CollectionSlug]?.config.auth),
    })

  it('answers 403 for the viewer on every endpoint that is not a plain read', async () => {
    const closed = allEndpoints().filter((owned) => !mayCall(owned))
    // The custom endpoints of the site and the plugins, and Payload's own writes.
    expect(closed.length).toBeGreaterThan(200)
    for (const { owner, endpoint } of closed) {
      const res = await endpoint.handler(viewerReq)
      const where = `${owner}: ${endpoint.method} ${endpoint.path}`
      expect(res.status, where).toBe(403)
      expect(await res.text(), where).toContain(VIEWER_READ_ONLY_MESSAGE)
    }
  })

  it('leaves the viewer only reads, its own session and the endpoints that are listed', () => {
    const open = allEndpoints()
      .filter(mayCall)
      .map(({ owner, endpoint }) => `${owner}: ${endpoint.method} ${endpoint.path}`)
    // Nothing that writes is among them: no POST, PATCH, PUT or DELETE except signing in and
    // out, the "what may I do" queries, the viewer's own preferences and one preview.
    const writes = open.filter((call) => !/: get /.test(call))
    const allowedWrites = [
      /^users: post \/(login|logout|refresh-token)$/,
      /^[a-z-]+: post \/access(\/:id\?)?$/,
      /^payload-preferences: (post|delete) \/:key$/,
      // The mailing plugin's template preview is a POST that writes nothing. For a user who
      // reads templates and cannot edit them it renders the saved template named by `id`, read
      // with that user's access, with the template's saved sample variables, and ignores the
      // content, subject, layout and variables in the request. "previews the saved email
      // template" below holds the plugin to that.
      /^root: post \/mailing\/preview-template$/,
    ]
    expect(writes.filter((call) => !allowedWrites.some((allowed) => allowed.test(call)))).toEqual(
      [],
    )
    // Every endpoint that was allowed by name still exists.
    for (const listed of VIEWER_ENDPOINTS) expect(open, listed).toContain(listed)
  })

  // The list of exceptions itself. An endpoint is added to VIEWER_ENDPOINTS on purpose, with a
  // test of what it gives the viewer; this fails when the list changes without this line.
  it('allows by name exactly the endpoints that were reviewed', () => {
    expect([...VIEWER_ENDPOINTS].sort()).toEqual([
      // Aggregates over the events the viewer may read; "the experiment results" below and
      // experiment-results.int.spec.ts hold it to the seeded events.
      'experiment-events: get /results',
      'feature-flags: get /evaluate',
      // An invoice's PDF, read with the invoices' read access: "the invoice PDF" below.
      'invoices: get /:id/pdf',
      'media: get /file/:filename',
      'payload-preferences: delete /:key',
      'payload-preferences: get /:key',
      'payload-preferences: post /:key',
      'root: get /access',
      // The status of billing's upgrade steps: "the upgrade steps" below.
      'root: get /payload-billing/upgrade-steps',
      // The caller's own capabilities, from the permissions plugin. The viewer holds none.
      'root: get /permissions/me',
      'root: post /mailing/preview-template',
    ])
  })

  it('gives the viewer the PDF of a seeded invoice and not of one made afterwards', async () => {
    const { docs } = await payload.find({ collection: 'invoices', limit: 1, sort: 'id' })
    const seeded = await rest(`/invoices/${docs[0].id}/pdf`)
    expect(seeded.status).toBe(200)
    expect(seeded.body.startsWith('%PDF')).toBe(true)
    const later = await payload.create({
      collection: 'invoices',
      data: {
        customerInfo: { name: 'A visitor', email: 'visitor@kiln.test' },
        currency: 'EUR',
        status: 'open',
        items: [{ description: 'Glaze class', quantity: 1, unitAmount: 4500 }],
      },
    })
    expect((await rest(`/invoices/${later.id}/pdf`)).status).toBe(404)
  })

  it('shows the viewer the upgrade steps and runs none of them', async () => {
    const status = await rest('/payload-billing/upgrade-steps')
    expect(status.status).toBe(200)
    const body = JSON.parse(status.body) as { pendingSteps: string[]; steps: { id: string }[] }
    expect(body.steps.map((step) => step.id)).toContain('trim-invoice-numbers')
    expect(body.pendingSteps).toEqual([])
    for (const body of [{}, { ids: ['trim-invoice-numbers'] }]) {
      const run = await rest('/payload-billing/upgrade-steps/run', { method: 'POST', body })
      expect(run.status).toBe(403)
      expect(run.body).toContain(VIEWER_READ_ONLY_MESSAGE)
    }
    // A run from the admin panel or its endpoint is recorded with `admin` as what started it.
    const byAdmin = await payload.count({
      collection: 'billing-upgrade-steps',
      where: { lastRunBy: { equals: 'admin' } },
    })
    expect(byAdmin.totalDocs).toBe(0)
  })

  describe('the experiment results', () => {
    it('gives the viewer totals of the seeded events and no event or visitor id', async () => {
      // A visit after the seed, which the viewer must not be able to count.
      await payload.create({
        collection: 'experiment-events',
        data: {
          experiment: 'home-hero',
          variant: 'a',
          type: 'exposure',
          visitorId: 'a-visitor-after-the-seed',
        },
      })
      const res = await rest('/experiment-events/results?experiment=home-hero&range=all')
      expect(res.status).toBe(200)
      const report = JSON.parse(res.body) as {
        totals: { exposures: number; visitors: number; conversions: number }
      }
      const seeded = await payload.count({
        collection: 'experiment-events',
        where: {
          demoData: { equals: true },
          type: { equals: 'exposure' },
          experiment: { equals: 'home-hero' },
        },
      })
      expect(seeded.totalDocs).toBeGreaterThan(1000)
      expect(report.totals.exposures).toBe(seeded.totalDocs)
      expect(report.totals.visitors).toBe(seeded.totalDocs)
      expect(res.body).not.toContain('a-visitor-after-the-seed')
      expect(res.body).not.toContain('visitorId')
      // The collection's own list gives the viewer the same count: one rule for both.
      const list = await rest(
        '/experiment-events/count?where[type][equals]=exposure&where[experiment][equals]=home-hero',
      )
      expect(JSON.parse(list.body).totalDocs).toBe(seeded.totalDocs)
    })

    it('is a read: it accepts no other method', async () => {
      for (const method of ['POST', 'PATCH', 'DELETE'] as const) {
        const res = await rest('/experiment-events/results', { method, body: {} })
        expect(res.status, method).not.toBe(200)
      }
    })
  })

  // The same through the router, for the endpoints the site and the plugins add and a sample of
  // Payload's own. A body is sent where the real handler would need one, to show that the
  // refusal does not depend on it.
  it('refuses the custom endpoints of the site and the plugins over REST', async () => {
    const booking = ctx.bookings[0].id
    const { docs: notifications } = await payload.find({ collection: 'notifications', limit: 1 })
    const { docs: payments } = await payload.find({ collection: 'payments', limit: 1 })
    const calls: Array<[string, Write | undefined]> = [
      // billing: refunds, and the test provider's payment page and callbacks
      [`/bookings/${booking}/refund`, { method: 'POST' }],
      ['/orders/1/refund', { method: 'POST' }],
      [`/payload-billing/test/payment/${payments[0].providerId}`, undefined],
      ['/payload-billing/test/config', undefined],
      [`/payload-billing/test/status/${payments[0].providerId}`, undefined],
      [
        '/payload-billing/test/process',
        {
          method: 'POST',
          body: { providerId: payments[0].providerId, scenarioId: 'instant-success' },
        },
      ],
      ['/payload-billing/test/refund', { method: 'POST', body: {} }],
      ['/payload-billing/upgrade-steps/run', { method: 'POST', body: {} }],
      // notifications
      [`/notifications/${notifications[0].id}/read`, { method: 'POST' }],
      [`/notifications/${notifications[0].id}/read`, { method: 'DELETE' }],
      ['/channel-subscriptions/me', undefined],
      ['/channel-subscriptions/me/studio-news', { method: 'POST', body: { subscribed: false } }],
      ['/channel-subscriptions/me/studio-news', { method: 'DELETE' }],
      // feature flags: the experiment tracker
      [
        '/experiment-events/track',
        { method: 'POST', body: { experiment: 'home-hero', type: 'exposure' } },
      ],
      // automation: the kiln alert webhook (which has a secret of its own) and the mock pager
      ['/automation/webhooks/kiln-alert', { method: 'POST', body: { kiln: 'A' } }],
      ['/studio/kiln-pager', { method: 'POST', body: { kiln: 'A' } }],
      // jobs
      ['/payload-jobs/run', undefined],
      // Payload's own
      ['/users/forgot-password', { method: 'POST', body: { email: SEED_USERS.viewer.email } }],
      ['/users/reset-password', { method: 'POST', body: { token: 'x', password: 'y' } }],
      ['/users/unlock', { method: 'POST', body: { email: SEED_USERS.members[0].email } }],
      [
        '/users',
        { method: 'POST', body: { name: 'New', email: 'new@kiln.test', password: 'password123' } },
      ],
      [`/users/${viewer.id}`, { method: 'PATCH', body: { password: 'changed-by-viewer' } }],
      [`/users/${viewer.id}`, { method: 'DELETE' }],
      ['/workshops', { method: 'POST', body: { title: 'Sneaky' } }],
      [`/workshops/${ctx.workshops[0].id}`, { method: 'PATCH', body: { _status: 'draft' } }],
      [`/workshops/${ctx.workshops[0].id}`, { method: 'DELETE' }],
      [`/workshops/${ctx.workshops[0].id}/duplicate`, { method: 'POST' }],
      ['/workshops/versions/1', { method: 'POST' }],
      ['/media', { method: 'POST', body: { alt: 'x' } }],
      ['/media/paste-url?src=https%3A%2F%2Fexample.com%2Fa.png', undefined],
      ['/globals/site-settings', { method: 'POST', body: { siteName: 'Hacked' } }],
      ['/globals/home', { method: 'POST', body: {} }],
    ]
    for (const [requestPath, write] of calls) {
      const res = await rest(requestPath, write)
      const where = `${write?.method ?? 'GET'} ${requestPath}`
      expect(res.status, where).toBe(403)
      expect(res.body, where).toContain(VIEWER_READ_ONLY_MESSAGE)
    }
    // Nothing happened.
    expect((await payload.findByID({ collection: 'bookings', id: booking })).status).toBe('paid')
    expect((await payload.findGlobal({ slug: 'site-settings' })).siteName).toBe('Kiln & Co.')
    const stillViewer = await payload.login({
      collection: 'users',
      data: { email: SEED_USERS.viewer.email, password: SEED_USERS.viewer.password },
    })
    expect(stillViewer.user?.id).toBe(viewer.id)
  })

  describe('the email template preview', () => {
    type Preview = { html: string; subject: string; text: string; saved?: boolean }
    const MARK = 'MADE-BY-THE-VIEWER'
    /** A template of the caller's own: every part of it prints MARK. */
    const ownSource = {
      subject: `${MARK} subject for {{ firstName }}`,
      content: {
        root: {
          type: 'root',
          version: 1,
          direction: 'ltr',
          format: '',
          indent: 0,
          children: [
            {
              type: 'paragraph',
              version: 1,
              direction: 'ltr',
              format: '',
              indent: 0,
              children: [
                {
                  type: 'text',
                  version: 1,
                  text: `${MARK} body for {{ firstName }}`,
                  detail: 0,
                  format: 0,
                  mode: 'normal',
                  style: '',
                },
              ],
            },
          ],
        },
      },
      layout: 'none',
      variables: { firstName: `${MARK}-variable`, workshopTitle: `${MARK}-workshop` },
    }
    const preview = (body: unknown, headers?: Record<string, string>) =>
      rest('/mailing/preview-template', { method: 'POST', body }, headers)
    const bookingConfirmation = async () => {
      const { docs } = await payload.find({
        collection: 'email-templates',
        where: { slug: { equals: 'booking-confirmation' } },
        depth: 0,
        limit: 1,
      })
      return docs[0]
    }

    it('previews the saved email template, whatever else the request carries', async () => {
      const template = await bookingConfirmation()
      const fromId = await preview({ id: template.id })
      expect(fromId.status).toBe(200)
      const saved = JSON.parse(fromId.body) as Preview
      expect(saved.saved).toBe(true)
      // The saved template with its saved sample variables.
      expect(saved.subject).toBe(
        'Booked: Wheel Throwing for Beginners on Friday 4 December (KC-DEMO42)',
      )
      expect(saved.html).toContain('See you at the wheel, Mara')

      // The same request with a template of the viewer's own next to the id.
      const withOwn = await preview({ id: template.id, ...ownSource })
      expect(withOwn.status).toBe(200)
      expect(withOwn.body).not.toContain(MARK)
      expect(JSON.parse(withOwn.body)).toEqual(saved)

      // An admin, who may edit templates, does get that source rendered from the same request.
      // So the viewer's answer above is the plugin's rule and not a source that renders to nothing.
      const admin = await payload.login({
        collection: 'users',
        data: { email: SEED_USERS.admin.email, password: SEED_USERS.admin.password },
      })
      const asAdmin = await preview(
        { id: template.id, ...ownSource },
        { Authorization: `JWT ${admin.token}` },
      )
      expect(asAdmin.status).toBe(200)
      const drafted = JSON.parse(asAdmin.body) as Preview
      expect(drafted.saved).toBeUndefined()
      expect(drafted.subject).toBe(`${MARK} subject for ${MARK}-variable`)
      expect(drafted.html).toContain(`${MARK} body for ${MARK}-variable`)
    })

    it('answers 403 without the id of a template the viewer can read', async () => {
      const template = await bookingConfirmation()
      for (const body of [
        // What the site's own handler used to accept: the saved subject and content, no id.
        { subject: template.subject, content: template.content },
        ownSource,
        {},
        { id: '', ...ownSource },
        { id: null, ...ownSource },
        { id: 999_999, ...ownSource },
        { id: { not_equals: 0 }, ...ownSource },
        { id: [template.id], ...ownSource },
      ]) {
        const res = await preview(body)
        expect(res.status, JSON.stringify(body).slice(0, 80)).toBe(403)
        expect(res.body).not.toContain(MARK)
      }
    })

    it('answers 403 for a template that exists and the viewer may not read', async () => {
      const template = await bookingConfirmation()
      const access = payload.collections['email-templates'].config.access
      const read = access.read
      // The viewer reads every template on this site, so for this test one is taken away.
      access.read = (args) =>
        (args.req.user as User | null)?.role === 'viewer'
          ? { id: { not_equals: template.id } }
          : read(args)
      try {
        const hidden = await preview({ id: template.id, ...ownSource })
        expect(hidden.status).toBe(403)
        expect(hidden.body).not.toContain('See you at the wheel')
        const { docs } = await payload.find({
          collection: 'email-templates',
          where: { slug: { equals: 'welcome' } },
          depth: 0,
          limit: 1,
        })
        expect((await preview({ id: docs[0].id })).status).toBe(200)
      } finally {
        access.read = read
      }
      expect((await preview({ id: template.id })).status).toBe(200)
    })
  })

  it('reads over REST, also with a POST that is sent as a GET', async () => {
    const list = await rest('/workshops?depth=0&limit=100')
    expect(list.status).toBe(200)
    // Drafts included, as an admin sees them.
    expect(JSON.parse(list.body).totalDocs).toBe(ctx.workshops.length + 1)

    const overridden = await handleEndpoints({
      config: payload.config,
      request: new Request('http://localhost/api/workshops', {
        method: 'POST',
        headers: {
          Authorization: `JWT ${viewerJwt}`,
          'Content-Type': 'application/x-www-form-urlencoded',
          'X-Payload-HTTP-Method-Override': 'GET',
        },
        body: 'depth=0&limit=1',
      }),
    })
    expect(overridden.status).toBe(200)
    expect(((await overridden.json()) as { docs: unknown[] }).docs).toHaveLength(1)
    // The POST created nothing.
    expect((await payload.count({ collection: 'workshops' })).totalDocs).toBe(
      ctx.workshops.length + 1,
    )

    expect((await rest('/globals/site-settings')).status).toBe(200)
    expect((await rest('/access')).status).toBe(200)
    expect(
      (await rest(`/workshops/access/${ctx.workshops[0].id}`, { method: 'POST' })).status,
    ).toBe(200)
  })

  it('tells the panel that the viewer may read and not write', async () => {
    const access = JSON.parse((await rest('/access')).body) as {
      canAccessAdmin: boolean
      collections: Record<string, Record<string, { permission?: boolean } | boolean>>
      globals: Record<string, Record<string, { permission?: boolean } | boolean>>
    }
    expect(access.canAccessAdmin).toBe(true)
    const granted = (value: { permission?: boolean } | boolean | undefined): boolean =>
      typeof value === 'object' ? value.permission === true : value === true
    for (const collection of collections()) {
      const rule = VIEWER_COLLECTIONS[collection.slug]
      if (rule === 'own') continue
      const permissions = access.collections[collection.slug] ?? {}
      for (const operation of ['create', 'update', 'delete']) {
        expect(granted(permissions[operation]), `${collection.slug}.${operation}`).toBe(false)
      }
      expect(granted(permissions.read), `${collection.slug}.read`).toBe(rule !== 'none')
    }
    for (const global of globals()) {
      expect(granted(access.globals[global.slug]?.update), `${global.slug}.update`).toBe(false)
    }
  })

  it('stores its own panel preferences, and reaches nobody else’s', async () => {
    const saved = await rest('/payload-preferences/collection-workshops', {
      method: 'POST',
      body: { value: { limit: 25 } },
    })
    expect(saved.status).toBe(200)
    expect((await rest('/payload-preferences/collection-workshops')).body).toContain('25')

    await payload.create({
      collection: 'payload-preferences',
      data: {
        key: 'collection-orders',
        user: { relationTo: 'users', value: ctx.admin.id },
        value: { sort: 'admins-own-choice' },
      },
      user: ctx.admin,
    })
    const all = await payload.find({
      collection: 'payload-preferences',
      user: viewer,
      overrideAccess: false,
      limit: 100,
    })
    expect(JSON.stringify(all.docs)).not.toContain('admins-own-choice')
    expect(
      all.docs.every((doc) => doc.user.value === viewer.id || typeof doc.user.value === 'object'),
    ).toBe(true)
    // The collection's generic REST routes are closed for the viewer; only the three by key work.
    expect((await rest('/payload-preferences')).status).toBe(403)
    expect(
      (await rest('/payload-preferences', { method: 'POST', body: { key: 'x', value: 1 } })).status,
    ).toBe(403)
  })
})

describe('GraphQL', () => {
  it('refuses the viewer’s mutations', async () => {
    const mutations = [
      `mutation { createWorkshop(data: { title: "Sneaky", slug: "sneaky", summary: "x", price: 1, capacity: 1, format: one_off, level: beginner, duration: 60 }) { id } }`,
      `mutation { updateWorkshop(id: ${ctx.workshops[0].id}, data: { price: 1 }) { id } }`,
      `mutation { deleteWorkshop(id: ${ctx.workshops[0].id}) { id } }`,
      `mutation { deleteBooking(id: ${ctx.bookings[0].id}) { id } }`,
      `mutation { updateSiteSetting(data: { siteName: "Hacked" }) { siteName } }`,
      `mutation { updateUser(id: ${viewer.id}, data: { name: "Changed" }) { id } }`,
      `mutation { unlockUser(email: "${SEED_USERS.members[0].email}") }`,
    ]
    for (const mutation of mutations) {
      const res = JSON.parse((await graphql(mutation)).body) as {
        data?: Record<string, unknown> | null
        errors?: Array<{ message: string }>
      }
      expect(res.errors?.[0]?.message, mutation).toMatch(/not allowed/i)
      expect(
        Object.values(res.data ?? {}).every((value) => value === null),
        mutation,
      ).toBe(true)
    }
    expect(
      (await payload.findByID({ collection: 'workshops', id: ctx.workshops[0].id })).price,
    ).toBe(ctx.workshops[0].price)
    expect((await payload.findGlobal({ slug: 'site-settings' })).siteName).toBe('Kiln & Co.')
  })

  it('answers the viewer’s queries', async () => {
    const res = JSON.parse(
      (
        await graphql(`
          query {
            Workshops(limit: 100) {
              totalDocs
            }
          }
        `)
      ).body,
    )
    expect(res.data.Workshops.totalDocs).toBe(ctx.workshops.length + 1)
  })
})

describe('the admin panel’s server functions', () => {
  it('lets the viewer render and nothing else', () => {
    for (const name of VIEWER_SERVER_FUNCTIONS) {
      expect(viewerServerFunction({ name, args: {} }).name).toBe(name)
    }
    // Payload's functions that write, and one that does not exist yet.
    for (const name of ['schedule-publish', 'copy-data-from-locale', 'added-in-a-later-version']) {
      expect(() => viewerServerFunction({ name, args: {} })).toThrow(VIEWER_READ_ONLY_MESSAGE)
    }
  })

  it('takes the document lock out of the viewer’s form state', () => {
    const call = viewerServerFunction({
      name: 'form-state',
      args: { id: 1, collectionSlug: 'workshops', returnLockStatus: true, updateLastEdited: true },
    })
    expect(call.args).toEqual({
      id: 1,
      collectionSlug: 'workshops',
      returnLockStatus: false,
      updateLastEdited: false,
    })
  })
})

describe('the storefront’s server actions', () => {
  // Server actions write with the Local API's full access, so each one has to refuse the viewer
  // itself. They need a Next.js request to run, so this reads their source: every exported
  // action of a `'use server'` file calls `refuseViewer` before anything else.
  const SRC = path.resolve(__dirname, '../../src')
  // Sets cookies in the visitor's own browser and stores nothing.
  const NO_SERVER_STATE = new Set(['components/flags/actions.ts'])

  const actionFiles = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) return entry.name === '(payload)' ? [] : actionFiles(full)
      if (!/\.tsx?$/.test(entry.name)) return []
      return /^\s*['"]use server['"]/m.test(fs.readFileSync(full, 'utf8')) ? [full] : []
    })

  it('refuse the viewer first, each of them', () => {
    const files = actionFiles(SRC)
    expect(files.length).toBeGreaterThanOrEqual(8)
    let checked = 0
    for (const file of files) {
      const relative = path.relative(SRC, file)
      if (NO_SERVER_STATE.has(relative)) continue
      const source = fs.readFileSync(file, 'utf8')
      const actions = source.split(/^export (?:async function|const) /m).slice(1)
      expect(actions.length, relative).toBeGreaterThan(0)
      for (const action of actions) {
        const name = action.match(/^\w+/)?.[0]
        const body = action.slice(action.indexOf('{', action.indexOf(')')))
        const firstStatement = body.replace(/^\{\s*(?:\/\/[^\n]*\n\s*)*/, '')
        expect(firstStatement.startsWith('if (await refuseViewer())'), `${relative}: ${name}`).toBe(
          true,
        )
        checked += 1
      }
    }
    expect(checked).toBeGreaterThanOrEqual(11)
  })
})
