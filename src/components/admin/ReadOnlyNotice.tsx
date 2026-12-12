import type { TypedUser } from 'payload'

import { isViewerUser } from '@/access'

/**
 * A bar across the top of the admin panel for the read-only demo account, so a visitor knows
 * why there is no Save button and why the lists are short. Renders nothing for anyone else.
 * Registered as `admin.components.header` in src/payload.config.ts.
 */
export const ReadOnlyNotice = ({ user }: { user?: TypedUser | null }) => {
  if (!user || user.collection !== 'users' || !isViewerUser(user)) return null
  return (
    <div
      data-testid="read-only-notice"
      role="note"
      style={{
        padding: '0.6rem var(--gutter-h, 1.5rem)',
        background: 'var(--theme-warning-100)',
        color: 'var(--theme-warning-900, var(--theme-text))',
        borderBottom: '1px solid var(--theme-warning-250, var(--theme-elevation-150))',
        fontSize: '0.9rem',
      }}
    >
      <strong>Read-only demo account.</strong> You can open everything in this panel and change
      nothing. Lists that hold personal data show the seeded demo data only, not what other visitors
      of the demo entered.
    </div>
  )
}
