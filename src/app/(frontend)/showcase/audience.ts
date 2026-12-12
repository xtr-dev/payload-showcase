import { isAdminUser, isViewerUser } from '@/access'
import { getCurrentUser } from '@/lib/auth'
import { adminLoginIsPublic } from '@/lib/demoAccounts'

/**
 * Who is looking at the showcase. Some panels exist only for members or admins, and each section
 * says so in one line that depends on this.
 *
 * - `visitor`: not signed in.
 * - `member`: a signed-in studio member.
 * - `viewer`: the read-only demo account, which opens the admin panel and has no studio account.
 * - `admin`: a studio admin.
 */
export type Audience = 'visitor' | 'member' | 'viewer' | 'admin'

export const getAudience = async (): Promise<{
  audience: Audience
  /** Whether visitors can sign in as the seeded admin (see `adminLoginIsPublic`). */
  adminLogin: boolean
}> => {
  const user = await getCurrentUser()
  const audience: Audience = isAdminUser(user)
    ? 'admin'
    : isViewerUser(user)
      ? 'viewer'
      : user
        ? 'member'
        : 'visitor'
  return { audience, adminLogin: adminLoginIsPublic() }
}
