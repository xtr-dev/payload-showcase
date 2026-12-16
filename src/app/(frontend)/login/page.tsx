import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { DemoAccountPicker, LoginForm } from '@/components/auth/AuthForms'
import { AuthShell } from '@/components/auth/AuthShell'
import { getCurrentUser, safeNext } from '@/lib/auth'
import { getDemoAccounts } from '@/lib/demoAccounts'
import { getPayloadClient } from '@/lib/payload'

export const metadata: Metadata = { title: 'Sign in' }

/**
 * The sign-in page. On a demo it shows the account picker, and `?form=manual` the email and
 * password form; with the picker off (see src/lib/demoAccounts.ts) it is the form only.
 * `?account=<email>` opens the picker with that demo account chosen, for a link on the site that
 * says "sign in as" somebody.
 */
export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const params = await searchParams
  const next = safeNext(params.next)
  if (await getCurrentUser()) redirect(next)

  const accounts = await getDemoAccounts(await getPayloadClient())
  const query = `next=${encodeURIComponent(next)}`

  if (accounts.length === 0 || params.form === 'manual') {
    return (
      <AuthShell
        title="Welcome back"
        intro="Sign in to see your bookings, manage your membership and pick up where you left off."
      >
        <LoginForm next={next} demoHref={accounts.length > 0 ? `/login?${query}` : undefined} />
      </AuthShell>
    )
  }

  // The work of the admin, the instructor and the read-only viewer is in the admin panel, so that is where the
  // picker sends them, unless the visitor was on their way to a page that asked them to sign in
  // first.
  const cameFromAPage = safeNext(params.next, '') !== ''
  return (
    <AuthShell
      title="Welcome back"
      intro="This site is a demo. Choose one of the studio’s accounts and look around as that person."
    >
      <DemoAccountPicker
        accounts={accounts}
        initial={typeof params.account === 'string' ? params.account : undefined}
        next={next}
        adminNext={cameFromAPage ? next : '/admin'}
        manualHref={`/login?form=manual&${query}`}
        registerHref={`/register?${query}`}
      />
    </AuthShell>
  )
}
