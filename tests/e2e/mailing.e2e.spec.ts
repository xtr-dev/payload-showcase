import { expect, type Page, test } from '@playwright/test'

import { registerMember, signIn, signInToAdmin, USERS } from '../helpers/e2e'

/**
 * End-to-end tests for the @xtr-dev/payload-mailing integration. The e2e server runs without
 * SMTP settings, so all mail lands in the capturing transport and the /mailbox page.
 */
test.describe('Mailing (payload-mailing)', () => {
  test('shows the Mailing showcase section live, with a rendered template', async ({ page }) => {
    await page.goto('/showcase#mailing')
    const section = page.locator('section#mailing')
    await expect(section.getByText('Live', { exact: true })).toBeVisible()
    const preview = section.frameLocator('iframe[title="Booking confirmation email preview"]')
    await expect(preview.getByText('See you at the wheel, Mara')).toBeVisible()
  })

  test('a link in the template on /showcase opens a new tab and the page stays', async ({
    page,
  }) => {
    await page.goto('/showcase#mailing')
    const title = 'Booking confirmation email preview'
    await expectLinkToOpenATab(page, title, 'View your booking in My studio', '**/account')
    await expect(
      page.frameLocator(`iframe[title="${title}"]`).getByText('See you at the wheel, Mara'),
    ).toBeVisible()
    await expect(page.locator('section#mailing')).toContainText(
      'Links in the email open in a new tab.',
    )
  })

  test('a link in a mailbox message opens a new tab and the message stays', async ({ page }) => {
    await signIn(page, USERS.jonas, '/mailbox')
    await page
      .getByRole('list', { name: 'Captured emails' })
      .getByRole('link', { name: /Welcome to Kiln & Co., Jonas/ })
      .click()
    await expect(page.getByRole('heading', { name: 'Welcome to Kiln & Co., Jonas' })).toBeVisible()
    const title = 'Email: Welcome to Kiln & Co., Jonas'
    await expectLinkToOpenATab(page, title, 'Browse workshops', '**/workshops')
    await expect(
      page
        .frameLocator(`iframe[title="${title}"]`)
        .getByRole('heading', { name: 'Welcome to the studio, Jonas' }),
    ).toBeVisible()
    await expect(page.getByText('Links in the email open in a new tab.')).toBeVisible()
  })

  test('a member opts in to the newsletter and finds the confirmation in the mailbox', async ({
    page,
  }) => {
    await registerMember(page, 'Lotte Mailing')

    const setting = page.locator('[data-setting="newsletter"]')
    await expect(setting.getByText('Not subscribed')).toBeVisible()
    // The seed schedules next month's issue, so the setting can announce it.
    await expect(setting.getByText(/The next issue goes out on/)).toBeVisible()
    await setting.getByRole('button', { name: 'Subscribe to the newsletter' }).click()
    await expect(setting.getByText('Subscribed. We sent you a confirmation email.')).toBeVisible()
    await expect(setting.getByText('Subscribed', { exact: true })).toBeVisible()

    await setting.getByRole('link', { name: 'Open your demo mailbox' }).click()
    await page.waitForURL('**/mailbox')
    const inbox = page.getByRole('list', { name: 'Captured emails' })
    await inbox.getByRole('link', { name: /You’re on the list, Lotte/ }).click()
    await expect(page.getByRole('heading', { name: 'You’re on the list, Lotte' })).toBeVisible()
    const email = page.frameLocator('iframe[title^="Email:"]')
    await expect(email.getByText('Thanks, Lotte.')).toBeVisible()
    await expect(email.getByText(/The next issue goes out on/)).toBeVisible()
    // The opt-in also added the member to the scheduled issue.
    await expect(
      page.getByRole('region', { name: 'Scheduled' }).getByText(/^Studio notes for/),
    ).toBeVisible()

    // Opting out again takes the scheduled issue away.
    await page.goto('/account#settings')
    await setting.getByRole('button', { name: 'Unsubscribe' }).click()
    await expect(setting.getByText('Unsubscribed. You won’t get the next issue.')).toBeVisible()
    await page.goto('/mailbox')
    await expect(page.getByRole('region', { name: 'Scheduled' })).toContainText(
      'No scheduled email.',
    )
  })

  test('seeded members find their booking confirmation, and see only their own mail', async ({
    page,
  }) => {
    await signIn(page, USERS.jonas, '/mailbox')
    const inbox = page.getByRole('list', { name: 'Captured emails' })
    await expect(inbox.getByRole('link', { name: /^Booked: / }).first()).toBeVisible()
    await expect(inbox.getByRole('link', { name: /Welcome to Kiln & Co., Jonas/ })).toBeVisible()
    await expect(inbox.getByText(/Mara/)).toHaveCount(0)
  })

  test('an admin sees a stored email rendered on its document in the Emails collection', async ({
    page,
  }) => {
    // The preview is the mailing plugin's own field. Its component reaches the admin panel
    // through the import map, so this fails when the map was not regenerated after an upgrade.
    await signInToAdmin(page)
    const res = await page.request.get(
      `/api/emails?where[subject][equals]=${encodeURIComponent('Welcome to Kiln & Co., Mara')}&depth=0&limit=1`,
    )
    const { docs } = (await res.json()) as { docs: Array<{ id: number }> }
    expect(docs).toHaveLength(1)
    await page.goto(`/admin/collections/emails/${docs[0].id}`)
    const frame = page.locator('iframe[title="Email HTML preview"]')
    await expect(frame).toBeVisible()
    expect(await frame.getAttribute('sandbox')).toBe('')
    await expect(
      page
        .frameLocator('iframe[title="Email HTML preview"]')
        .getByRole('heading', { name: 'Welcome to the studio, Mara' }),
    ).toBeVisible()
  })

  /**
   * The rendered preview on a captured email in the admin panel, for both accounts that can open
   * the panel. The welcome email to Mara is seeded, so the read-only viewer may read it too.
   */
  for (const account of ['admin', 'viewer'] as const) {
    test(`the ${account} sees a captured email rendered in the dev outbox`, async ({ page }) => {
      await signIn(page, USERS[account], '/admin')
      await openSeededWelcomeEmail(page)

      const frame = page.locator('iframe[title="Email preview"]')
      await expect(frame).toBeVisible()
      const sandbox = (await frame.getAttribute('sandbox')) ?? ''
      expect(sandbox.split(' ')).toContain('allow-popups')
      expect(sandbox).not.toContain('allow-scripts')
      expect(sandbox).not.toContain('allow-same-origin')
      expect(await frame.getAttribute('srcdoc')).toContain('<base target="_blank">')

      const email = page.frameLocator('iframe[title="Email preview"]')
      await expect(
        email.getByRole('heading', { name: 'Welcome to the studio, Mara' }),
      ).toBeVisible()
      // The preview stands above the source it renders.
      const previewTop = (await page.getByTestId('email-preview').boundingBox())!.y
      const sourceTop = (await page.locator('.field-type.code-field').first().boundingBox())!.y
      expect(previewTop).toBeLessThan(sourceTop)

      // The phone width narrows the mail, not the field.
      const desktopWidth = (await frame.boundingBox())!.width
      await page.getByRole('button', { name: 'Phone' }).click()
      await expect(page.getByRole('button', { name: 'Phone' })).toHaveAttribute(
        'aria-pressed',
        'true',
      )
      expect((await frame.boundingBox())!.width).toBe(375)
      expect(desktopWidth).toBeGreaterThan(375)
    })
  }

  test('a link in the previewed email opens a new tab and leaves the admin panel where it was', async ({
    page,
  }) => {
    await signIn(page, USERS.admin, '/admin')
    await openSeededWelcomeEmail(page)
    const adminUrl = page.url()

    // The seeded mail links to the site's configured address, which is not this test server's.
    // The link's page is served from here instead, with a script that shows whether the new tab
    // runs scripts, which it would not if it had inherited the preview's sandbox.
    await page.context().route('**/workshops', (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: '<title>before</title><script>document.title = "scripts run"</script>',
      }),
    )
    const email = page.frameLocator('iframe[title="Email preview"]')
    const [tab] = await Promise.all([
      page.waitForEvent('popup'),
      email.getByRole('link', { name: 'Browse workshops' }).click(),
    ])
    await tab.waitForURL('**/workshops')
    await expect(tab).toHaveTitle('scripts run')
    // The new tab has no way back to the admin panel that opened it.
    expect(await tab.evaluate(() => window.opener)).toBeNull()
    expect(page.url()).toBe(adminUrl)
    await expect(email.getByRole('heading', { name: 'Welcome to the studio, Mara' })).toBeVisible()
  })
})

