import type { Payload } from 'payload'

import { SEED_USERS } from '@/seed/data'

/**
 * A seeded login offered by the account picker on `/login`. The password is sent to the browser:
 * the seeded passwords are public (they are in the README).
 */
export type DemoAccount = {
  name: string
  email: string
  password: string
  role: 'admin' | 'member'
  /** One line on what the seed gives this account, shown under the picker. */
  about: string
}

/**
 * What each seeded account has in the demo data, by email. tests/int/seed.int.spec.ts checks
 * these lines against a seeded database: change them together with src/seed/core.ts.
 */
const ABOUT: Record<string, string> = {
  [SEED_USERS.admin.email]:
    'Runs the studio. Signs in to the Payload admin panel, where the workshops, orders, emails, feature flags and workflows are managed.',
  [SEED_USERS.members[0].email]:
    'Has an active Studio Member membership, two bookings (one still to pay), unread notifications and a newsletter subscription.',
  [SEED_USERS.members[1].email]:
    'Has one paid booking and no membership. His first card payment was declined.',
}

type Env = Record<string, string | undefined>

/**
 * Reports whether the demo account picker is on. It is on unless `DEMO_LOGIN_PICKER` is `false`.
 * The variable is read on each request, so it works on a built image without a rebuild.
 */
export const demoPickerEnabled = (env: Env = process.env): boolean =>
  env.DEMO_LOGIN_PICKER !== 'false'

/**
 * Returns the seeded accounts the picker may offer, members first: none when the picker is off,
 * and without the admin when `DEMO_LOGIN_PICKER_ADMIN` is `false`.
 */
export const configuredDemoAccounts = (env: Env = process.env): DemoAccount[] => {
  if (!demoPickerEnabled(env)) return []
  const seeded = [
    ...SEED_USERS.members,
    ...(env.DEMO_LOGIN_PICKER_ADMIN === 'false' ? [] : [SEED_USERS.admin]),
  ]
  return seeded.map((user) => ({ ...user, about: ABOUT[user.email] ?? '' }))
}

/**
 * Returns the configured demo accounts that exist in the database with their seeded role. A
 * database that was never seeded therefore gets the plain login form, whatever the environment
 * says. A changed password is not detected here: the picker reports it when the login fails.
 */
export const getDemoAccounts = async (
  payload: Payload,
  env: Env = process.env,
): Promise<DemoAccount[]> => {
  const configured = configuredDemoAccounts(env)
  if (configured.length === 0) return []
  const { docs } = await payload.find({
    collection: 'users',
    where: { email: { in: configured.map((account) => account.email) } },
    depth: 0,
    limit: configured.length,
    pagination: false,
    overrideAccess: true,
  })
  return configured.filter((account) =>
    docs.some((user) => user.email === account.email && user.role === account.role),
  )
}
