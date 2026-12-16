import type { Metadata } from 'next'

import { Container } from '@/components/ui'

import { getAudience } from './audience'
import { Overview } from './Overview'
import { PLUGINS } from './plugins'
import { AutomationShowcase } from './sections/Automation'
import { BillingShowcase } from './sections/Billing'
import { EcommerceShowcase } from './sections/Ecommerce'
import { FeatureFlagsShowcase } from './sections/FeatureFlags'
import { MailingShowcase } from './sections/Mailing'
import { NotificationsShowcase } from './sections/Notifications'
import { PermissionsShowcase } from './sections/Permissions'

export const metadata: Metadata = {
  title: 'Plugin showcase',
  description: 'What each xtr-dev Payload CMS plugin does on the Kiln & Co. demo site.',
}

export default async function ShowcasePage() {
  const { audience } = await getAudience()
  return (
    <>
      <section className="grain bg-ink text-paper" aria-labelledby="showcase-heading">
        <Container className="py-10 lg:py-12">
          <p className="text-sm font-semibold tracking-[0.14em] text-ochre uppercase">
            Plugin showcase
          </p>
          <h1 id="showcase-heading" className="mt-3 text-4xl leading-[1.05] sm:text-5xl">
            What seven Payload plugins do on this site
          </h1>
          <p className="mt-4 max-w-3xl text-lg text-paper/80">
            Kiln &amp; Co. is a fictional pottery studio. Its workshops and bookings are ordinary
            Payload CMS collections, and seven open-source xtr-dev plugins add the rest. Each one
            has a live demo on this page.
          </p>
          <h2 className="sr-only">The seven plugins</h2>
          <div className="mt-8">
            <Overview audience={audience} />
          </div>
        </Container>
      </section>
      {/* Stays at the top of the window while the sections scroll under it. Seven links do not fit
          a phone's width, so the list scrolls sideways inside the bar instead of widening the
          page. globals.css keeps anchor targets clear of the bar. */}
      <nav
        id="showcase-nav"
        aria-label="Plugin sections"
        className="sticky top-0 z-10 border-b border-line bg-paper/95 backdrop-blur"
      >
        <Container>
          <ul className="-mx-2 flex overflow-x-auto">
            {PLUGINS.map((plugin) => (
              <li key={plugin.id} className="shrink-0">
                <a
                  href={`#${plugin.id}`}
                  className="flex h-12 items-center px-3 text-sm font-semibold whitespace-nowrap text-ink-soft underline-offset-4 hover:text-clay hover:underline focus-visible:outline-offset-[-4px]"
                >
                  {plugin.label}
                </a>
              </li>
            ))}
          </ul>
        </Container>
      </nav>
      <BillingShowcase />
      <MailingShowcase />
      <NotificationsShowcase />
      <FeatureFlagsShowcase />
      <AutomationShowcase />
      <EcommerceShowcase />
      <PermissionsShowcase />
    </>
  )
}
