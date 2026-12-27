import type {
  Access,
  CollectionConfig,
  CollectionSlug,
  Endpoint,
  Field,
  GlobalConfig,
  Payload,
  PayloadRequest,
  Plugin,
  SanitizedConfig,
  Where,
} from 'payload'

import { getUser, isViewerUser, mayOpenAdminPanel } from './index'

/**
 * The read-only demo account.
 *
 * A public demo cannot hand out its admin login: whoever has it reads what other visitors typed
 * in and can change or delete everything. The `viewer` role is what the demo hands out instead.
 * A viewer opens the admin panel and reads, and that is all:
 *
 * - It creates, updates, deletes, unlocks and uploads nothing, in any collection or global.
 * - It reads the demo data only. Collections that hold what visitors enter (accounts, bookings,
 *   orders, payments, sent mail, workflow runs, ...) show it the documents the seed made and
 *   nothing that was created afterwards. See `VIEWER_COLLECTIONS` for the rule per collection.
 * - It calls no endpoint that is not a plain read, and runs no job.
 *
 * All of that is decided here, in one place, by `closeForViewer`. It runs on the finished config
 * (after every plugin, and after Payload has added its own collections and default endpoints),
 * so a collection or endpoint that a plugin adds later is closed without anyone thinking of it.
 * tests/int/viewer.int.spec.ts walks over the config and fails when a collection, global or
 * endpoint is not covered.
 *
 * Code that acts for a visitor with the Local API's full access never asks these functions. The
 * storefront's server actions refuse the viewer themselves (`refuseViewer` in src/lib/auth.ts),
 * and the admin panel's server functions go through src/lib/adminServerFunctions.ts.
 */

/** Name of the checkbox that marks a document as part of the seeded demo data. */
export const DEMO_DATA_FIELD = 'demoData'

/** The body of every refusal, so a client can show one message for all of them. */
export const VIEWER_READ_ONLY_MESSAGE =
  'This demo account is read-only: it can look at the admin panel and change nothing.'

/**
 * What the viewer reads of a collection:
 *
 * - `all`: every document. For collections that hold no visitor's data: what the studio sells
 *   and publishes, and how the plugins are configured.
 * - `demo`: only documents the seed marked as demo data. For every collection a visitor's
 *   actions write to, whether the visitor typed the data in (an order's address) or the site
 *   derived it from them (the email it sent, the run of the workflow their booking started).
 * - `none`: nothing.
 * - `own`: Payload's own rule for the collection is left as it is. Only for
 *   `payload-preferences`, see below.
 */
export type ViewerRule = 'all' | 'demo' | 'none' | 'own'

/**
 * The viewer's rule for each collection in the config. A collection that is missing here is
 * treated as `none`, and tests/int/viewer.int.spec.ts fails until it is listed: whoever adds a
 * collection has to decide whether visitors' data ends up in it.
 */
export const VIEWER_COLLECTIONS: Record<string, ViewerRule> = {
  // Written by admins only, and public on the site anyway.
  media: 'all',
  workshops: 'all',
  sessions: 'all',
  'membership-plans': 'all',
  // The monthly price of each membership plan (payload-subscriptions).
  prices: 'all',
  products: 'all',
  categories: 'all',
  // Public timeline written by the workflows. The booking an entry is about is admin-only.
  'studio-log': 'all',
  // Plugin configuration, written by admins only.
  coupons: 'all',
  'email-templates': 'all',
  'feature-flags': 'all',
  workflows: 'all',
  'automation-triggers': 'all',
  'automation-steps': 'all',
  // The staff roles of the permissions plugin: what each one allows.
  roles: 'all',

  // Names, email addresses, addresses, and everything the site derives from them.
  users: 'demo',
  bookings: 'demo',
  orders: 'demo',
  carts: 'demo',
  payments: 'demo',
  invoices: 'demo',
  refunds: 'demo',
  // A member's studio membership: who, which plan, and how its payments went.
  subscriptions: 'demo',
  // Sent mail: recipients, bodies and order links.
  emails: 'demo',
  'mail-outbox': 'demo',
  notifications: 'demo',
  'notification-reads': 'demo',
  // Who holds a staff role in which workshop: a grant names a user.
  'permission-grants': 'demo',
  'channel-subscriptions': 'demo',
  'push-subscriptions': 'demo',
  // One row per visitor cookie and event.
  'experiment-events': 'demo',
  // A run stores the document that triggered it and what its steps read.
  'workflow-runs': 'demo',

  // Queued jobs hold their input: the email to send, the document a workflow step works on.
  'payload-jobs': 'none',
  // The billing plugin's invoice number counters. Closed to every API caller by the plugin;
  // nothing in the panel shows them.
  'billing-sequences': 'none',
  // The billing plugin's record of its upgrade steps: when each ran, and the lock of a run.
  // Hidden in the panel and closed to every API caller by the plugin. The viewer sees the steps
  // through the plugin's status endpoint and page instead (see VIEWER_ENDPOINTS).
  'billing-upgrade-steps': 'none',
  'payload-kv': 'none',
  'payload-migrations': 'none',
  // Which document is being edited by whom. The panel reads it to show "locked by"; the viewer
  // never holds a lock (src/lib/adminServerFunctions.ts).
  'payload-locked-documents': 'all',
  // The panel stores a user's own list settings here (columns, sort order, page size) while it
  // renders a list, from server code that no access function can refuse, and a list does not
  // render without it. So this is the one thing the viewer writes: its own preferences, under
  // Payload's own rule that a user reaches no one else's.
  'payload-preferences': 'own',
}

