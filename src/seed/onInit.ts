import type { Payload } from 'payload'

import { applyAdminPassword } from '@/lib/adminPassword'
import { upgradeKeptData } from '@/lib/keptData'
import { pointStoredLinksAtSite } from '@/lib/storedLinks'

import { seed } from './index'

/**
 * Seeds an empty development database on first boot, so `pnpm dev` works without a separate
 * `pnpm seed`. Set SEED_ON_INIT=false to turn this off.
 */
export const seedIfEmpty = async (payload: Payload): Promise<void> => {
  if (process.env.NODE_ENV !== 'development' || process.env.SEED_ON_INIT === 'false') return
  const { totalDocs } = await payload.count({ collection: 'users', overrideAccess: true })
  if (totalDocs > 0) return
  await seed(payload, { reset: false })
}

/**
 * Payload's `onInit` hook. Payload finishes it before it hands itself to the code that asked for
 * it, so no request is answered until the admin's password is the one from ADMIN_PASSWORD, the
 * rows of a database kept from an earlier version are up to date (src/lib/keptData.ts) and the
 * links in stored mail point at this site (src/lib/storedLinks.ts).
 */
export const onInit = async (payload: Payload): Promise<void> => {
  await seedIfEmpty(payload)
  await applyAdminPassword(payload)
  await upgradeKeptData(payload)
  await pointStoredLinksAtSite(payload)
}
