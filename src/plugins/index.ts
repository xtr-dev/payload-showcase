import type { Plugin } from 'payload'

import { demoDataMarker } from '@/access/viewer'
import { onInit } from '@/seed/onInit'

import { automation } from './automation'
import { billing } from './billing'
import { ecommerce } from './ecommerce'
import { errorDetails } from './errorDetails'
import { featureFlags } from './featureFlags'
import { mailing } from './mailing'
import { notifications } from './notifications'
import { permissions } from './permissions'
import { subscriptions } from './subscriptions'

/**
 * Runs the site's start-up work (src/seed/onInit.ts) after every plugin's own.
 *
 * A plugin that needs to prepare something at start wraps the config's `onInit`: it calls the
 * `onInit` it found and then does its own work. An `onInit` set in the config itself is
 * therefore the first to run, before any plugin is ready. The site's start-up work seeds an
 * empty development database, and the seed creates payments, which the billing plugin refuses
 * until its own `onInit` has run ("Billing plugin not initialized"). Wrapping `onInit` from the
 * last plugin in the list makes the site's work the last to run.
 */
const siteOnInit: Plugin = (config) => ({
  ...config,
  onInit: async (payload) => {
    await config.onInit?.(payload)
    await onInit(payload)
  },
})

/**
 * Every xtr-dev plugin integration, one file per plugin.
 *
 * Order matters: Payload applies plugins in sequence, so later plugins see the collections that
 * earlier ones added. Subscriptions comes right after billing, whose payments and invoices it
 * adds fields to. Automation comes last so its triggers can target collections from billing,
 * mailing, notifications and the shop. Permissions names collections of billing and reads the
 * finished list to decide what staff see in the navigation. `demoDataMarker` comes after everything: it adds the demo
 * data checkbox to collections of the site and of every plugin. `errorDetails` belongs to no
 * plugin: it keeps the field of a validation error in REST responses. `siteOnInit` is last for
 * the reason given above it.
 */
export const plugins: Plugin[] = [
  ...billing,
  ...subscriptions,
  ...mailing,
  ...notifications,
  ...featureFlags,
  ...ecommerce,
  ...automation,
  ...permissions,
  demoDataMarker,
  errorDetails,
  siteOnInit,
]
