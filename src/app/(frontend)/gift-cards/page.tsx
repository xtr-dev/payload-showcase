import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'

import { Alert, Container, MediaImage, SectionHeading } from '@/components/ui'
import { isEnabled } from '@/lib/flags'
import { asMedia, formatPrice } from '@/lib/format'
import { getPayloadClient } from '@/lib/payload'

export const metadata: Metadata = { title: 'Gift cards' }

/** Gated by the `gift-cards` feature flag: returns 404 while the flag is off. */
export default async function GiftCardsPage() {
  if (!(await isEnabled('gift-cards'))) notFound()
  const payload = await getPayloadClient()
  const settings = await payload.findGlobal({ slug: 'site-settings', depth: 1 })
  const image = asMedia(settings.pageImages?.giftCards)
  return (
    <Container className="py-14 lg:py-20">
      <div className={image ? 'grid items-center gap-10 lg:grid-cols-[1.6fr_1fr] lg:gap-16' : ''}>
        <SectionHeading
          as="h1"
          eyebrow="Gift cards"
          title="Give someone an evening at the wheel"
          intro="Gift cards can be used for any workshop or membership and are valid for a year."
        />
        {image && (
          <div className="arch mx-auto aspect-square w-full max-w-xs border-[6px] border-white shadow-lift lg:aspect-[4/5]">
            {/* The wrapped gift only sets the mood; the heading already says what the page is. */}
            <MediaImage media={image} decorative priority sizes="(min-width: 400px) 320px, 92vw" />
          </div>
        )}
      </div>
      <ul className="mt-10 grid gap-6 sm:grid-cols-3">
        {[5000, 7500, 15000].map((amount) => (
          <li key={amount} className="rounded-card bg-clay p-8 text-white shadow-card">
            <p className="font-display text-4xl">{formatPrice(amount)}</p>
          </li>
        ))}
      </ul>
      <Alert tone="info" title="Gift cards can’t be bought in this demo" className="mt-10">
        This page is here to show a feature flag. When an admin switches off the{' '}
        <code className="font-mono">gift-cards</code> flag, the page and its link in the menu
        disappear.{' '}
        <Link href="/showcase#feature-flags" className="font-semibold underline underline-offset-4">
          See how the site uses feature flags
        </Link>
      </Alert>
    </Container>
  )
}
