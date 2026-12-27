import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { isViewerUser } from '@/access'
import { LogoutButton } from '@/components/layout/LogoutButton'
import { Alert, ButtonLink, Container } from '@/components/ui'
import { requireUser } from '@/lib/auth'
import { isEnabled } from '@/lib/flags'

import { BillingSection } from './sections/Billing'
import { MembershipSection } from './sections/Membership'
import { BookingsSection } from './sections/Bookings'
import { NotificationsSection } from './sections/Notifications'
import { OrdersSection } from './sections/Orders'
import { SettingsSection } from './sections/Settings'

export const metadata: Metadata = { title: 'My studio', robots: { index: false } }

/** What the account page says after a membership action (src/components/membership/actions.ts). */
const MEMBERSHIP_NOTICES: Record<string, { title: string; body: string }> = {
  pending: {
    title: 'Membership requested',
    body: 'Your membership starts as soon as the first payment is through.',
  },
  changed: {
    title: 'Plan changed',
    body: 'You are on your new plan now. The difference for the rest of this month has been charged.',
  },
  'change-scheduled': {
    title: 'Plan change booked',
    body: 'Your new plan starts at your next renewal.',
  },
  cancelled: {
    title: 'Membership cancelled',
    body: 'It runs until the end of the month you paid for. We have sent you an email.',
  },
  resumed: { title: 'Membership kept', body: 'Your membership renews as before.' },
}

export default async function AccountPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const user = await requireUser('/account')
  // The read-only viewer is not a member: it has no bookings or orders to show here.
  if (isViewerUser(user)) redirect('/admin')
  const params = await searchParams
  const notice =
    typeof params.membership === 'string' ? MEMBERSHIP_NOTICES[params.membership] : undefined
  const shop = await isEnabled('shop')

  return (
    <Container className="py-12 lg:py-16">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-sm font-semibold tracking-[0.14em] text-clay uppercase">My studio</p>
          <h1 className="mt-2 text-4xl text-ink sm:text-5xl">
            Welcome back, {user.name.split(' ')[0]}
          </h1>
        </div>
        <div className="flex gap-2">
          {(user.role === 'admin' || user.role === 'staff') && (
            <ButtonLink href="/admin" variant="outline" size="sm">
              Admin panel
            </ButtonLink>
          )}
          <LogoutButton />
        </div>
      </div>

      {typeof params.booked === 'string' && (
        <Alert tone="success" title="Seat reserved" className="mt-8">
          Booking <strong>{params.booked}</strong> is waiting for payment. You’ll find it below.
        </Alert>
      )}
      {notice && (
        <Alert tone="success" title={notice.title} className="mt-8">
          {notice.body}
        </Alert>
      )}

      <div className="mt-10 grid gap-8 lg:grid-cols-[2fr_1fr]">
        <div className="space-y-8">
          <BookingsSection user={user} />
          {shop && <OrdersSection user={user} />}
          <BillingSection user={user} />
          <NotificationsSection user={user} />
        </div>
        <aside className="space-y-8">
          <MembershipSection user={user} />
          <SettingsSection user={user} />
        </aside>
      </div>
    </Container>
  )
}
