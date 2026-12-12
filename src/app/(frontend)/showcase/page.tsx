import type { Metadata } from 'next'

import { Container } from '@/components/ui'

import { AutomationShowcase } from './sections/Automation'
import { BillingShowcase } from './sections/Billing'
import { EcommerceShowcase } from './sections/Ecommerce'
import { FeatureFlagsShowcase } from './sections/FeatureFlags'
import { MailingShowcase } from './sections/Mailing'
import { NotificationsShowcase } from './sections/Notifications'

export const metadata: Metadata = {
  title: 'Plugin showcase',
  description: 'What each xtr-dev Payload CMS plugin does on the Kiln & Co. demo site.',
}

const SECTIONS = [
  { id: 'billing', label: 'Billing', Component: BillingShowcase },
  { id: 'mailing', label: 'Mailing', Component: MailingShowcase },
  { id: 'notifications', label: 'Notifications', Component: NotificationsShowcase },
  { id: 'feature-flags', label: 'Feature flags', Component: FeatureFlagsShowcase },
  { id: 'automation', label: 'Automation', Component: AutomationShowcase },
  { id: 'ecommerce', label: 'Shop', Component: EcommerceShowcase },
]

export default function ShowcasePage() {
  return (
    <>
      <section className="grain bg-ink text-paper">
        <Container className="py-16 lg:py-24">
          <p className="text-sm font-semibold tracking-[0.14em] text-ochre uppercase">
            Plugin showcase
          </p>
          <h1 className="mt-3 max-w-3xl text-4xl leading-[1.05] sm:text-5xl lg:text-6xl">
            What six Payload plugins do on this site
          </h1>
          <p className="mt-6 max-w-2xl text-lg text-paper/80">
            Kiln &amp; Co. is a fictional pottery studio. Its workshops, sessions and bookings are
            ordinary Payload CMS collections. Payments, email, notifications, feature flags,
            workflows and the shop each come from an open-source xtr-dev plugin. This page has a
            section for each plugin: what it does here and where to see it.
          </p>
          <nav aria-label="Plugins" className="mt-10">
            <ul className="flex flex-wrap gap-2">
              {SECTIONS.map((s) => (
                <li key={s.id}>
                  <a
                    href={`#${s.id}`}
                    className="inline-flex h-10 items-center rounded-pill border border-paper/30 px-4 text-sm font-semibold hover:bg-paper hover:text-ink"
                  >
                    {s.label}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
        </Container>
      </section>
      {SECTIONS.map(({ id, Component }) => (
        <Component key={id} />
      ))}
    </>
  )
}
