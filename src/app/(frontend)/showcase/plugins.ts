/**
 * The seven plugins the showcase presents, in page order. The overview cards, the section
 * navigation and the frame around each section all read this list, so a plugin has one name, one
 * anchor and one set of links everywhere on the page.
 */
export const PLUGINS = [
  {
    id: 'billing',
    label: 'Billing',
    pkg: '@xtr-dev/payload-billing',
    config: 'src/plugins/billing.ts',
    line: 'Checkout, invoices and refunds for workshop bookings, memberships and shop orders.',
  },
  {
    id: 'mailing',
    label: 'Mailing',
    pkg: '@xtr-dev/payload-mailing',
    config: 'src/plugins/mailing.ts',
    line: 'The studio’s emails, sent from templates through Payload’s job queue, at once or on a schedule.',
  },
  {
    id: 'notifications',
    label: 'Notifications',
    pkg: '@xtr-dev/payload-notifications',
    config: 'src/plugins/notifications.ts',
    line: 'An inbox for each member, an unread count in the site header and optional web push.',
  },
  {
    id: 'feature-flags',
    label: 'Feature flags',
    pkg: '@xtr-dev/payload-feature-flags',
    config: 'src/plugins/featureFlags.ts',
    line: 'An A/B test on the homepage hero, a percentage rollout of the booking flow, and on/off flags for two pages.',
  },
  {
    id: 'automation',
    label: 'Automation',
    pkg: '@xtr-dev/payload-automation',
    config: 'src/plugins/automation.ts',
    line: 'Seven workflows that start when a booking or an order is paid, from a webhook, and on a schedule.',
  },
  {
    id: 'ecommerce',
    label: 'Ecommerce',
    pkg: '@xtr-dev/payload-ecommerce',
    config: 'src/plugins/ecommerce.ts',
    line: 'The studio shop: products with variants and stock, a cart, discount codes, checkout and orders.',
  },
  {
    id: 'permissions',
    label: 'Permissions',
    pkg: '@xtr-dev/payload-permissions',
    config: 'src/plugins/permissions.ts',
    line: 'Roles for studio staff, edited in the admin panel. An instructor reaches the workshops she teaches and their bookings, and no others.',
  },
] as const

export type ShowcasePlugin = (typeof PLUGINS)[number]
export type PluginId = ShowcasePlugin['id']

export const pluginById = (id: PluginId): ShowcasePlugin => PLUGINS.find((p) => p.id === id)!

/** `payload-billing` for `@xtr-dev/payload-billing`: the name of the plugin's GitHub repository. */
const repoName = (plugin: ShowcasePlugin): string => plugin.pkg.replace('@xtr-dev/', '')

/** The plugin's page on the docs site. Its slug there is the package name without `payload-`. */
export const docsUrl = (plugin: ShowcasePlugin): string =>
  `https://plugins.xtr.dev/${repoName(plugin).replace('payload-', '')}/`

/** The plugin's source repository. */
export const sourceUrl = (plugin: ShowcasePlugin): string =>
  `https://github.com/xtr-dev/${repoName(plugin)}`

/** The file in this site's repository that configures the plugin. */
export const configUrl = (plugin: ShowcasePlugin): string =>
  `https://github.com/xtr-dev/payload-showcase/blob/main/${plugin.config}`
