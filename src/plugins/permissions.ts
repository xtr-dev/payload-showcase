import { permissionsPlugin } from '@xtr-dev/payload-permissions'
import type { CollectionConfig, GlobalConfig, Plugin } from 'payload'

import { isAdminUser, isStaffUser } from '@/access'
import type { User } from '@/payload-types'
import { perms, STAFF_ROLES } from '@/permissions'

type Capability = (typeof perms.capabilities)[number]

/**
 * What a member of staff finds in the navigation of the admin panel: the collections their roles
 * and grants are about, each with the capability that shows it. `true` shows a collection to all
 * staff. Everything else is hidden from staff.
 *
 * This is display only. Staff are signed-in users, and many collections let a signed-in user
 * read their own documents (their orders, their notifications). Without this list the panel
 * would show a member of staff every one of those, mostly as empty lists. What staff can read
 * and change is decided by each collection's access.
 */
const STAFF_NAVIGATION: Record<string, Capability | true> = {
  workshops: 'workshops:read',
  sessions: 'sessions:read',
  bookings: 'bookings:read',
  products: 'shop:manage',
  categories: 'shop:manage',
  coupons: 'shop:manage',
  orders: 'shop:manage',
  payments: 'payments:read',
  refunds: 'refunds:read',
  // A user reads their own grants: which role they hold in which workshop.
  'permission-grants': true,
}

/** `admin.hidden` of a collection or a global: a boolean, or a function of the signed-in user. */
type Hidden = boolean | ((args: { user: never }) => boolean) | undefined

const hiddenFromStaff = (slug: string, original: Hidden) => {
  const shown = STAFF_NAVIGATION[slug]
  return (args: { user: unknown }): boolean => {
    if (typeof original === 'function' ? original(args as { user: never }) : original) return true
    const user = args.user as User | null
    if (!isStaffUser(user)) return false
    if (shown === undefined) return true
    return shown === true ? false : !perms.userHas(user, shown, { anyScope: true })
  }
}

/** Applies `STAFF_NAVIGATION` to every collection and global of the config. */
const staffNavigation: Plugin = (config) => ({
  ...config,
  collections: (config.collections ?? []).map((collection): CollectionConfig => ({
    ...collection,
    admin: {
      ...collection.admin,
      hidden: hiddenFromStaff(collection.slug, collection.admin?.hidden as Hidden),
    },
  })),
  globals: (config.globals ?? []).map((global): GlobalConfig => ({
    ...global,
    admin: {
      ...global.admin,
      hidden: hiddenFromStaff(global.slug, global.admin?.hidden as Hidden),
    },
  })),
})

/**
 * Roles and grants for studio staff: @xtr-dev/payload-permissions.
 *
 * The capabilities are defined in src/permissions.ts, and the collections check them in their
 * own `access`. This file adds the plugin's collections (`roles`, `permission-grants`) and its
 * fields on the user.
 *
 * - `systemRoles` creates the Instructor and Shop roles at the first start. An admin can change
 *   them in the panel afterwards.
 * - `superAdmin` keeps the studio admin as it was: the `role` field on the user says who is an
 *   admin, and an admin passes every check. No role document can lock the admin out.
 *
 * Listed after the billing and shop plugins, whose collections the definition names.
 */
export const permissions: Plugin[] = [
  permissionsPlugin(perms, {
    systemRoles: STAFF_ROLES.map((role) => ({ ...role, capabilities: [...role.capabilities] })),
    superAdmin: ({ user }) => isAdminUser(user as unknown as User),
    admin: { group: 'People' },
  }),
  staffNavigation,
]
