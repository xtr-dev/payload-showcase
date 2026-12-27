import { getFeatureFlag } from '@xtr-dev/payload-feature-flags/rsc'
import Link from 'next/link'
import type { Payload } from 'payload'

import { FlagDebugPanel } from '@/components/flags/FlagDebugPanel'
import { Card } from '@/components/ui'
import { getCurrentUser } from '@/lib/auth'
import { evaluateFlag, getExperimentResults } from '@/lib/experiments'
import { getPreviewVariant, getVariant, getVisitorId, isEnabled } from '@/lib/flags'
import { getPayloadClient } from '@/lib/payload'
import { SEED_USERS } from '@/seed/data'

import { getAudience } from '../audience'
import { ShowcaseSection, WiringNotes } from '../ShowcaseSection'

const FLAGS = [
  'home-hero',
  'gift-cards',
  'new-booking-flow',
  'shop',
  'shop-free-shipping-banner',
] as const

/**
 * Says which of the two demo members gets the new booking form, so a visitor knows which login
 * shows which form. Worked out from the flag and the members' ids as they are in this database,
 * because an admin can change the rollout and a database kept from an older version has other
 * ids than a fresh seed. Null when a demo member is gone.
 */
const demoMembersInRollout = async (payload: Payload): Promise<string | null> => {
  // Mara and Jonas, the two members the seed gives bookings; the third demo member is there
  // for the memberships and has no booking to compare forms with.
  const pair = SEED_USERS.members.slice(0, 2)
  const { docs } = await payload.find({
    collection: 'users',
    where: { email: { in: pair.map((member) => member.email) } },
    depth: 0,
    limit: pair.length,
  })
  if (docs.length !== pair.length) return null
  const members = await Promise.all(
    docs.map(async (member) => ({
      name: member.name,
      inRollout: await evaluateFlag(payload, 'new-booking-flow', member.id),
    })),
  )
  const names = (inRollout: boolean) =>
    members.filter((member) => member.inRollout === inRollout).map((member) => member.name)
  const [newForm, oldForm] = [names(true), names(false)]
  if (oldForm.length === 0) return 'Both demo members get the new booking form right now.'
  if (newForm.length === 0) return 'Both demo members get the old booking form right now.'
  return `Of the two demo members, ${newForm[0]} gets the new booking form and ${oldForm[0]} the old one.`
}

const linkClass = 'font-semibold text-clay underline-offset-4 hover:underline'

const percent = (rate: number | null) => (rate === null ? 'n/a' : `${(rate * 100).toFixed(1)}%`)

