import { expect, test } from '@playwright/test'

import { adminApi, createMember, createSession, signIn, signInToAdmin, USERS } from '../helpers/e2e'

/**
 * End-to-end tests for the @xtr-dev/payload-automation integration, against the seeded
 * production build: an admin confirms a booking in the admin panel and the studio log and run
 * history show the run; the kiln alert webhook needs its secret; admins can run the digest; an
 * admin duplicates a workflow in the admin panel and the read-only viewer cannot.
 */

/** The development default from src/seed/automation.ts, unless the server was given its own. */
const WEBHOOK_SECRET = process.env.AUTOMATION_WEBHOOK_SECRET || 'kiln-dev-webhook-secret-change-me'

test.describe('Automation (payload-automation)', () => {
  test('shows the Automation showcase section live with its workflows', async ({ page }) => {
    await page.goto('/showcase#automation')
    const section = page.locator('#automation')
    await expect(section.getByText('Live', { exact: true })).toBeVisible()
    await expect(section.getByTestId('workflow-card')).toHaveCount(7)
    // Each workflow is a closed disclosure. The scheduled one shows when it runs next.
    const schedule = section.getByTestId('workflow-schedule')
    await expect(schedule).toBeHidden()
    await section.getByRole('heading', { name: 'Morning kiln-room report' }).click()
    await expect(schedule).toBeVisible()
    await expect(schedule).toContainText('Next run')
    await expect(section.getByText('cron 0 7 * * * (Europe/Amsterdam)')).toBeVisible()
    // Visitors don't get the manual run button.
    await expect(section.getByRole('button', { name: /studio digest/i })).toHaveCount(0)
  })

  test('an admin confirms a booking and the run shows up in the history', async ({ page }) => {
    await signIn(page, USERS.admin, '/showcase')

    // A booking for a member and in a session that this test creates: the seeded members'
    // bookings (which the billing spec pays) stay untouched, and neither the one-seat-per-member
    // rule nor the session's capacity can refuse the booking when the test runs again. Admins may
    // create bookings through the REST API.
    const member = await createMember(page.request, 'Ada Automation')
    const session = await createSession(page.request, 'mugs-handles')
    const created = await page.request.post('/api/bookings', {
      data: { session, member, status: 'pending' },
    })
    expect(created.status()).toBe(201)
    const bookingId = ((await created.json()) as { doc: { id: number } }).doc.id

    await page.goto(`/admin/collections/bookings/${bookingId}`)
    await page.locator('#field-status .rs__control').click()
    await page.locator('.rs__option', { hasText: 'Paid' }).click()
    await page.locator('#action-save').click()
    await expect(page.getByText(/updated successfully/i)).toBeVisible()

    await page.goto('/showcase/automation')
    const run = page.locator('[data-testid="workflow-run"][data-workflow="booking-confirmed"]')
    await expect(run.first()).toBeVisible()
    await expect(run.first().getByText('Completed')).toBeVisible()
    await expect(run.first().getByText('Send what-to-bring tips · ok')).toBeVisible()
    await expect(run.first().getByText('Write studio log · ok')).toBeVisible()

    await page.goto('/showcase#automation')
    await expect(
      page
        .getByTestId('studio-log')
        .getByText(/^Seat confirmed: /)
        .first(),
    ).toBeVisible()
    await expect(
      page
        .getByTestId('studio-log')
        .getByText(/Confirmation email: queued by mailing\./)
        .first(),
    ).toBeVisible()

    // The full run, with its trigger data and step outputs, is in the admin panel.
    await page.goto('/admin/collections/workflow-runs')
    await expect(page.getByRole('heading', { name: 'Workflow Runs' })).toBeVisible()
  })

  test('the kiln alert webhook needs its secret and logs the alert', async ({ page, request }) => {
    const url = '/api/automation/webhooks/kiln-alert'
    const data = { kiln: 'Big Bertha', temperatureC: 1301 }

    expect((await request.post(url, { data })).status()).toBe(401)
    expect(
      (await request.post(url, { data, headers: { 'X-Webhook-Secret': 'wrong' } })).status(),
    ).toBe(401)

    const ok = await request.post(url, { data, headers: { 'X-Webhook-Secret': WEBHOOK_SECRET } })
    expect(ok.status()).toBe(200)
    expect((await ok.json()).workflows).toEqual([expect.objectContaining({ status: 'triggered' })])

    await page.goto('/showcase#automation')
    const entry = page
      .getByTestId('studio-log')
      .locator('li', { hasText: 'Kiln alert: Big Bertha' })
    await expect(entry.first()).toBeVisible()
    // The HTTP step reached the site's mock pager and its answer made it into the log.
    await expect(entry.first()).toContainText('Paged Ines (kiln technician) (ticket PG-')
  })

  test('an admin runs the studio digest by hand and sees the result', async ({ page }) => {
    await signIn(page, USERS.admin, '/showcase')
    await page.goto('/showcase#automation')
    await page.getByRole('button', { name: 'Run the studio digest now' }).click()
    const result = page.getByTestId('digest-result')
    await expect(result.getByText('Completed')).toBeVisible()
    await expect(result.getByText('Email digest · ok')).toBeVisible()
    await expect(result.getByTestId('digest-emailed')).toHaveText('The digest was emailed to you.')
  })

  test('an admin duplicates a workflow into a disabled copy of its own, and the viewer cannot', async ({
    page,
    playwright,
    baseURL,
  }) => {
    const api = await adminApi(playwright, baseURL)
    type Workflow = {
      id: number
      name: string
      enabled: boolean
      runAs: string
      readOnly: boolean
      triggers: number[]
      steps: { step: number }[]
    }
    const original = (
      (await (
        await api.get('/api/workflows?where[slug][equals]=opening-hours-changed&depth=0')
      ).json()) as { docs: Workflow[] }
    ).docs[0]
    expect(original).toMatchObject({ enabled: true, runAs: 'system', readOnly: true })

    await signInToAdmin(page)
    await page.goto(`/admin/collections/workflows/${original.id}`)
    await page.locator('.doc-controls__popup button').first().click()
    await page.getByRole('button', { name: 'Duplicate' }).click()
    await page.waitForURL(
      (url) =>
        /\/admin\/collections\/workflows\/\d+$/.test(url.pathname) &&
        !url.pathname.endsWith(`/${original.id}`),
    )
    const copyId = Number(new URL(page.url()).pathname.split('/').pop())
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Opening hours changed (copy)')

    const copy = (await (
      await api.get(`/api/workflows/${copyId}?depth=0&draft=true`)
    ).json()) as Workflow
    try {
      // Disabled, so the event that starts the original does not run the copy as well, and
      // never with the full access of `system`, which only the seed gives a workflow.
      expect(copy).toMatchObject({ enabled: false, runAs: 'author', readOnly: false })
      // The copy has step and trigger documents of its own: editing them leaves the seeded
      // workflow as it is.
      expect(copy.triggers).toHaveLength(original.triggers.length)
      expect(copy.steps).toHaveLength(original.steps.length)
      for (const trigger of copy.triggers) expect(original.triggers).not.toContain(trigger)
      const originalSteps = original.steps.map(({ step }) => step)
      for (const { step } of copy.steps) expect(originalSteps).not.toContain(step)

      // The viewer account reads the admin panel and changes nothing, a duplicate included.
      await signIn(page, USERS.viewer, '/admin')
      const refused = await page.request.post(`/api/workflows/${original.id}/duplicate`)
      expect(refused.status()).toBe(403)
    } finally {
      // Remove the copy, then the step and trigger documents only it used, so the tests that
      // list workflows see the seeded ones.
      await api.delete(`/api/workflows/${copyId}`)
      for (const { step } of copy.steps) await api.delete(`/api/automation-steps/${step}`)
      for (const trigger of copy.triggers) await api.delete(`/api/automation-triggers/${trigger}`)
      await api.dispose()
    }
  })
})