/** The viewer's rule for each global. There is no demo marker on a global, so no `demo`. */
export const VIEWER_GLOBALS: Record<string, 'all' | 'none'> = {
  home: 'all',
  'site-settings': 'all',
  'payload-jobs-stats': 'none',
}

/** The collections that carry the demo data marker. */
export const DEMO_DATA_COLLECTIONS = Object.entries(VIEWER_COLLECTIONS)
  .filter(([, rule]) => rule === 'demo')
  .map(([slug]) => slug as CollectionSlug)

const isViewer = (req: PayloadRequest): boolean => isViewerUser(getUser(req))

/**
 * The marker. Nobody can set it through an API: field access refuses it on create and update,
 * and the hook overrules whatever server code passes with full access. A new document is never
 * demo data and an existing one keeps what it has. Only `markDemoData` below sets it, by writing
 * to the database directly.
 */
const demoDataField: Field = {
  name: DEMO_DATA_FIELD,
  type: 'checkbox',
  // No index: these collections are small.
  defaultValue: false,
  label: 'Demo data',
  access: {
    create: () => false,
    update: () => false,
    read: ({ req }) => mayOpenAdminPanel(getUser(req)),
  },
  hooks: {
    beforeChange: [
      ({ operation, originalDoc }) =>
        operation === 'update' ? Boolean(originalDoc?.[DEMO_DATA_FIELD]) : false,
    ],
  },
  admin: {
    position: 'sidebar',
    readOnly: true,
    description:
      'Set by the seed. The read-only demo account sees only documents that have it, so nothing a visitor entered.',
  },
}

/**
 * Adds the demo data marker to every collection the viewer reads by it. Listed last in
 * src/plugins/index.ts, so the collections of all plugins exist when it runs.
 */
export const demoDataMarker: Plugin = (config) => ({
  ...config,
  collections: (config.collections ?? []).map((collection): CollectionConfig =>
    VIEWER_COLLECTIONS[collection.slug] === 'demo'
      ? { ...collection, fields: [...collection.fields, demoDataField] }
      : collection,
  ),
})

/** A document as the database holds it, reduced to what tells it apart from a later one. */
type StoredDocument = { id: number | string; createdAt?: string | Date | null }

/** The id of a document together with the moment it was created. */
const identity = (doc: StoredDocument): string =>
  `${doc.id} ${doc.createdAt ? new Date(doc.createdAt).toISOString() : ''}`

/** Identities per collection, as `documentsWithoutMarker` returns them. */
export type UnmarkedDocuments = Record<string, string[]>

/**
 * Lists the documents in the marked collections that are not demo data. The seed takes this
 * list before it starts, so that what visitors left in a database that is seeded again (a reset
 * does not clear every collection) is not turned into demo data afterwards.
 *
 * A document is listed by its id and creation time, not by its id alone: SQLite gives the ids of
 * deleted rows to new ones, so after a reset a seeded document often has the id that a visitor's
 * document had before.
 */
export const documentsWithoutMarker = async (payload: Payload): Promise<UnmarkedDocuments> => {
  const unmarked: UnmarkedDocuments = {}
  for (const collection of DEMO_DATA_COLLECTIONS) {
    if (!payload.collections[collection]) continue
    const { docs } = await payload.db.find({
      collection,
      where: { [DEMO_DATA_FIELD]: { not_equals: true } },
      select: { createdAt: true },
      pagination: false,
      limit: 0,
    })
    unmarked[collection] = docs.map((doc) => identity(doc as StoredDocument))
  }
  return unmarked
}

/**
 * Marks the documents that exist now in the marked collections as demo data, except the ones
 * listed in `except` that are still the same documents. The seed calls it once, when it is done.
 * It writes through the database adapter, past hooks and field access, which is the only way
 * the marker can be set.
 */
