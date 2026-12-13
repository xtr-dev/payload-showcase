import { payloadFeatureFlags } from '@xtr-dev/payload-feature-flags'
import type { CollectionConfig, Endpoint, Plugin } from 'payload'

import { isAdmin } from '@/access'
import { resultsEndpoint } from '@/analytics/endpoint'
import {
  assignVariant,
  EVENTS_SLUG,
  isEventType,
  isExperiment,
  isVariant,
  previewCookie,
  recordExperimentEvent,
  RESULTS_VIEW_PATH,
  VISITOR_COOKIE,
} from '@/lib/experiments'

/**
 * @xtr-dev/payload-feature-flags
 *
 * Homepage hero A/B test, the gated gift-cards feature and the new-booking-flow rollout. Pages
 * read the flags through src/lib/flags.ts.
 */

/** Reads one cookie from a request's Cookie header. */
const readCookie = (header: string | null, name: string): string | undefined => {
  for (const part of (header ?? '').split(';')) {
    const [key, ...value] = part.trim().split('=')
    if (key === name) return decodeURIComponent(value.join('='))
  }
  return undefined
}

/**
 * `POST /api/experiment-events/track` with `{ experiment, type }`, sent by HeroExperimentTracker
 * with `navigator.sendBeacon`. The variant is worked out again on the server from the visitor
 * cookie, so a client cannot credit a conversion to a variant it was not shown. Previews (a
 * preview cookie is set) and visitors without a cookie are ignored.
 */
const trackEndpoint: Endpoint = {
  path: '/track',
  method: 'post',
  handler: async (req) => {
    const body = (await req.json?.().catch(() => null)) as { experiment?: unknown; type?: unknown }
    if (!body || !isExperiment(body.experiment) || !isEventType(body.type)) {
      return Response.json({ error: 'Send { experiment, type }.' }, { status: 400 })
    }
    const cookieHeader = req.headers.get('cookie')
    const visitorId = readCookie(cookieHeader, VISITOR_COOKIE)
    if (!visitorId || isVariant(readCookie(cookieHeader, previewCookie(body.experiment)))) {
      return Response.json({ recorded: false })
    }
    const variant = await assignVariant(req.payload, body.experiment, visitorId)
    const recorded = await recordExperimentEvent(req.payload, {
      experiment: body.experiment,
      variant,
      type: body.type,
      visitorId,
    })
    return Response.json({ recorded, variant })
  },
}

/**
 * Exposures and conversions of the homepage hero A/B test. Written only by the tracking endpoint
 * (Local API) and by the seed; admins can read and clear them. The admin panel sums them up
 * under Experiments → Experiment results (src/components/admin/experiments).
 */
const ExperimentEvents: CollectionConfig = {
  slug: EVENTS_SLUG,
  labels: { singular: 'Experiment event', plural: 'Experiment events' },
  admin: {
    group: 'Experiments',
    description:
      'One row per visitor and event: an exposure when they see a homepage hero variant, a conversion when they click its call to action.',
    defaultColumns: ['experiment', 'variant', 'type', 'visitorId', 'createdAt'],
    // Without this the search field of the list looks at the row's id only, and finds nothing
    // for the visitor id an admin copies from a row.
    listSearchableFields: ['visitorId', 'experiment', 'variant'],
  },
  access: { read: isAdmin, create: () => false, update: () => false, delete: isAdmin },
  endpoints: [trackEndpoint, resultsEndpoint],
  // For the experiment results (src/analytics/sqlite.ts), which count the events of one
  // experiment and type per day: with this index a period is a range scan instead of a read of
  // every event of the experiment. A database kept by the Docker image gets it at the next start
  // (docker/prepare-data.mjs).
  indexes: [{ fields: ['experiment', 'type', 'createdAt'] }],
  fields: [
    { name: 'experiment', type: 'text', required: true, index: true },
    { name: 'variant', type: 'text', required: true, index: true },
    {
      name: 'type',
      type: 'select',
      required: true,
      index: true,
      options: [
        { label: 'Exposure', value: 'exposure' },
        { label: 'Conversion', value: 'conversion' },
      ],
    },
    { name: 'visitorId', type: 'text', required: true, index: true },
  ],
}

/**
 * Adds the events collection, the results view at /admin/experiment-results and its link in the
 * panel's menu. The view decides for itself who sees what (ExperimentResultsView).
 */
const addExperimentEvents: Plugin = (config) => ({
  ...config,
  collections: [...(config.collections ?? []), ExperimentEvents],
  admin: {
    ...config.admin,
    components: {
      ...config.admin?.components,
      afterNavLinks: [
        ...(config.admin?.components?.afterNavLinks ?? []),
        '@/components/admin/experiments/ResultsNavLink#ResultsNavLink',
      ],
      views: {
        ...config.admin?.components?.views,
        experimentResults: {
          Component: '@/components/admin/experiments/ExperimentResultsView#ExperimentResultsView',
          path: RESULTS_VIEW_PATH,
        },
      },
    },
  },
})

export const featureFlags: Plugin[] = [
  payloadFeatureFlags({
    // Visitors never read the collection; the client hooks use the public evaluate endpoint,
    // which only answers on/off, variant and rollout for flags they name.
    publicEndpoint: true,
    // Cache the RSC helpers across requests (Next.js unstable_cache). The plugin clears the cache
    // when a flag is changed in the admin.
    cache: true,
    // The plugin's dashboard can add a line for a user who reads flags and cannot change them.
    // The only such user here is the read-only viewer, and the bar that the site puts at the
    // top of every admin page (src/components/admin/ReadOnlyNotice.tsx) already says so.
    enableReadOnlyNotice: false,
    collectionOverrides: {
      access: { read: isAdmin, create: isAdmin, update: isAdmin, delete: isAdmin },
      admin: { group: 'Experiments' },
    },
  }),
  addExperimentEvents,
]
