import { expect, type Page, test } from '@playwright/test'

import { plainURL, signIn, USERS } from '../helpers/e2e'

/**
 * The read-only viewer in the browser: the admin panel's screens open for it without an error,
 * nothing in them can be saved, and the site refuses what it tries there. The rules themselves
 * are covered in tests/int/viewer*.int.spec.ts.
 */

const READ_ONLY = 'This demo account is read-only'

/** The id of the first document of a collection that the signed-in viewer can read. */
const firstId = async (page: Page, slug: string): Promise<number> => {
  const res = await page.request.get(`/api/${slug}?limit=1&depth=0`)
  expect(res.status(), slug).toBe(200)
  const { docs } = (await res.json()) as { docs: Array<{ id: number }> }
  expect(docs.length, `${slug} has a document for the viewer`).toBe(1)
  return docs[0].id
}

test.describe('the viewer in the admin panel', () => {
  test.beforeEach(async ({ page }) => {
    await signIn(page, USERS.viewer, '/admin')
  })

  test('opens every plugin’s screens without an error and with nothing to save', async ({
    page,
  }) => {
    test.slow()
    const screens: Array<[path: string, heading: string | RegExp]> = [
      // automation: the workflow builder and the run history
      ['/admin/collections/workflows', 'Workflows'],
      [`/admin/collections/workflows/${await firstId(page, 'workflows')}`, /.+/],
      ['/admin/collections/workflow-runs', 'Workflow Runs'],
      [`/admin/collections/workflow-runs/${await firstId(page, 'workflow-runs')}`, /.+/],
      ['/admin/collections/automation-triggers', 'Automation Triggers'],
      // feature flags
      ['/admin/collections/feature-flags', 'Feature Flags'],
      [`/admin/collections/feature-flags/${await firstId(page, 'feature-flags')}`, /.+/],
      ['/admin/collections/experiment-events', 'Experiment events'],
      ['/admin/experiment-results', 'Experiment results'],
      // mailing: templates, emails and the outbox
      ['/admin/collections/email-templates', 'Email Templates'],
      ['/admin/collections/emails', 'Emails'],
      [`/admin/collections/emails/${await firstId(page, 'emails')}`, /.+/],
      ['/admin/collections/mail-outbox', 'Dev outbox'],
      [`/admin/collections/mail-outbox/${await firstId(page, 'mail-outbox')}`, /.+/],
      // billing
      ['/admin/collections/payments', 'Payments'],
      [`/admin/collections/payments/${await firstId(page, 'payments')}`, /.+/],
      ['/admin/collections/invoices', 'Invoices'],
      ['/admin/collections/refunds', 'Refunds'],
      // The plugin's upgrade steps: the list, and no step pending, so no Run button.
      ['/admin/billing-upgrade-steps', 'Upgrade steps'],
      // notifications
      ['/admin/collections/notifications', 'Notifications'],
      [`/admin/collections/notifications/${await firstId(page, 'notifications')}`, /.+/],
      // ecommerce
      ['/admin/collections/products', 'Products'],
      [`/admin/collections/products/${await firstId(page, 'products')}`, /.+/],
      ['/admin/collections/orders', 'Orders'],
      // the site's own
      ['/admin/collections/users', 'Users'],
      [`/admin/collections/bookings/${await firstId(page, 'bookings')}`, /.+/],
      ['/admin/globals/site-settings', 'Site settings'],
    ]

    const failed: string[] = []
    page.on('response', (response) => {
      if (response.status() >= 400) {
        failed.push(`${response.status()} ${response.request().method()} ${response.url()}`)
      }
    })
    for (const [path, heading] of screens) {
      failed.length = 0
      const response = await page.goto(path)
      expect(response?.status(), path).toBe(200)
      await expect(page.getByRole('heading', { level: 1 }), path).toHaveText(heading)
      await expect(page.getByTestId('read-only-notice'), path).toContainText('Read-only demo')
      await page.waitForLoadState('networkidle')
      await expect(page.locator('[data-sonner-toast]'), path).toHaveCount(0)
      await expect(page.getByText('Unauthorized'), path).toHaveCount(0)
      await expect(
        page.locator('#action-save, #action-save-draft, a[href$="/create"]'),
        path,
      ).toHaveCount(0)
      expect(failed, path).toEqual([])
    }
  })

  test('sees the seeded members and no visitor’s account in the users list', async ({ page }) => {
    await page.goto('/admin/collections/users?limit=100')
    const rows = page.locator('table tbody tr')
    // The admin, the three members, the instructor and the viewer itself.
    await expect(rows).toHaveCount(6)
    await expect(page.locator('table')).toContainText('mara@kiln.test')
    // Other tests register members on this server all the time; none of them is listed.
    await expect(page.locator('table')).not.toContainText('e2e-')
  })

  test('sees the rendered preview of a saved email template', async ({ page }) => {
    const res = await page.request.get(
      '/api/email-templates?where[slug][equals]=booking-confirmation&limit=1&depth=0',
    )
    const { docs } = (await res.json()) as { docs: Array<{ id: number }> }
    const failed: string[] = []
    page.on('response', (response) => {
      // The mailing plugin's "Variables from code" panel asks this endpoint to check the
      // template, and it refuses a user who cannot edit templates. The panel expects that
      // answer and shows the variables without the check, so it is not a failure here.
      const viewerRefusal =
        response.status() === 403 &&
        new URL(response.url()).pathname === '/api/mailing/check-template-variables'
      if (response.status() >= 400 && !viewerRefusal) {
        failed.push(`${response.status()} ${response.url()}`)
      }
    })
    await page.goto(`/admin/collections/email-templates/${docs[0].id}`)
    // The panel lists the variables from code (TEMPLATE_SCHEMAS in src/lib/mailing.ts).
    await expect(page.getByRole('heading', { name: 'Variables from code' })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Preview' })).toBeVisible()
    // The mailing plugin's note for a user who reads templates and cannot edit them.
    await expect(
      page.getByText(
        'You can read templates but not edit them, so this is the saved template with its saved sample variables.',
      ),
    ).toBeVisible()
    // Rendered with the template's saved sample variables.
    await expect(
      page.getByText('Booked: Wheel Throwing for Beginners on Friday 4 December (KC-DEMO42)'),
    ).toBeVisible()
    await expect(page.locator('iframe[title="Email HTML preview"]')).toHaveAttribute(
      'srcdoc',
      /See you at the wheel, Mara/,
    )
    await expect(page.getByText(/Preview failed|do not have access to preview/)).toHaveCount(0)
    await expect(page.locator('[data-sonner-toast]')).toHaveCount(0)
    expect(failed).toEqual([])
  })

  test('shows the feature flag overview with every switch disabled', async ({ page }) => {
    await page.goto('/admin/feature-flags-overview')
    // The site's own bar says that the account is read-only, so the plugin's line for a user
    // who cannot change flags is switched off (`enableReadOnlyNotice` in
    // src/plugins/featureFlags.ts) and the page says it once.
    await expect(page.getByTestId('read-only-notice')).toBeVisible()
    await expect(page.getByText(/cannot change them|Read-Only Access/)).toHaveCount(0)
    const switches = page.locator('table input[type="checkbox"]')
    // One switch per seeded flag (FLAG_SEEDS in src/seed/featureFlags.ts).
    await expect(switches).toHaveCount(8)
    for (const flagSwitch of await switches.all()) await expect(flagSwitch).toBeDisabled()
  })

  test('gets a clear refusal for a save, a delete and a refund sent from its session', async ({
    page,
  }) => {
    const workshop = await firstId(page, 'workshops')
    const booking = await firstId(page, 'bookings')
    await page.goto(`/admin/collections/workshops/${workshop}`)
    await expect(page.locator('#action-save')).toHaveCount(0)
    const title = await page.locator('#field-title').inputValue()
    await expect(page.locator('#field-title')).toBeDisabled()

    const attempts = [
      await page.request.patch(`/api/workshops/${workshop}`, { data: { title: 'Changed' } }),
      await page.request.delete(`/api/workshops/${workshop}`),
      await page.request.post('/api/workshops', { data: { title: 'New' } }),
      await page.request.post(`/api/bookings/${booking}/refund`),
      await page.request.post('/api/globals/site-settings', { data: { siteName: 'Changed' } }),
    ]
    for (const attempt of attempts) {
      expect(attempt.status(), attempt.url()).toBe(403)
      expect(JSON.stringify(await attempt.json()), attempt.url()).toMatch(
        /read-only|not allowed to perform this action/,
      )
    }
    await page.reload()
    await expect(page.locator('#field-title')).toHaveValue(title)
  })
})

test.describe('the viewer on the site', () => {
  test('has a link to the admin panel and no account area', async ({ page }) => {
    await signIn(page, USERS.viewer, '/')
    await page.getByRole('link', { name: 'Admin panel' }).first().click()
    await page.waitForURL(/\/admin$/)
    await page.goto('/account')
    await page.waitForURL(/\/admin$/)
  })

  test('cannot put a product in a cart', async ({ page }) => {
    await signIn(page, USERS.viewer, '/shop/breakfast-bowl')
    await page
      .getByTestId('add-to-cart')
      .getByRole('button', { name: /^Add to cart/ })
      .click()
    await expect(page.getByTestId('add-to-cart')).toContainText(READ_ONLY)
    // The header counts the lines of the visitor's cart in its link.
    await page.reload()
    await expect(page.getByRole('link', { name: /^Cart \(/ })).toHaveCount(0)
  })
})

test.describe('with ADMIN_PASSWORD set', () => {
  // The plain server runs with ADMIN_PASSWORD (see scripts/e2e-plain-server.sh).
  const login = (page: Page, password: string) =>
    page.request.post(plainURL('/api/users/login'), {
      data: { email: USERS.admin.email, password },
    })

  test('the public admin password is refused and the one from the environment works', async ({
    page,
  }) => {
    expect((await login(page, USERS.admin.password)).status()).toBe(401)
    const res = await login(page, 'e2e-private-admin-password')
    expect(res.status()).toBe(200)
    expect(((await res.json()) as { user: { role: string } }).user.role).toBe('admin')
  })
})