/**
 * Clicks a link in the email shown in the frame with the given title and expects it to open in
 * a new tab, with the page that holds the frame left where it was.
 *
 * The seeded mail links to the site's configured address, which is not this test server's, so
 * the link's page is served from here. Its script shows whether the new tab runs scripts, which
 * it would not if it had inherited the frame's sandbox.
 */
const expectLinkToOpenATab = async (
  page: Page,
  frameTitle: string,
  linkName: string,
  linkUrl: string,
) => {
  const frame = page.locator(`iframe[title="${frameTitle}"]`)
  const sandbox = (await frame.getAttribute('sandbox')) ?? ''
  expect(sandbox.split(' ')).toContain('allow-popups')
  expect(sandbox).not.toContain('allow-scripts')
  expect(sandbox).not.toContain('allow-same-origin')
  const pageUrl = page.url()

  await page.context().route(linkUrl, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<title>before</title><script>document.title = "scripts run"</script>',
    }),
  )
  const [tab] = await Promise.all([
    page.waitForEvent('popup'),
    page
      .frameLocator(`iframe[title="${frameTitle}"]`)
      .getByRole('link', { name: linkName })
      .click(),
  ])
  await tab.waitForURL(linkUrl)
  await expect(tab).toHaveTitle('scripts run')
  // The new tab has no way back to the page that opened it.
  expect(await tab.evaluate(() => window.opener)).toBeNull()
  expect(page.url()).toBe(pageUrl)
  // Nothing was loaded into the frame in place of the email.
  expect(page.frames().filter((f) => f.url().startsWith('http'))).toHaveLength(1)
}

/** Opens the admin document of the seeded welcome email to Mara, as whoever is signed in. */
const openSeededWelcomeEmail = async (page: Page) => {
  const subject = 'Welcome to Kiln & Co., Mara'
  const res = await page.request.get(
    `/api/mail-outbox?where[subject][equals]=${encodeURIComponent(subject)}&depth=0&limit=1`,
  )
  expect(res.status()).toBe(200)
  const { docs } = (await res.json()) as { docs: Array<{ id: number }> }
  expect(docs, subject).toHaveLength(1)
  await page.goto(`/admin/collections/mail-outbox/${docs[0].id}`)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(subject)
}
