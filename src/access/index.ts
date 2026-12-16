import type { Access, FieldAccess, PayloadRequest } from 'payload'

import type { User } from '@/payload-types'

/** Narrows `req.user` to a site user (the `users` auth collection). */
export const getUser = (req: PayloadRequest): User | null =>
  req.user && req.user.collection === 'users' ? (req.user as User) : null

export const isAdminUser = (user: Pick<User, 'role'> | null | undefined): boolean =>
  user?.role === 'admin'

/**
 * Studio staff (role `staff`): an instructor, or whoever runs the shop. Staff may open the admin
 * panel. What they read and change there is not decided by this role: it comes from the roles
 * and grants of the permissions plugin (src/permissions.ts). Outside the panel a member of staff
 * is a signed-in visitor like any member.
 */
export const isStaffUser = (user: Pick<User, 'role'> | null | undefined): boolean =>
  user?.role === 'staff'

/**
 * The read-only demo account (role `viewer`). It may open the admin panel and read the demo data
 * there, and may change nothing: see src/access/viewer.ts, which closes every collection, global
 * and endpoint for it.
 */
export const isViewerUser = (user: Pick<User, 'role'> | null | undefined): boolean =>
  user?.role === 'viewer'

/** Whether the user may open the Payload admin panel: admins, staff, and the read-only viewer. */
export const mayOpenAdminPanel = (user: Pick<User, 'role'> | null | undefined): boolean =>
  isAdminUser(user) || isStaffUser(user) || isViewerUser(user)

export const isAdmin: Access = ({ req }) => isAdminUser(getUser(req))

export const isAdminField: FieldAccess = ({ req }) => isAdminUser(getUser(req))

export const isLoggedIn: Access = ({ req }) => Boolean(getUser(req))

export const anyone: Access = () => true

/** Admins see every user; members see only their own user document. */
export const adminOrSelf: Access = ({ req }) => {
  const user = getUser(req)
  if (!user) return false
  if (isAdminUser(user)) return true
  return { id: { equals: user.id } }
}
