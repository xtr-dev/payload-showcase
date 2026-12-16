import { renderTemplate } from '@xtr-dev/payload-mailing'
import Link from 'next/link'
import type { Where } from 'payload'

import { Alert, Card } from '@/components/ui'
import { buildEmailSrcDoc, EMAIL_PREVIEW_SANDBOX } from '@/lib/emailPreview'
import { TEMPLATES } from '@/lib/mailing'
import { isMailCaptured, MAIL_OUTBOX_SLUG } from '@/lib/mailOutbox'
import { getPayloadClient } from '@/lib/payload'

import { getAudience } from '../audience'
import { CodeSample, ShowcaseSection, WiringNotes } from '../ShowcaseSection'

const linkClass = 'font-semibold text-clay underline-offset-4 hover:underline'

const SNIPPET = `// src/lib/mailing.ts
await sendEmail<Email>(payload, {
  template: { slug: 'booking-confirmation', variables },
  data: { to: [member.email], priority: 1, booking: booking.id },
  queue: 'mail-priority',
})`

/** Renders the booking confirmation from its admin-edited template, with its sample variables. */
const loadPreview = async () => {
  const payload = await getPayloadClient()
  const { docs } = await payload.find({
    collection: 'email-templates',
    where: { slug: { equals: TEMPLATES.bookingConfirmation } },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  const template = docs[0]
  if (!template) return null
  const variables = (template.sampleVariables ?? {}) as Record<string, unknown>
  const rendered = await renderTemplate(payload, template.slug, variables)

  const count = (where: Where) =>
    payload.count({ collection: 'emails', where, overrideAccess: true }).then((r) => r.totalDocs)
  const [sent, scheduled, captured] = await Promise.all([
    count({ status: { equals: 'sent' } }),
    count({
      status: { equals: 'pending' },
      scheduledAt: { greater_than: new Date().toISOString() },
    }),
    payload.count({ collection: MAIL_OUTBOX_SLUG, overrideAccess: true }).then((r) => r.totalDocs),
  ])
  return { rendered, stats: { sent, scheduled, captured } }
}

/** Showcase for @xtr-dev/payload-mailing: a template rendered live and the mail counters. */
export const MailingShowcase = async () => {
  const [preview, { audience }] = await Promise.all([loadPreview(), getAudience()])
  const captured = isMailCaptured()
  return (
    <ShowcaseSection
      id="mailing"
      title="The emails the studio sends"
      summary={
        <>
          Every email the site sends is a template that staff edit in the admin panel. Payload’s job
          queue delivers it, straight away or at a scheduled time.
          {captured &&
            ' No SMTP host is set on this server, so no email leaves it and every message is captured for the demo mailbox.'}
        </>
      }
      audience={
        !captured ? undefined : audience === 'visitor' ? (
          <>
            The demo mailbox shows a member the mail addressed to them.{' '}
            <Link href="/login?next=%2Fmailbox" className={linkClass}>
              Sign in
            </Link>{' '}
            to read yours.
          </>
        ) : audience === 'member' ? (
          <>
            Book a workshop or subscribe to the newsletter in My studio, then read what was sent in
            the{' '}
            <Link href="/mailbox" className={linkClass}>
              demo mailbox
            </Link>
            .
          </>
        ) : audience === 'admin' ? (
          <>
            As an admin you read every captured email in the{' '}
            <Link href="/mailbox" className={linkClass}>
              demo mailbox
            </Link>
            .
          </>
        ) : (
          <>
            This account receives no mail. The seeded emails and the templates are in the admin
            panel.
          </>
        )
      }
      tryIt={[
        ['My studio settings', '/account#settings'],
        ...(captured ? ([['Demo mailbox', '/mailbox']] as Array<[string, string]>) : []),
        ['Email templates (admin)', '/admin/collections/email-templates'],
      ]}
      tone="bisque"
      wiring={
        <>
          <CodeSample
            caption="A paid booking sends its confirmation with the plugin’s sendEmail, on a priority queue:"
            code={SNIPPET}
          />
          <WiringNotes
            notes={[
              'Seven templates: booking confirmation, class reminder, welcome email, newsletter, newsletter confirmation, shop order confirmation and order shipped.',
              'The templates are written in Liquid, with variables, filters and conditionals, and share one Kiln & Co. layout.',
              'Staff edit a template as rich text in the admin panel and see a live preview filled with sample variables.',
              'The code declares the variables it sends to each template. A send that misses one is refused, and the template editor warns when a template uses a variable the code does not send.',
              'A class reminder is scheduled for 24 hours before the session. The seed schedules one newsletter for the 1st of next month.',
              'The newsletter confirmation skips the job queue and is sent at once, with processImmediately.',
              'The link in a shop order email contains a secret that opens the order. It is a send-time variable: the email is stored with a placeholder in its place, and the plugin asks the site for the secret each time it sends the message, so staff who read the emails collection never see it.',
            ]}
          />
        </>
      }
    >
      {preview ? (
        <div className="space-y-4">
          <Card as="section" className="overflow-hidden" aria-labelledby="mailing-demo-heading">
            <div className="border-b border-line/70 px-5 py-3">
              <h3 id="mailing-demo-heading" className="text-2xl text-ink">
                A template, rendered now
              </h3>
              <p className="mt-1 text-sm text-ink-soft">
                The <code className="font-mono">booking-confirmation</code> template with its sample
                variables. Subject:{' '}
                <span className="font-semibold text-ink">{preview.rendered.subject}</span>
              </p>
            </div>
            {/* Sandboxed like the demo mailbox's frame: a link opens a new tab, not in the frame. */}
            <iframe
              title="Booking confirmation email preview"
              sandbox={EMAIL_PREVIEW_SANDBOX}
              srcDoc={buildEmailSrcDoc(preview.rendered.html)}
              className="h-[420px] w-full bg-paper"
            />
            <p className="border-t border-line/70 px-5 py-3 text-sm text-ink-soft">
              Links in the email open in a new tab.
            </p>
          </Card>

          <dl className="grid grid-cols-3 gap-3">
            {(
              [
                ['Sent', preview.stats.sent],
                ['Scheduled', preview.stats.scheduled],
                ['Captured', preview.stats.captured],
              ] as const
            ).map(([label, value]) => (
              <Card key={label} tone="paper" className="p-4 text-center">
                <dt className="text-sm font-semibold text-ink-soft">{label}</dt>
                <dd className="font-display text-3xl text-ink">{value}</dd>
              </Card>
            ))}
          </dl>
        </div>
      ) : (
        <Alert tone="info" title="No templates yet">
          Run <code className="font-mono">pnpm seed</code> to create the email templates.
        </Alert>
      )}
    </ShowcaseSection>
  )
}
