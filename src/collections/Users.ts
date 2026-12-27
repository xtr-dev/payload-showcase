import {
  APIError,
  ValidationError,
  type Access,
  type CollectionBeforeChangeHook,
  type CollectionBeforeOperationHook,
  type CollectionConfig,
  type Payload,
  type Where,
} from 'payload'

import {
  adminOrSelf,
  anyone,
  getUser,
  isAdmin,
  isAdminField,
  isAdminUser,
  isStaffUser,
  mayOpenAdminPanel,
} from '@/access'
import { DEMO_DATA_FIELD } from '@/access/viewer'
import { servedOverHttps } from '@/lib/siteOrigin'
import type { User } from '@/payload-types'
import { perms } from '@/permissions'

/**
 * The demo accounts everybody shares: the seeded members and the read-only viewer. Their logins
 * are public (the login page offers them), so the next visitor must find them as the last one
 * did. Nothing a visitor can do changes such an account's name, email address or password, and
 * failed logins do not lock it.
 *
 * A shared account is one the seed made (it carries the demo data marker, which no request can
 * set) and that is not an admin. The admin is left out: on a public site its password comes from
 * ADMIN_PASSWORD and the account is nobody's to share.
 */
export const isSharedDemoAccount = (
  user: Partial<Pick<User, 'role'>> & { [DEMO_DATA_FIELD]?: boolean | null },
): boolean => user[DEMO_DATA_FIELD] === true && !isAdminUser(user as Pick<User, 'role'>)

/** The fields of a shared demo account that stay as the seed made them. */
const LOCKED_FIELDS = ['name', 'email', 'password'] as const

/**
 * Refuses a change to the name, email address or password of a shared demo account. An admin may
 * make one. Runs for every update that goes through Payload's update operation, with or without
 * access control, so server code cannot change one of these by accident either.
 */
const keepSharedDemoAccounts: CollectionBeforeChangeHook = ({
  data,
  originalDoc,
  operation,
  req,
}) => {
  if (operation !== 'update' || !originalDoc || !isSharedDemoAccount(originalDoc)) return data
  if (isAdminUser(getUser(req))) return data
  const changed = LOCKED_FIELDS.filter((field) =>
    field === 'password'
      ? typeof data.password === 'string' && data.password !== ''
      : data[field] !== undefined && data[field] !== originalDoc[field],
  )
  if (changed.length === 0) return data
  throw new ValidationError(
    {
      collection: 'users',
      errors: changed.map((path) => ({
        path,
        message: 'This is a shared demo account. Its name, email and password cannot be changed.',
      })),
    },
    req.t,
  )
}

const findSharedDemoAccount = async (payload: Payload, where: Where) => {
  const { docs } = await payload.find({
    collection: 'users',
    where: { and: [where, { [DEMO_DATA_FIELD]: { equals: true } }] },
    depth: 0,
    limit: 1,
    pagination: false,
    overrideAccess: true,
    showHiddenFields: true,
  })
  return docs[0] && isSharedDemoAccount(docs[0]) ? docs[0] : null
}

/**
 * The other ways into a shared demo account's password, which do not pass the update operation:
 *
 * - "Forgot password" would put a reset link in the demo mailbox, where the visitor signed in as
 *   that member reads it. Both the request and the reset are refused.
 * - Five failed logins lock an account for ten minutes. A shared account is unlocked again
 *   before each login, so one visitor's wrong guesses do not keep the next one out. Other
 *   accounts keep the lock.
 */
const keepSharedDemoLogins: CollectionBeforeOperationHook = async ({ args, operation, req }) => {
  if (operation !== 'login' && operation !== 'forgotPassword' && operation !== 'resetPassword') {
    return args
  }
  const data = ((args as { data?: Record<string, unknown> }).data ?? {}) as {
    email?: unknown
    token?: unknown
  }
  if (operation === 'resetPassword') {
    if (typeof data.token !== 'string' || !data.token) return args
    const account = await findSharedDemoAccount(req.payload, {
      resetPasswordToken: { equals: data.token },
    })
    if (account) throw new APIError('The password of a shared demo account cannot be reset.', 403)
    return args
  }
  if (typeof data.email !== 'string') return args
  const account = await findSharedDemoAccount(req.payload, {
    email: { equals: data.email.toLowerCase().trim() },
  })
  if (!account) return args
  if (operation === 'forgotPassword') {
    throw new APIError('The password of a shared demo account cannot be reset.', 403)
  }
  const { loginAttempts, lockUntil } = account as { loginAttempts?: number; lockUntil?: unknown }
  if (loginAttempts || lockUntil) {
    await req.payload.db.updateOne({
      collection: 'users',
      id: account.id,
      data: { loginAttempts: 0, lockUntil: null },
      returning: false,
    })
  }
  return args
}