/** Showcase for @xtr-dev/payload-feature-flags: your assignments, the flags and the A/B results. */
export const FeatureFlagsShowcase = async () => {
  const [payload, user, visitorId, { audience, adminLogin }] = await Promise.all([
    getPayloadClient(),
    getCurrentUser(),
    getVisitorId(),
    getAudience(),
  ])
  const [heroVariant, heroPreview, giftCards, newBookingFlow, results, flags, demoMembers] =
    await Promise.all([
      getVariant('home-hero', { userId: user?.id }),
      getPreviewVariant('home-hero'),
      isEnabled('gift-cards'),
      isEnabled('new-booking-flow', { userId: user?.id }),
      getExperimentResults(payload, 'home-hero'),
      Promise.all(FLAGS.map((name) => getFeatureFlag(name, payload))),
      demoMembersInRollout(payload),
    ])
  const heroSubject = visitorId ?? user?.id
  const rolloutSubject = user?.id ?? visitorId
  const dashboard = (
    <Link href="/admin/feature-flags-overview" className={linkClass}>
      feature flags dashboard
    </Link>
  )

  return (
    <ShowcaseSection
      id="feature-flags"
      title="What the feature flags decide"
      summary="Feature flags decide which homepage hero a visitor sees, who gets the new booking flow, and whether the gift cards page and the shop are shown at all."
      audience={
        audience === 'admin' ? (
          <>
            Switch flags on and off in the plugin’s {dashboard}, or edit them under{' '}
            <Link href="/admin/collections/feature-flags" className={linkClass}>
              Experiments → Feature Flags
            </Link>
            .
          </>
        ) : audience === 'viewer' ? (
          <>Only an admin can switch flags. This account can look at the plugin’s {dashboard}.</>
        ) : adminLogin ? (
          <>
            Only an admin can switch flags: sign in as admin@kiln.test and open the plugin’s{' '}
            {dashboard}.
          </>
        ) : (
          <>
            Only an admin can switch flags. The read-only viewer login opens the plugin’s{' '}
            {dashboard}.
          </>
        )
      }
      tryIt={[
        ['Homepage', '/'],
        ['Gift cards', '/gift-cards'],
        ['Booking', '/workshops'],
        ['Shop', '/shop'],
        ['Admin dashboard', '/admin/feature-flags-overview'],
      ]}
      tone="bisque"
      wiring={
        <WiringNotes
          notes={[
            'The homepage hero is an A/B test with weighted variants. A visitor keeps their variant through a cookie, and the site records exposures and conversions.',
            'An on/off flag gates the gift cards page: when it is off, the page and its menu link both disappear. The shop and its free-shipping banner have flags of the same kind.',
            'The new booking flow is a percentage rollout. Members are bucketed by user id, so each keeps the same flow on every device.',
            'Server components read flags with the plugin’s React Server Components (RSC) helpers and its opt-in cross-request cache. The “Your flags” panel also asks the plugin’s client hooks and shows both answers.',
            'Visitors cannot read the flags collection. The client hooks call the plugin’s public evaluate endpoint instead.',
          ]}
        />
      }
    >
      <div className="space-y-4">
        <FlagDebugPanel
          key={`${visitorId}-${user?.id}`}
          visitorId={visitorId ?? null}
          rolloutSubject={user ? 'member' : 'visitor'}
          server={{ heroVariant, heroPreview: heroPreview !== null, giftCards, newBookingFlow }}
          keys={{
            hero: heroSubject === undefined ? '' : String(heroSubject),
            rollout: rolloutSubject === undefined ? '' : String(rolloutSubject),
          }}
        />

        <Card as="section" aria-labelledby="hero-results-heading" className="p-6">
          <h3 id="hero-results-heading" className="text-2xl text-ink">
            Homepage hero results
          </h3>
          <p className="mt-1 text-sm text-ink-soft">
            Real visits to this site. An exposure is a visitor seeing a variant; a conversion is
            that visitor clicking the hero’s booking button. Each visitor counts once.
          </p>
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-left text-sm" data-testid="hero-results">
              <thead className="text-ink-soft">
                <tr className="border-b border-line">
                  <th scope="col" className="py-2 pr-3 font-semibold">
                    Variant
                  </th>
                  <th scope="col" className="py-2 pr-3 font-semibold">
                    Traffic
                  </th>
                  <th scope="col" className="py-2 pr-3 font-semibold">
                    Exposures
                  </th>
                  <th scope="col" className="py-2 pr-3 font-semibold">
                    Conversions
                  </th>
                  <th scope="col" className="py-2 font-semibold">
                    Rate
                  </th>
                </tr>
              </thead>
              <tbody>
                {results.map((r) => (
                  <tr key={r.variant} className="border-b border-line/60">
                    <th scope="row" className="py-2 pr-3 font-mono font-semibold text-ink">
                      {r.variant}
                    </th>
                    <td className="py-2 pr-3">{r.weight}%</td>
                    <td className="py-2 pr-3" data-testid={`exposures-${r.variant}`}>
                      {r.exposures}
                    </td>
                    <td className="py-2 pr-3" data-testid={`conversions-${r.variant}`}>
                      {r.conversions}
                    </td>
                    <td className="py-2">{percent(r.rate)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-3 text-sm text-ink-soft" data-testid="hero-results-admin">
            The admin panel says what a test shows so far and charts each variant’s conversion rate
            day by day, under{' '}
            <Link href="/admin/experiment-results" className={linkClass}>
              Experiment results
            </Link>
            . It has generated demo history for this test and for three made-up ones, and the
            read-only viewer login can open it.
          </p>
        </Card>

        <Card as="section" aria-labelledby="flag-list-heading" className="p-6">
          <h3 id="flag-list-heading" className="text-2xl text-ink">
            The flags right now
          </h3>
          <ul className="mt-3 divide-y divide-line/60" data-testid="flag-list">
            {FLAGS.map((name, i) => {
              const flag = flags[i]
              return (
                <li
                  key={name}
                  className="flex flex-wrap items-baseline justify-between gap-x-3 py-2"
                >
                  <code className="font-mono text-sm font-semibold text-ink">{name}</code>
                  <span className="text-sm text-ink-soft">
                    {!flag
                      ? 'missing'
                      : !flag.enabled
                        ? 'off'
                        : flag.variants?.length
                          ? flag.variants.map((v) => `${v.name} ${v.weight}%`).join(' / ')
                          : `on for ${flag.rolloutPercentage ?? 100}%`}
                  </span>
                </li>
              )
            })}
          </ul>
          {demoMembers && (
            <p className="mt-3 text-sm text-ink-soft" data-testid="rollout-demo-members">
              {demoMembers} Sign in as either and book a workshop to see their form.
            </p>
          )}
        </Card>
      </div>
    </ShowcaseSection>
  )
}