export const markDemoData = async (
  payload: Payload,
  { except = {} }: { except?: UnmarkedDocuments } = {},
): Promise<void> => {
  for (const collection of DEMO_DATA_COLLECTIONS) {
    if (!payload.collections[collection]) continue
    const before = new Set(except[collection] ?? [])
    let skip: Array<number | string> = []
    if (before.size > 0) {
      const { docs } = await payload.db.find({
        collection,
        where: { [DEMO_DATA_FIELD]: { not_equals: true } },
        select: { createdAt: true },
        pagination: false,
        limit: 0,
      })
      skip = (docs as StoredDocument[]).filter((doc) => before.has(identity(doc))).map((d) => d.id)
    }
    // Rows that are marked already are left out: the adapter writes the rows of an update one
    // by one, and the seed inserts its thousands of experiment events marked.
    const unmarked: Where = { [DEMO_DATA_FIELD]: { not_equals: true } }
    await payload.db.updateMany({
      collection,
      data: { [DEMO_DATA_FIELD]: true },
      where: skip.length > 0 ? { and: [unmarked, { id: { not_in: skip } }] } : unmarked,
      returning: false,
    })
  }
}

const onlyDemoData: Where = { [DEMO_DATA_FIELD]: { equals: true } }

/**
 * Limits a collection's read access to the demo data for an account that visitors share: one the
 * seed made, other than the admin (`isSharedDemoAccount` in src/collections/Users.ts says the
 * same). Everybody else gets `true`. Combine it with the rule that lets staff read a collection
 * that holds what visitors enter, so that the shared instructor account does not show one
 * visitor what another one typed in.
 */
export const onlyDemoDataForSharedAccounts: Access = ({ req }) => {
  const user = getUser(req) as ({ [DEMO_DATA_FIELD]?: boolean | null } & { role?: string }) | null
  return user?.[DEMO_DATA_FIELD] === true && user.role !== 'admin' ? onlyDemoData : true
}

const viewerRead = (rule: ViewerRule | undefined): boolean | Where =>
  rule === 'all' ? true : rule === 'demo' ? onlyDemoData : false

/** Payload's default when an operation has no access function: any signed-in user. */
const signedIn: Access = ({ req }) => Boolean(req.user)

/** Gives the viewer `answer` and everyone else what `original` says. */
const forViewer =
  (answer: boolean | Where, original: Access | undefined): Access =>
  (args) =>
    isViewer(args.req) ? answer : (original ?? signedIn)(args)

/**
 * The operations of a collection or global. Listed by name because Payload falls back to "any
 * signed-in user" for one that has no function, which would let the viewer through.
 */
const OPERATIONS = ['create', 'read', 'update', 'delete', 'unlock', 'readVersions'] as const

type AccessMap = Record<string, Access | undefined>

const closeAccess = (access: AccessMap, rule: ViewerRule | undefined): void => {
  for (const operation of new Set([...OPERATIONS, ...Object.keys(access)])) {
    // `admin` says who may open the panel. The users collection lets the viewer in itself.
    if (operation === 'admin') continue
    const answer =
      operation === 'read'
        ? viewerRead(rule)
        : // Versions of a document repeat its fields, and carry no marker of their own.
          operation === 'readVersions' && rule === 'all'
    access[operation] = forViewer(answer, access[operation])
  }
}

/** A method and path as Payload's router sees them, for example `get /:id`. */
const signature = (endpoint: Pick<Endpoint, 'method' | 'path'>): string =>
  `${endpoint.method} ${endpoint.path}`

/**
 * Endpoints of a collection that only read, by method and path. Payload adds them to every
 * collection; each one goes through the collection's `read` access, which is closed above.
 * `post /access/:id?` is the panel asking what the user may do with a document.
 */
const COLLECTION_READS = new Set([
  'get /',
  'get /:id',
  'get /count',
  'get /versions',
  'get /versions/:id',
  'post /access/:id?',
])

/** The same for a global. */
const GLOBAL_READS = new Set(['get /', 'get /versions', 'get /versions/:id', 'post /access'])

/** What a signed-in account needs of its own auth collection: sign in and out, and "who am I". */
const AUTH_ENDPOINTS = new Set([
  'post /login',
  'post /logout',
  'post /refresh-token',
  'get /me',
  'get /init',
])

/**
 * Other endpoints the viewer may call, as `<collection slug, or "root">: <method> <path>`. Each
 * one is here for a reason; an endpoint that is not listed answers 403 for the viewer.
 */
