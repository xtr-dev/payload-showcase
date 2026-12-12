import type { Payload } from 'payload'

import { SEED_USERS } from '@/seed/data'

type Env = Record<string, string | undefined>

/**
 * The admin's own password from `ADMIN_PASSWORD`, or null when the admin login is public: the
 * variable is not set, is empty, or repeats the seeded password that is printed in the README.
 */
export const privateAdminPassword = (env: Env = process.env): string | null => {
  const password = env.ADMIN_PASSWORD
  return password && password !== SEED_USERS.admin.password ? password : null
}

const applied = new WeakSet<Payload>()

/**
 * Gives the seeded admin the password from `ADMIN_PASSWORD` and signs out every session the
 * account has, so a session opened with the public password ends too.
 *
 * Runs when the server starts (see `onInit` in src/seed/onInit.ts) and at the end of the seed.
 * That is after docker/prepare-data.mjs has installed or replaced the database, so the demo data
 * arrives with the public password and never keeps it: no request is answered before this is
 * done. The value is hashed by Payload like any password and is not logged.
 *
 * Without the variable nothing is changed and one warning says that the login is public. An
 * admin password that was set earlier is not put back to the public one.
 */
export const applyAdminPassword = async (
  payload: Payload,
  env: Env = process.env,
): Promise<void> => {
  const { docs } = await payload.find({
    collection: 'users',
    where: {
      and: [{ email: { equals: SEED_USERS.admin.email } }, { role: { equals: 'admin' } }],
    },
    depth: 0,
    limit: 1,
    pagination: false,
    overrideAccess: true,
  })
  const admin = docs[0]
  const password = privateAdminPassword(env)

  if (!password) {
    // Nothing to warn about on a database without the seeded admin.
    if (admin && !applied.has(payload)) {
      payload.logger.warn(
        `The admin login is public: ${SEED_USERS.admin.email} signs in with the password from the README ` +
          'unless it was changed by hand. On a site that others can reach, set ADMIN_PASSWORD.',
      )
    }
    applied.add(payload)
    return
  }
  applied.add(payload)

  if (!admin) {
    const { totalDocs } = await payload.count({ collection: 'users', overrideAccess: true })
    // An empty database is about to be seeded, and the seed calls this again.
    if (totalDocs > 0) {
      payload.logger.warn(
        `ADMIN_PASSWORD is set, but there is no admin account ${SEED_USERS.admin.email} to give it to.`,
      )
    }
    return
  }

  await payload.update({
    collection: 'users',
    id: admin.id,
    data: { password },
    depth: 0,
    overrideAccess: true,
    // Changing a password is no reason for the site's mail and notification hooks to run.
    context: { skipMail: true, skipNotifications: true },
  })
  // Sessions are rows of their own, which the adapter only replaces when it is given the whole
  // document; Payload's own logout writes them back the same way.
  const stored = await payload.db.findOne<{ id: number | string } & Record<string, unknown>>({
    collection: 'users',
    where: { id: { equals: admin.id } },
  })
  if (stored) {
    await payload.db.updateOne({
      collection: 'users',
      id: admin.id,
      data: { ...stored, sessions: [], loginAttempts: 0, lockUntil: null },
      returning: false,
    })
  }
  payload.logger.info(`The password of ${SEED_USERS.admin.email} was set from ADMIN_PASSWORD.`)
}
