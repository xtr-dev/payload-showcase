import type { Plugin } from 'payload'

import { demoDataMarker } from '@/access/viewer'

import { automation } from './automation'
import { billing } from './billing'
import { ecommerce } from './ecommerce'
import { featureFlags } from './featureFlags'
import { mailing } from './mailing'
import { notifications } from './notifications'

/**
 * Every xtr-dev plugin integration, one file per plugin.
 *
 * Order matters: Payload applies plugins in sequence, so later plugins see the collections that
 * earlier ones added. Automation comes last so its triggers can target collections from billing,
 * mailing, notifications and the shop. `demoDataMarker` comes after everything: it adds the demo
 * data checkbox to collections of the site and of every plugin.
 */
export const plugins: Plugin[] = [
  ...billing,
  ...mailing,
  ...notifications,
  ...featureFlags,
  ...ecommerce,
  ...automation,
  demoDataMarker,
]
