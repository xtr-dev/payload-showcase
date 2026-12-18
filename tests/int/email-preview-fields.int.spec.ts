import { describe, expect, it } from 'vitest'

import { MAIL_OUTBOX_SLUG } from '@/lib/mailOutbox'

/**
 * Two previews are shown on purpose. The plugin's Emails collection uses the plugin's own preview
 * (emailPreviewField), so the demo shows that feature. The Dev outbox keeps the showcase's
 * preview, which has a desktop and phone width toggle and opens links in a new tab.
 */
describe('email previews in the admin panel', () => {
  const componentOf = async (slug: string, name: string): Promise<unknown> => {
    const { default: configPromise } = await import('@/payload.config')
    const config = await configPromise
    const collection = config.collections.find((c) => c.slug === slug)
    const field = collection?.fields.find((f) => 'name' in f && f.name === name)
    return field?.admin?.components && 'Field' in field.admin.components
      ? field.admin.components.Field
      : undefined
  }

  it("shows the plugin's preview on the Emails collection", async () => {
    expect(await componentOf('emails', 'htmlPreview')).toBe(
      '@xtr-dev/payload-mailing/client#EmailPreview',
    )
  })

  it("keeps the showcase's own preview on the Dev outbox", async () => {
    expect(await componentOf(MAIL_OUTBOX_SLUG, 'preview')).toBe(
      '@/components/admin/EmailPreview#EmailPreview',
    )
  })
})
