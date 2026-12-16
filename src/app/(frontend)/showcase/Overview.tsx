import { Card } from '@/components/ui'
import { isMailCaptured } from '@/lib/mailOutbox'
import { npmVersionUrl, pluginVersion } from '@/lib/pluginVersions'

import type { Audience } from './audience'
import { docsUrl, type PluginId, PLUGINS, sourceUrl } from './plugins'

const linkClass = 'font-semibold text-clay underline-offset-4 hover:underline'

/**
 * The one thing to try first for each plugin, as [label, href]. It leads to the page of the site
 * where the plugin does its work, or to the demo on this page when that page is not open to
 * this visitor: /mailbox exists only while mail is captured, and the read-only viewer has no
 * studio account, so no inbox.
 */
const tryLink = (id: PluginId, audience: Audience): [label: string, href: string] => {
  switch (id) {
    case 'billing':
      return ['Book a workshop', '/workshops']
    case 'mailing':
      return isMailCaptured()
        ? ['Open the demo mailbox', '/mailbox']
        : ['See a rendered email', '#mailing-demo']
    case 'notifications':
      return audience === 'viewer'
        ? ['See the latest broadcasts', '#notifications-demo']
        : ['Open the member inbox', '/account#notifications']
    case 'feature-flags':
      return ['See your flags', '#feature-flags-demo']
    case 'automation':
      return ['See the workflow runs', '/showcase/automation']
    case 'ecommerce':
      return ['Visit the shop', '/shop']
    case 'permissions':
      return ['Sign in as an instructor', '/login?account=noor%40kiln.test']
  }
}

/**
 * All seven plugins in one screen: a card per plugin with what it does on this site, its installed
 * version, one thing to try, and its docs and source. The plugin's name links to its section
 * further down the page.
 */
export const Overview = ({ audience }: { audience: Audience }) => (
  <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" data-testid="plugin-overview">
    {PLUGINS.map((plugin) => {
      const version = pluginVersion(plugin.pkg)
      const [tryLabel, tryHref] = tryLink(plugin.id, audience)
      return (
        <li key={plugin.id} className="min-w-0" data-plugin-card={plugin.pkg}>
          <Card tone="paper" className="flex h-full flex-col p-4 text-ink sm:p-5">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3">
              <h3 className="text-xl">
                <a
                  href={`#${plugin.id}`}
                  className="underline-offset-4 hover:text-clay hover:underline"
                >
                  {plugin.label}
                </a>
              </h3>
              {version && (
                <a
                  href={npmVersionUrl(plugin.pkg, version)}
                  className="font-mono text-sm text-ink-soft underline-offset-4 hover:text-clay hover:underline"
                  aria-label={`${plugin.pkg} version ${version} on npm`}
                  data-testid="plugin-version"
                >
                  v{version}
                </a>
              )}
            </div>
            <p className="mt-1 flex-1 text-sm text-ink-soft">{plugin.line}</p>
            <p className="mt-3 text-sm">
              <a href={tryHref} className={linkClass} data-testid="overview-try">
                {tryLabel}
              </a>
              {' · '}
              <a href={docsUrl(plugin)} className={linkClass}>
                Docs
              </a>
              {' · '}
              <a href={sourceUrl(plugin)} className={linkClass}>
                Source
              </a>
            </p>
          </Card>
        </li>
      )
    })}
  </ul>
)