export const VIEWER_ENDPOINTS = new Set([
  // The panel asks what the signed-in user may do. Answers from the access functions.
  'root: get /access',
  // Serves an uploaded image, through the media collection's read access.
  'media: get /file/:filename',
  // The public flag evaluation the site's client hooks use. Reads flags, writes nothing.
  'feature-flags: get /evaluate',
  // The numbers of the experiment results view. Aggregates only, and counted over the events
  // the caller may read: the handler asks this collection's read access, which for the viewer
  // is "seeded events only" (src/analytics/results.ts).
  'experiment-events: get /results',
  // The PDF of an invoice. The billing plugin reads the invoice with the collection's read
  // access, which for the viewer is "seeded invoices only", and stores nothing.
  'invoices: get /:id/pdf',
  // The status of the billing plugin's upgrade steps, which its admin page asks for. It lists
  // the steps and when each last ran, and holds no visitor's data. The plugin asks
  // `upgradeSteps.access` (src/plugins/billing.ts), which lets the viewer read. The run
  // endpoint next to it is not listed, so the viewer runs no step.
  'root: get /payload-billing/upgrade-steps',
  // The viewer's own panel preferences, see VIEWER_COLLECTIONS.
  'payload-preferences: get /:key',
  'payload-preferences: post /:key',
  'payload-preferences: delete /:key',
  // The permissions plugin's answer to "what may I do": the capabilities of the caller.
  'root: get /permissions/me',
  // The mailing plugin's preview on a template's page in the panel. For a user who may read
  // templates and not edit them, which the viewer is, the plugin renders the saved template
  // named by `id`, read with that user's access, with the template's saved sample variables. It
  // ignores the content, subject, layout and variables in the request, so the viewer cannot
  // have the server render a template of its own making. It stores nothing.
  'root: post /mailing/preview-template',
])

const refusal = (): Response =>
  Response.json({ errors: [{ message: VIEWER_READ_ONLY_MESSAGE }] }, { status: 403 })

/**
 * Says whether the viewer may call an endpoint. `owner` is the slug of the collection or global
 * the endpoint belongs to, or `root`.
 */
export const viewerMayCall = (
  owner: string,
  kind: 'collection' | 'global' | 'root',
  endpoint: Pick<Endpoint, 'method' | 'path'>,
  { auth = false }: { auth?: boolean } = {},
): boolean => {
  const call = signature(endpoint)
  if (VIEWER_ENDPOINTS.has(`${owner}: ${call}`)) return true
  if (kind === 'collection') {
    // Preferences are reached through their three endpoints above and through nothing else.
    if (VIEWER_COLLECTIONS[owner] === 'own') return false
    return COLLECTION_READS.has(call) || (auth && AUTH_ENDPOINTS.has(call))
  }
  return kind === 'global' && GLOBAL_READS.has(call)
}

/**
 * Returns the endpoints with a check in front of each handler that the viewer may not call.
 * Access functions do not reach these: a custom endpoint (refund a booking, settle a test
 * payment, mark a notification read, run the job queues) does its work with the Local API's full
 * access. New objects are returned because Payload shares its default endpoints between
 * collections.
 */
const closeEndpoints = (
  endpoints: Endpoint[] | false | undefined,
  owner: string,
  kind: 'collection' | 'global' | 'root',
  options?: { auth?: boolean },
): Endpoint[] | false | undefined => {
  if (!endpoints) return endpoints
  return endpoints.map((endpoint) => {
    if (viewerMayCall(owner, kind, endpoint, options)) return endpoint
    return {
      ...endpoint,
      handler: (req) => (isViewer(req) ? refusal() : endpoint.handler(req)),
    }
  })
}

/**
 * Closes the finished config for the viewer: every operation of every collection and global,
 * every endpoint, and the job queues. Changes the config it is given and returns it. Call it on
 * the result of `buildConfig` (src/payload.config.ts).
 */
export const closeForViewer = (config: SanitizedConfig): SanitizedConfig => {
  for (const collection of config.collections) {
    const rule = VIEWER_COLLECTIONS[collection.slug]
    if (rule !== 'own') closeAccess(collection.access as AccessMap, rule)
    collection.endpoints = closeEndpoints(collection.endpoints, collection.slug, 'collection', {
      auth: Boolean(collection.auth),
    }) as typeof collection.endpoints
  }
  for (const global of config.globals) {
    closeAccess(global.access as AccessMap, VIEWER_GLOBALS[global.slug])
    global.endpoints = closeEndpoints(global.endpoints, global.slug, 'global') as Exclude<
      GlobalConfig['endpoints'],
      undefined
    >
  }
  config.endpoints = closeEndpoints(
    config.endpoints,
    'root',
    'root',
  ) as SanitizedConfig['endpoints']

  // Running, queueing and cancelling jobs: sending the queued mail, firing scheduled workflows.
  const jobs = config.jobs
  if (jobs) {
    type JobAccess = (args: { req: PayloadRequest }) => unknown
    const access = (jobs.access ?? {}) as Record<string, JobAccess | undefined>
    for (const operation of new Set(['run', 'queue', 'cancel', ...Object.keys(access)])) {
      const original = access[operation]
      access[operation] = (args) =>
        isViewer(args.req) ? false : original ? original(args) : Boolean(args.req.user)
    }
    jobs.access = access as typeof jobs.access
  }
  return config
}
