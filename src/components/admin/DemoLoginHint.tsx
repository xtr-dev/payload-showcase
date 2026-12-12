import type { Payload } from 'payload'

import { getDemoAccounts } from '@/lib/demoAccounts'

/**
 * Shows the seeded admin's login above the admin panel's login form. Renders nothing when the
 * demo account picker is off, when the admin is left out of it, or when that account does not
 * exist. Registered as `admin.components.beforeLogin` in src/payload.config.ts.
 */
export const DemoLoginHint = async ({ payload }: { payload: Payload }) => {
  const admin = (await getDemoAccounts(payload)).find((account) => account.role === 'admin')
  if (!admin) return null
  return (
    <p data-testid="demo-login-hint" style={{ marginBottom: '1.5rem' }}>
      This is a demo. Sign in with <code>{admin.email}</code> and password{' '}
      <code>{admin.password}</code>.
    </p>
  )
}
