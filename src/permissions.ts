import { definePermissions } from '@xtr-dev/payload-permissions'

/**
 * What studio staff can be allowed to do, as capabilities that roles are built from.
 *
 * Kiln has two kinds of rule. Who a person is on the site (member, admin, read-only viewer,
 * staff) is the `role` field on the user, as before. What a member of staff may do in the admin
 * panel is decided here: a role is a document in the `roles` collection with a list of these
 * capabilities, and an admin edits it in the panel without a deploy.
 *
 * A workshop is a scope. A grant gives a user a role within one workshop, and it reaches that
 * workshop, its sessions and its bookings and nothing else. That is how an instructor sees the
 * bookings of the workshops they teach and no others.
 */
export const perms = definePermissions({
  scopes: {
    workshop: { collection: 'workshops' },
  },
  collections: {
    // `publish` is checked by the collection itself (src/collections/Workshops.ts): without it a
    // change to a workshop can be saved as a draft only, and the public page stays as it is.
    workshops: ['read', 'create', 'update', 'delete', 'publish'],
    sessions: {
      actions: ['read', 'create', 'update', 'delete'],
      scopedBy: { workshop: 'workshop' },
    },
    bookings: {
      actions: ['read', 'update', 'delete'],
      scopedBy: { workshop: 'workshop' },
      // A member books for themselves and holds no capability, and the booking's `workshop` is
      // copied from its session by a hook of the collection, after the plugin's own checks would
      // run. The collection's create access and that hook decide who may book what.
      scopeWriteChecks: false,
    },
    payments: ['read'],
    refunds: ['read'],
  },
  custom: [
    // Everything the shop plugin keeps for its administrators: products, categories, discount
    // codes, orders, and refunding an order.
    'shop:manage',
  ],
})

/** The key of a role the site creates at start. */
export type StaffRoleKey = 'instructor' | 'shop'

/**
 * The roles that exist from the first start. They are not owned by the code: an admin can change
 * their capabilities in the panel, and the seed puts them back to this list.
 */
export const STAFF_ROLES = [
  {
    key: 'instructor',
    label: 'Instructor',
    description:
      'Given per workshop, through a grant. Reads the workshop, its sessions and its bookings, and saves changes to the workshop as a draft. Publishing a change needs workshops:publish.',
    capabilities: ['workshops:read', 'workshops:update', 'sessions:read', 'bookings:read'],
  },
  {
    key: 'shop',
    label: 'Shop',
    description:
      'Runs the studio shop: products, categories, discount codes and orders, and reads payments and refunds.',
    capabilities: ['shop:manage', 'payments:read', 'refunds:read'],
  },
] as const satisfies ReadonlyArray<{
  key: StaffRoleKey
  label: string
  description: string
  capabilities: ReadonlyArray<(typeof perms.capabilities)[number]>
}>
