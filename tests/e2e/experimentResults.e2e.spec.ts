import { expect, type Page, test } from '@playwright/test'

import { signIn, signInToAdmin, USERS } from '../helpers/e2e'

/**
 * The experiment results view of the admin panel (/admin/experiment-results) in the browser. The
 * counting, the statistics and the access rule are covered in
 * tests/int/experiment-{results,stats}.int.spec.ts; these tests check that the page shows them.
 *
 * The seed generates the same history for the homepage hero experiment every time: 785 visitors
 * and 78 conversions for variant a, 540 and 69 for variant b. The viewer sees exactly those.
 * The admin also sees what the other tests of this run add by visiting the homepage.
 */

const SEEDED = { a: { visitors: 785, conversions: 78 }, b: { visitors: 540, conversions: 69 } }

const number = async (page: Page, testId: string): Promise<number> =>
  Number((await page.getByTestId(testId).innerText()).replace(/,/g, ''))

test.describe('experiment results', () => {
  test('the viewer sees the seeded experiment, both variants, and totals that add up', async ({
    page,
  }) => {
    await signIn(page, USERS.viewer, '/admin')
    await page.goto('/admin/experiment-results')
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Experiment results')
    const detail = page.getByTestId('experiment-detail')
    await expect(detail.getByRole('heading', { level: 2 })).toContainText('home-hero')
    await expect(detail.getByRole('heading', { level: 2 })).toContainText('running')

    // The summary: one row per variant with the seeded numbers.
    const summary = page.getByTestId('experiment-summary')
    await expect(summary.locator('tbody tr')).toHaveCount(2)
    for (const variant of ['a', 'b'] as const) {
      await expect(page.getByTestId(`exposures-${variant}`)).toHaveText(
        String(SEEDED[variant].visitors),
      )
      await expect(page.getByTestId(`visitors-${variant}`)).toHaveText(
        String(SEEDED[variant].visitors),
      )
      await expect(page.getByTestId(`conversions-${variant}`)).toHaveText(
        String(SEEDED[variant].conversions),
      )
      // The table under each chart ends in the same totals.
      await expect(page.getByTestId(`daily-exposures-total-${variant}`)).toHaveText(
        String(SEEDED[variant].visitors),
      )
      await expect(page.getByTestId(`daily-conversions-total-${variant}`)).toHaveText(
        String(SEEDED[variant].conversions),
      )
    }
    await expect(page.getByTestId('rate-a')).toHaveText('9.9%')
    await expect(page.getByTestId('rate-b')).toHaveText('12.8%')
    await expect(summary.locator('tr[data-variant="a"]')).toContainText('60.0%')
    await expect(summary.locator('tr[data-variant="a"]')).toContainText('59.2%')
    await expect(summary.locator('tr[data-variant="a"]')).toContainText('8.0% to 12.2%')

    // What can be said: a range, no winner.
    const comparison = page.getByTestId('comparison-b')
    await expect(comparison).toHaveAttribute('data-kind', 'inconclusive')
    await expect(comparison).toHaveText(
      'No difference can be shown between b and a. The observed difference is +2.8 points, and the data fits anything from 0.6 points lower to 6.5 points higher.',
    )
    await expect(page.getByTestId('split-check')).toHaveAttribute('data-kind', 'ok')
    await expect(page.getByText(/winner/i)).toHaveCount(0)

    // Two charts, each with a line per variant and a table of 30 days.
    for (const title of ['Exposures per day', 'Conversions per day']) {
      const chart = page.getByRole('img', { name: new RegExp(`^${title}`) })
      await expect(chart).toBeVisible()
      await expect(chart.locator('polyline')).toHaveCount(2)
    }
    await expect(page.getByTestId('daily-exposures').locator('tbody tr')).toHaveCount(30)
    await expect(page.getByTestId('daily-exposures').locator('tbody tr').last()).toContainText(
      'today so far',
    )

    await expect(page.getByTestId('results-scope')).toContainText('seeded demo events only')
    await expect(page.getByTestId('read-only-notice')).toBeVisible()
    // No single visitor anywhere on the page.
    await expect(page.getByText('demo-visitor-')).toHaveCount(0)
  })

  test('the period can be changed, and a shorter one counts less', async ({ page }) => {
    await signIn(page, USERS.viewer, '/admin')
    await page.goto('/admin/experiment-results')
    const period = page.getByRole('navigation', { name: 'Period' })
    await expect(period.getByRole('link', { name: 'Last 30 days' })).toHaveAttribute(
      'aria-current',
      'true',
    )

    await period.getByRole('link', { name: 'Last 7 days' }).click()
    await page.waitForURL(/range=7/)
    await expect(period.getByRole('link', { name: 'Last 7 days' })).toHaveAttribute(
      'aria-current',
      'true',
    )
    await expect(page.getByTestId('daily-exposures').locator('tbody tr')).toHaveCount(7)
    const week = await number(page, 'visitors-a')
    expect(week).toBeGreaterThan(100)
    expect(week).toBeLessThan(SEEDED.a.visitors)
    expect(await number(page, 'daily-exposures-total-a')).toBe(week)

    await period.getByRole('link', { name: 'All time' }).click()
    await page.waitForURL(/range=all/)
    await expect(page.getByTestId('visitors-a')).toHaveText(String(SEEDED.a.visitors))
    // "All time" starts at the first seeded day: 28 days of history and today.
    await expect(page.getByTestId('daily-exposures').locator('tbody tr')).toHaveCount(29)
  })

  test('the admin sees the seeded experiment and at least the seeded numbers', async ({ page }) => {
    await signInToAdmin(page)
    await page.goto('/admin/experiment-results')
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Experiment results')
    await expect(page.getByTestId('experiment-summary').locator('tbody tr')).toHaveCount(2)
    for (const variant of ['a', 'b'] as const) {
      const visitors = await number(page, `visitors-${variant}`)
      expect(visitors).toBeGreaterThanOrEqual(SEEDED[variant].visitors)
      // Other tests visit the homepage while this one runs, so compare within one page load.
      expect(await number(page, `daily-exposures-total-${variant}`)).toBe(
        await number(page, `exposures-${variant}`),
      )
      expect(await number(page, `daily-conversions-total-${variant}`)).toBe(
        await number(page, `conversions-${variant}`),
      )
    }
    await expect(page.getByTestId('results-scope')).toContainText('every stored event')
    await expect(page.getByTestId('read-only-notice')).toHaveCount(0)
  })

  test('the menu links to the view from the Experiments group', async ({ page }) => {
    await signInToAdmin(page)
    await page.goto('/admin/collections/experiment-events')
    const link = page.locator('#nav-experiment-results')
    await expect(link).toHaveText('Experiment results')
    // It sits right after the "Experiment events" link, inside the same group.
    expect(
      await page.evaluate(() => {
        const events = document.getElementById('nav-experiment-events')
        const results = document.getElementById('nav-experiment-results')
        return Boolean(
          events &&
          results &&
          events.parentElement?.contains(results) &&
          events.compareDocumentPosition(results) & Node.DOCUMENT_POSITION_FOLLOWING,
        )
      }),
    ).toBe(true)
    await expect(link).toHaveAttribute('href', '/admin/experiment-results')
  })

  test('a member cannot open the view or its data', async ({ page }) => {
    await signIn(page, USERS.jonas)
    await page.goto('/admin/experiment-results')
    // Payload serves a custom view to anyone, so the view itself sends a member away.
    await page.waitForURL(/\/admin\/unauthorized/)
    await expect(page.getByRole('heading', { name: 'Experiment results' })).toHaveCount(0)
    await expect(page.getByTestId('experiment-detail')).toHaveCount(0)
    await expect(page.getByTestId('experiment-summary')).toHaveCount(0)
    const res = await page.request.get('/api/experiment-events/results?experiment=home-hero')
    expect(res.status()).toBe(403)
  })

  test('a visitor who is not signed in is sent to the login page', async ({ page }) => {
    await page.goto('/admin/experiment-results')
    await page.waitForURL(/\/admin\/login/)
    await expect(page.getByRole('heading', { name: 'Experiment results' })).toHaveCount(0)
    await expect(page.locator('#nav-experiment-events')).toHaveCount(0)
    await expect(page.getByTestId('experiment-summary')).toHaveCount(0)
    const res = await page.request.get('/api/experiment-events/results?experiment=home-hero')
    expect(res.status()).toBe(403)
  })
})
