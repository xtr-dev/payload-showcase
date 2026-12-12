import type { Payload } from 'payload'

import { privateAdminPassword } from '@/lib/adminPassword'
import { SEED_USERS } from '@/seed/data'

/**
 * A seeded login offered by the account picker on `/login`. The password is sent to the browser:
 * the passwords of the accounts listed here are public (they are in the README).
 */
export type DemoAccount = {
  name: string
  email: string
  password: string
  role: 'admin' | 'viewer' | 'member'
  /** What the account is, after the name in the dropdown: "Mara Visser, member". */
  kind: string
  /** One line on what the seed gives this account, shown under the picker. */
  about: string
}

/** How the dropdown names each role. */
const KIND: Record<DemoAccount['role'], string> = {
  member: 'member',
  viewer: 'admin panel, read-only',
  admin: 'admin',
}

/**
 * What each seeded account has in the demo data, by email. tests/int/seed.int.spec.ts checks
 * these lines against a seeded database: change them together with src/seed/core.ts.
 */
const ABOUT: Record<string, string> = {
  [SEED_USERS.admin.email]:
    'Runs the studio. Signs in to the Payload admin panel, where the workshops, orders, emails, feature flags and workflows are managed.',
  [SEED_USERS.viewer.email]:
    'Does the studio’s books. Signs in to the Payload admin panel to look at the workshops, orders, emails, feature flags and workflows of the demo data, and cannot change anything.',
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
 * Reports whether the admin's login may be shown to visitors. Never when the admin has a
 * password of its own (`ADMIN_PASSWORD`): the picker would offer a login that fails, and
 * `/admin/login` would print a password that is no longer the admin's. Without that variable,
 * `DEMO_LOGIN_PICKER_ADMIN=false` leaves the admin out.
 */
export const adminLoginIsPublic = (env: Env = process.env): boolean =>
  privateAdminPassword(env) === null && env.DEMO_LOGIN_PICKER_ADMIN !== 'false'

/**
 * Returns the seeded accounts the picker may offer: none when the picker is off, otherwise the
 * members, the read-only viewer, and last the admin while its login is public.
 */
export const configuredDemoAccounts = (env: Env = process.env): DemoAccount[] => {
  if (!demoPickerEnabled(env)) return []
  const seeded = [
    ...SEED_USERS.members,
    SEED_USERS.viewer,
    ...(adminLoginIsPublic(env) ? [SEED_USERS.admin] : []),
  ]
  return seeded.map((user) => ({
    ...user,
    kind: KIND[user.role],
    about: ABOUT[user.email] ?? '',
  }))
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