/** Most accounts a member of staff is shown at once: the people who booked their workshops. */
const MAX_ATTENDEES = 500

/**
 * A member of staff reads the accounts of the people whose bookings they read, so that a booking
 * in the admin panel shows who made it. For an instructor those are the bookings of the
 * workshops they hold `bookings:read` in. The list of bookings is read with the access of the
 * member of staff, so this follows whatever the bookings collection allows them and nothing
 * more: the shared instructor account gets the seeded members.
 *
 * Only staff pay for the extra query. A member and a visitor are answered by `adminOrSelf`.
 */
const attendeesOfOwnBookings: Access = async ({ req }) => {
  const user = getUser(req)
  if (!isStaffUser(user)) return false
  const { docs } = await req.payload.find({
    collection: 'bookings',
    overrideAccess: false,
    // The request is passed on, so the query runs as its user and shares what the request
    // has read already: the permissions plugin reads a user's grants once per request.
    req,
    depth: 0,
    limit: MAX_ATTENDEES,
    pagination: false,
    select: { member: true },
  })
  const members = new Set<number>()
  for (const booking of docs) {
    const member = typeof booking.member === 'object' ? booking.member?.id : booking.member
    if (member) members.add(member)
  }
  return members.size > 0 ? { id: { in: [...members] } } : false
}

export const Users: CollectionConfig = {
  slug: 'users',
  admin: {
    // The name is required, so every user has one. The admin panel shows it in relationship
    // fields and document headers, and the permissions plugin puts it in grant titles.
    useAsTitle: 'name',
    defaultColumns: ['name', 'email', 'role'],
    group: 'People',
  },
  auth: {
    // Seven days, so members stay signed in to the account area between visits.
    tokenExpiration: 60 * 60 * 24 * 7,
    // The login cookie (`payload-token`) is httpOnly with SameSite=Lax by Payload's defaults.
    // On an https site it is Secure as well, so a request to http:// never carries the login.
    cookies: { secure: servedOverHttps() },
  },
  access: {
    // Admins, staff and the read-only viewer may open the Payload admin panel; members use the
    // site's account area. What staff may do there is decided by their roles and grants
    // (src/permissions.ts), and what the viewer may do by src/access/viewer.ts.
    admin: ({ req }) => mayOpenAdminPanel(getUser(req)),
    // Public sign-up is allowed. The `role` field below can only be set by admins, so a
    // self-registered user always becomes a member.
    create: anyone,
    read: perms.anyOf(adminOrSelf, attendeesOfOwnBookings),
    update: adminOrSelf,
    delete: isAdmin,
  },
  hooks: {
    beforeOperation: [keepSharedDemoLogins],
    beforeChange: [keepSharedDemoAccounts],
  },
  fields: [
    {
      name: 'name',
      type: 'text',
      required: true,
    },
    {
      name: 'role',
      type: 'select',
      required: true,
      defaultValue: 'member',
      options: [
        { label: 'Admin', value: 'admin' },
        // Opens the admin panel and reads the demo data there; changes nothing.
        { label: 'Viewer (read-only)', value: 'viewer' },
        // Opens the admin panel. What a member of staff may do there comes from the Roles field
        // and from grants per workshop (src/permissions.ts), not from this field.
        { label: 'Staff', value: 'staff' },
        { label: 'Member', value: 'member' },
      ],
      saveToJWT: true,
      access: {
        create: isAdminField,
        update: isAdminField,
      },
      admin: { position: 'sidebar' },
    },
    {
      type: 'collapsible',
      // Written by the checkout from before memberships were subscriptions, and kept for the
      // payments of that time (src/plugins/billing.ts). A membership is a subscription now:
      // Billing → Memberships.
      label: 'Studio membership (before subscriptions)',
      admin: { initCollapsed: true },
      fields: [
        {
          name: 'membershipPlan',
          type: 'relationship',
          relationTo: 'membership-plans',
          access: { create: isAdminField, update: isAdminField },
        },
        {
          name: 'membershipStatus',
          type: 'select',
          defaultValue: 'none',
          options: [
            { label: 'None', value: 'none' },
            { label: 'Pending payment', value: 'pending' },
            { label: 'Active', value: 'active' },
            { label: 'Cancelled', value: 'cancelled' },
          ],
          access: { create: isAdminField, update: isAdminField },
        },
        {
          name: 'membershipRenewsAt',
          type: 'date',
          access: { create: isAdminField, update: isAdminField },
        },
      ],
    },
  ],
}
