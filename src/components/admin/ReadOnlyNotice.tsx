import type { TypedUser } from 'payload'

import { isStaffUser, isViewerUser } from '@/access'
import { DEMO_DATA_FIELD } from '@/access/viewer'

const barStyle = {
  padding: '0.6rem var(--gutter-h, 1.5rem)',
  background: 'var(--theme-warning-100)',
  color: 'var(--theme-warning-900, var(--theme-text))',
  borderBottom: '1px solid var(--theme-warning-250, var(--theme-elevation-150))',
  fontSize: '0.9rem',
} as const

/**
 * A bar across the top of the admin panel for the two demo accounts that see less than the admin,
 * so a visitor knows why the panel looks the way it does. Renders nothing for anyone else.
 * Registered as `admin.components.header` in src/payload.config.ts.
 *
 * - The read-only viewer: why there is no Save button and why the lists are short.
 * - The seeded instructor: why the navigation is short and where the Publish button went.
 */
export const ReadOnlyNotice = ({ user }: { user?: TypedUser | null }) => {
  if (!user || user.collection !== 'users') return null
  if (isViewerUser(user)) {
    return (
      <div data-testid="read-only-notice" role="note" style={barStyle}>
        <strong>Read-only demo account.</strong> You can open everything in this panel and change
        nothing. Lists that hold personal data show the seeded demo data only, not what other
        visitors of the demo entered.
      </div>
    )
  }
  if (isStaffUser(user) && (user as { [DEMO_DATA_FIELD]?: boolean | null })[DEMO_DATA_FIELD]) {
    return (
      <div data-testid="staff-notice" role="note" style={barStyle}>
        <strong>Instructor demo account.</strong> This panel shows what the Instructor role gives
        you in the workshops you teach: you edit those two workshops as drafts and see their seeded
        bookings. Other workshops are read-only, and the rest of the studio’s data is not listed.
      </div>
    )
  }
  return null
}
