import type { Payload } from 'payload'

import { getDemoAccounts } from '@/lib/demoAccounts'

/**
 * Shows the demo logins for the admin panel above its login form: the read-only viewer, the
 * instructor, and the admin while that login is public (no ADMIN_PASSWORD, and not left out with
 * DEMO_LOGIN_PICKER_ADMIN). Renders nothing when the demo account picker is off or the accounts
 * do not exist. Registered as `admin.components.beforeLogin` in src/payload.config.ts.
 */
export const DemoLoginHint = async ({ payload }: { payload: Payload }) => {
  const accounts = await getDemoAccounts(payload)
  const viewer = accounts.find((account) => account.role === 'viewer')
  const staff = accounts.find((account) => account.role === 'staff')
  const admin = accounts.find((account) => account.role === 'admin')
  if (!viewer && !staff && !admin) return null
  return (
    <div data-testid="demo-login-hint" style={{ marginBottom: '1.5rem' }}>
      {viewer && (
        <p>
          This is a demo. Sign in with <code>{viewer.email}</code> and password{' '}
          <code>{viewer.password}</code> to look around. That account is read-only and shows the
          demo data.
        </p>
      )}
      {staff && (
        <p style={{ marginTop: viewer ? '0.75rem' : 0 }}>
          {viewer ? 'To see the panel as an instructor, sign in' : 'This is a demo. Sign in'} with{' '}
          <code>{staff.email}</code> and password <code>{staff.password}</code>. She reaches the two
          workshops she teaches and their bookings.
        </p>
      )}
      {admin && (
        <p style={{ marginTop: viewer || staff ? '0.75rem' : 0 }}>
          {viewer || staff ? 'To change things, sign in' : 'This is a demo. Sign in'} with{' '}
          <code>{admin.email}</code> and password <code>{admin.password}</code>.
        </p>
      )}
    </div>
  )
}
