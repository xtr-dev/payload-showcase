import type { Payload } from 'payload'

import { documentsWithoutMarker, markDemoData } from '@/access/viewer'
import { applyAdminPassword } from '@/lib/adminPassword'

import { seedAutomation } from './automation'
import { seedBilling } from './billing'
import { resetCore, seedCore } from './core'
import { seedEcommerce } from './ecommerce'
import { seedFeatureFlags } from './featureFlags'
import { seedMailing } from './mailing'
import { seedNotifications } from './notifications'
import { seedSubscriptions } from './subscriptions'
import type { SeedContext } from './types'

export type { SeedContext } from './types'

/** Plugin seeds, run in this order after the core seed. One file per plugin. */
const pluginSeeds = [
  seedBilling,
  seedMailing,
  // After mailing: a reset of the mailing seed deletes every email template and email. The
  // memberships themselves are made by the billing seed (see src/seed/subscriptions.ts).
  seedSubscriptions,
  seedNotifications,
  seedFeatureFlags,
  seedEcommerce,
  seedAutomation,
]

/**
 * Seeds the demo site. With `reset` (the default) all existing core data is removed first, so the
 * seed can be re-run at any time to get back to a known state.
 *
 * What the seed made is marked as demo data when it is done, which is what the read-only viewer
 * account may read (src/access/viewer.ts). Documents that were there before and survive the
 * reset stay unmarked. Mail that the seed queued and the server sends later is not marked
 * either: it is created after this point, like a visitor's.
 */
export const seed = async (
  payload: Payload,
  { reset = true }: { reset?: boolean } = {},
): Promise<SeedContext> => {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to seed: NODE_ENV is production. The seed contains demo logins.')
  }
  const leftByVisitors = await documentsWithoutMarker(payload)
  if (reset) await resetCore(payload)
  payload.logger.info('Seeding Kiln & Co. demo data…')
  const ctx = await seedCore(payload)
  for (const pluginSeed of pluginSeeds) {
    await pluginSeed(payload, ctx, { reset })
  }
  await markDemoData(payload, { except: leftByVisitors })
  // The seed has just made the admin with the public password.
  await applyAdminPassword(payload)
  payload.logger.info('Seed complete.')
  return ctx
}
