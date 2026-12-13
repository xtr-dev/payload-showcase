import { RichText } from '@payloadcms/richtext-lexical/react'
import Link from 'next/link'

import { Badge, Card } from '@/components/ui'
import { formatDate } from '@/lib/format'
import { CHANNELS, channelName, vapidKeys } from '@/lib/notifications'
import { getPayloadClient } from '@/lib/payload'

import { getAudience } from '../audience'
import { CodeSample, ShowcaseSection, WiringNotes } from '../ShowcaseSection'

const linkClass = 'font-semibold text-clay underline-offset-4 hover:underline'

const SNIPPET = `import { notifyMember } from '@/lib/notifications'

await notifyMember(payload, booking.member, {
  title: 'Booking confirmed',
  channel: 'bookings',
  message: 'See you at Wheel Throwing on Saturday.',
})`

/** Showcase for @xtr-dev/payload-notifications: the latest studio broadcasts, live. */
export const NotificationsShowcase = async () => {
  const [payload, { audience }] = await Promise.all([getPayloadClient(), getAudience()])
  // Broadcasts only: personal notifications never leave the member's own inbox.
  const { docs: broadcasts } = await payload.find({
    collection: 'notifications',
    where: { audience: { equals: 'broadcast' } },
    sort: '-createdAt',
    depth: 0,
    limit: 2,
    overrideAccess: true,
  })
  const pushOn = Boolean(vapidKeys())

  return (
    <ShowcaseSection
      id="notifications"
      title="The member inbox"
      summary="Each member has an inbox on their My studio page for booking updates, class reminders and studio news. A bell in the site header shows how many notifications are unread."
      audience={
        audience === 'visitor' ? (
          <>
            The inbox is for signed-in members.{' '}
            <Link href="/login?next=%2Faccount" className={linkClass}>
              Sign in as Mara Visser
            </Link>{' '}
            (mara@kiln.test) to see hers, with personal notifications and an unread count in the
            header.
          </>
        ) : audience === 'viewer' ? (
          <>
            This account has no inbox. The seeded{' '}
            <Link href="/admin/collections/notifications" className={linkClass}>
              notifications
            </Link>{' '}
            are in the admin panel.
          </>
        ) : (
          <>
            Your inbox is in{' '}
            <Link href="/account#notifications" className={linkClass}>
              My studio
            </Link>
            , and the bell in the header counts what you have not read.
          </>
        )
      }
      tryIt={[
        ['My studio inbox', '/account#notifications'],
        ['Channel and push settings', '/account#settings'],
      ]}
      tone="paper"
      wiring={
        <>
          <CodeSample caption="Site code notifies a member with one call:" code={SNIPPET} />
          <WiringNotes
            notes={[
              'A personal notification goes to one member, such as “Booking confirmed” when their booking is paid. A broadcast goes to every member, such as “Kiln firing schedule changed”.',
              'Staff write messages as rich text in the admin panel.',
              <>
                A broadcast is one notification shown to every member, so the plugin keeps its read
                state per member in <code className="font-mono">notification-reads</code> and
                answers <code className="font-mono">isRead</code> for whoever is asking.
              </>,
              <>
                The inbox marks notifications read and unread through the plugin’s{' '}
                <code className="font-mono">POST</code>/<code className="font-mono">DELETE</code>{' '}
                <code className="font-mono">/api/notifications/:id/read</code> endpoint.
              </>,
              'A member can turn off the Class reminders and Studio news channels in My studio or over REST. The choice is stored in the plugin’s channel subscriptions.',
              'When the server has VAPID keys, members can also get notifications as web push, through the plugin’s service worker.',
            ]}
          />
        </>
      }
    >
      <div className="space-y-4">
        <Card as="section" className="p-6" aria-labelledby="notifications-demo-heading">
          <h3 id="notifications-demo-heading" className="text-2xl text-ink">
            Latest studio broadcasts
          </h3>
          {broadcasts.length === 0 ? (
            <p className="mt-3 text-ink-soft">
              No broadcasts yet. Run <code className="font-mono">pnpm seed</code> for demo data.
            </p>
          ) : (
            <ul className="mt-3 divide-y divide-line" data-testid="showcase-broadcasts">
              {broadcasts.map((n) => (
                <li key={n.id} className="py-4 last:pb-0">
                  <p className="flex flex-wrap items-center gap-2 text-sm text-ink-soft">
                    <Badge>{channelName(n.channel)}</Badge>
                    <time dateTime={n.createdAt}>{formatDate(n.createdAt)}</time>
                  </p>
                  <p className="mt-2 font-semibold text-ink">{n.title}</p>
                  <RichText data={n.message} className="prose-kiln mt-2 text-base" />
                </li>
              ))}
            </ul>
          )}
        </Card>

        <div className="grid gap-4 sm:grid-cols-2">
          <Card className="p-5">
            <p className="font-semibold text-ink">Channels</p>
            <ul className="mt-2 space-y-1 text-sm text-ink-soft">
              {CHANNELS.map((c) => (
                <li key={c.id}>
                  <span className="font-semibold text-ink">{c.name}</span>
                  {c.optional ? '' : ' (always on)'}
                </li>
              ))}
            </ul>
          </Card>
          <Card className="p-5">
            <p className="font-semibold text-ink">Web push on this server</p>
            <p className="mt-2 text-sm text-ink-soft" data-testid="showcase-push-status">
              {pushOn
                ? 'On: members can subscribe their devices in My studio → Settings.'
                : 'Off: no VAPID keys are set, so the plugin registers no push endpoints and the inbox works on its own.'}
            </p>
          </Card>
        </div>
      </div>
    </ShowcaseSection>
  )
}
