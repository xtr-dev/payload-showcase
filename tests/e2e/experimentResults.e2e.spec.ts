import { expect, type Page, test } from '@playwright/test'

import { signIn, signInToAdmin, USERS } from '../helpers/e2e'

/**
 * The experiment results view of the admin panel (/admin/experiment-results) in the browser. The
 * counting, the statistics and the access rule are covered in
 * tests/int/experiment-{results,stats}.int.spec.ts; these tests check that the page shows them.
 *
 * The seed generates the same history for four experiments every time
 * (src/seed/experimentEvents.ts). The viewer sees exactly those numbers. The admin also sees
 * what the other tests of this run add by visiting the homepage.
 */

const SEEDED = { a: { visitors: 1062, conversions: 91 }, b: { visitors: 701, conversions: 97 } }

const number = async (page: Page, testId: string): Promise<number> =>
  Number((await page.getByTestId(testId).innerText()).replace(/,/g, ''))

const formatted = (value: number): string => value.toLocaleString('en-GB')

test.describe('experiment results', () => {
  test('the viewer first reads what the homepage experiment shows, then the numbers behind it', async ({
    page,
  }) => {
    await signIn(page, USERS.viewer, '/admin')
    await page.goto('/admin/experiment-results')
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Experiment results')
    await expect(page.getByTestId('results-scope')).toContainText('seeded demo events only')
    await expect(page.getByTestId('read-only-notice')).toBeVisible()

    // The page opens on the whole of the homepage experiment, the first in the list.
    await expect(
      page.getByRole('navigation', { name: 'Period' }).getByRole('link', { name: 'All time' }),
    ).toHaveAttribute('aria-current', 'true')
    const detail = page.getByTestId('experiment-detail')
    await expect(detail.getByRole('heading', { level: 2 })).toHaveText('home-hero')
    await expect(page.getByTestId('experiment-state')).toContainText('Running for 29 days')
    await expect(page.getByTestId('experiment-state')).toContainText('1,763 visitors so far')
    // It runs on the homepage, so it is not marked as demo history.
    await expect(page.getByTestId('demo-history')).toHaveCount(0)

    // The answer comes first: a sentence with the range, no winner.
    const verdict = page.getByTestId('verdict')
    await expect(verdict).toHaveAttribute('data-kind', 'higher')
    await expect(page.getByTestId('verdict-headline')).toHaveText(
      'Variant b converts 5.3 percentage points better than a.',
    )
    await expect(verdict).toContainText('The data puts the gain between 2.3 and 8.4 points.')
    await expect(page.getByTestId('lift')).toHaveText(
      'Measured per visitor, b has 61% more conversions than a (between 23% more and 111% more).',
    )
    await expect(page.getByTestId('comparison-b')).toHaveAttribute('data-kind', 'higher')
    await expect(page.getByTestId('tile-a')).toContainText('8.6%')
    await expect(page.getByTestId('tile-a')).toContainText('7.0% to 10.4%')
    await expect(page.getByTestId('tile-b')).toContainText('13.8%')
    await expect(page.getByTestId('tile-b')).toContainText('97 of 701 visitors converted')
    // The experiment is still running, so the warning about stopping early is in view.
    await expect(page.getByTestId('peeking-caution')).toBeVisible()
    await expect(page.getByText(/winner|significant/i)).toHaveCount(0)
    // The verdict stands above the table of totals.
    const top = async (testId: string) => (await page.getByTestId(testId).boundingBox())!.y
    expect(await top('verdict-headline')).toBeLessThan(await top('experiment-summary'))

    // The main chart: the rate so far of both variants, each with its band.
    const rates = page.getByRole('img', { name: /^Conversion rate so far per variant/ })
    await expect(rates).toBeVisible()
    await expect(rates.locator('polyline')).toHaveCount(2)
    await expect(rates.locator('polygon')).toHaveCount(2)
    await expect(rates).toHaveAttribute(
      'aria-label',
      /Variant b ends at 13\.8%, between 11\.5% and 16\.6%/,
    )
    const traffic = page.getByRole('img', { name: /^New visitors per day/ })
    await expect(traffic).toBeVisible()
    await expect(traffic.locator('polyline')).toHaveCount(2)

    // The totals: one row per variant with the seeded numbers.
    const summary = page.getByTestId('experiment-summary')
    await expect(summary.locator('tbody tr')).toHaveCount(2)
    for (const variant of ['a', 'b'] as const) {
      const { visitors, conversions } = SEEDED[variant]
      await expect(page.getByTestId(`exposures-${variant}`)).toHaveText(formatted(visitors))
      await expect(page.getByTestId(`visitors-${variant}`)).toHaveText(formatted(visitors))
      await expect(page.getByTestId(`conversions-${variant}`)).toHaveText(String(conversions))
    }
    await expect(page.getByTestId('rate-a')).toHaveText('8.6%')
    await expect(page.getByTestId('rate-b')).toHaveText('13.8%')
    await expect(summary.locator('tr[data-variant="a"]')).toContainText('60.0%')
    await expect(summary.locator('tr[data-variant="a"]')).toContainText('60.2%')
    await expect(page.getByTestId('split-check')).toHaveAttribute('data-kind', 'ok')

    // The daily numbers are all on the page, closed until asked for, in a table that is not a
    // scroll box: 28 days of history and today.
    const daily = page.getByTestId('daily-numbers')
    await expect(daily).toBeHidden()
    await page.getByText('Show the daily numbers').click()
    await expect(daily).toBeVisible()
    await expect(daily.locator('tbody tr')).toHaveCount(29)
    await expect(daily.locator('tbody tr').last()).toContainText('today so far')
    expect(
      await daily.evaluate((table) => {
        const box = table.parentElement!
        return box.scrollHeight <= box.clientHeight + 1
      }),
    ).toBe(true)
    for (const variant of ['a', 'b'] as const) {
      await expect(page.getByTestId(`daily-visitors-total-${variant}`)).toHaveText(
        formatted(SEEDED[variant].visitors),
      )
      await expect(page.getByTestId(`daily-conversions-total-${variant}`)).toHaveText(
        String(SEEDED[variant].conversions),
      )
    }

    // How it is counted is closed at the bottom.
    await expect(page.getByText('An exposure is one stored exposure event.')).toBeHidden()
    await page.getByText('How this is counted and what is stored').click()
    await expect(page.getByText('An exposure is one stored exposure event.')).toBeVisible()
    // No single visitor anywhere on the page.
    await expect(page.getByText('demo-visitor-')).toHaveCount(0)
  })

  test('the list of experiments says what each one shows and opens it', async ({ page }) => {
    await signIn(page, USERS.viewer, '/admin')
    await page.goto('/admin/experiment-results')
    const list = page.getByRole('navigation', { name: 'Experiments' })
    // Running experiments first, the one with the most visitors on top.
    await expect(list.getByRole('link')).toHaveText([
      /^home-hero.*Running for 29 days · 1,763 visitors.*b converts 5\.3 points better than a \(2\.3 to 8\.4\)$/,
      /^booking-button-label.*Running for 22 days · 675 visitors.*No difference shown yet: b \+0\.6 points \(−5\.2 to \+6\.4\)$/,
      /^gift-card-amounts.*Running for 5 days · 75 visitors.*Not enough data yet: 36 of 100 visitors$/,
      /^membership-price-table.*Stopped after 14 days · 385 visitors.*Split mismatch: the rates cannot be compared$/,
    ])
    await expect(page.getByTestId('experiment-card-home-hero')).toHaveAttribute(
      'aria-current',
      'true',
    )

    // No difference: the sentence says so, with the range, and nothing is called a lift.
    await page.getByTestId('experiment-card-booking-button-label').click()
    await page.waitForURL(/experiment=booking-button-label/)
    await expect(page.getByTestId('experiment-card-booking-button-label')).toHaveAttribute(
      'aria-current',
      'true',
    )
    await expect(page.getByTestId('verdict')).toHaveAttribute('data-kind', 'inconclusive')
    await expect(page.getByTestId('verdict-headline')).toHaveText(
      'No difference can be shown yet between b and a.',
    )
    await expect(page.getByTestId('verdict')).toContainText(
      'B measured 0.6 points higher, and the data fits anything from 5.2 points lower to 6.4 points higher.',
    )
    await expect(page.getByTestId('lift')).toHaveCount(0)
    await expect(page.getByTestId('peeking-caution')).toBeVisible()
    // No page of the site shows this experiment, and the page says so.
    await expect(page.getByTestId('demo-history')).toHaveText('Demo history only')

    // Too young: the visitors collected so far take the place of the rates.
    await page.getByTestId('experiment-card-gift-card-amounts').click()
    await page.waitForURL(/experiment=gift-card-amounts/)
    await expect(page.getByTestId('verdict')).toHaveAttribute('data-kind', 'insufficient')
    await expect(page.getByTestId('verdict-headline')).toHaveText(
      'Not enough data yet: 36 of 100 visitors in the smaller variant.',
    )
    await expect(page.getByTestId('tile-a')).toContainText('39 of 100 visitors')
    await expect(page.getByTestId('tile-b')).toContainText('36 of 100 visitors')
    await expect(page.getByTestId('peeking-caution')).toHaveCount(0)
    await expect(page.getByTestId('lift')).toHaveCount(0)

    // Split mismatch: the warning leads, and no comparison of rates is made at all.
    await page.getByTestId('experiment-card-membership-price-table').click()
    await page.waitForURL(/experiment=membership-price-table/)
    await expect(page.getByTestId('experiment-state')).toContainText('Stopped after 14 days')
    const verdict = page.getByTestId('verdict')
    await expect(verdict).toHaveAttribute('data-kind', 'mismatch')
    await expect(page.getByTestId('verdict-headline')).toContainText(
      'The split is off, so these rates cannot be compared.',
    )
    await expect(page.getByTestId('split-check')).toHaveAttribute('data-kind', 'mismatch')
    await expect(page.getByTestId('split-check')).toHaveAttribute('role', 'alert')
    await expect(verdict).toContainText(
      'The flag sends 50.0% / 50.0% of the visitors to the variants, and 61.0% / 39.0% were recorded.',
    )
    await expect(page.getByTestId('comparison-b')).toHaveCount(0)
    await expect(page.getByTestId('lift')).toHaveCount(0)
    await expect(verdict).not.toContainText(/better|worse|points/)
    // The tiles give each variant's share of the visitors where the others give a rate.
    await expect(page.getByTestId('tile-a')).toContainText('61.0%')
    await expect(page.getByTestId('tile-b')).toContainText('39.0%')
    await expect(page.getByTestId('tile-b')).not.toContainText('23.3%')
    // The chart beside the warning is the traffic, where the fault shows; the recorded rates
    // follow further down, with a note that they measure nothing.
    const order = async (name: RegExp) => (await page.getByRole('img', { name }).boundingBox())!.y
    expect(await order(/^New visitors per day/)).toBeLessThan(
      await order(/^Conversion rate so far per variant/),
    )
    await expect(
      page.getByText('With a split mismatch they do not measure the variants.'),
    ).toBeVisible()
    // The stopped experiment ends at its last event: 14 days, none of them today.
    await page.getByText('Show the daily numbers').click()
    await expect(page.getByTestId('daily-numbers').locator('tbody tr')).toHaveCount(14)
    await expect(page.getByTestId('daily-numbers')).not.toContainText('today so far')
  })

  test('the period can be changed, and a shorter one counts less', async ({ page }) => {
    await signIn(page, USERS.viewer, '/admin')
    await page.goto('/admin/experiment-results')
    const period = page.getByRole('navigation', { name: 'Period' })

    await period.getByRole('link', { name: 'Last 7 days' }).click()
    await page.waitForURL(/range=7/)
    await expect(period.getByRole('link', { name: 'Last 7 days' })).toHaveAttribute(
      'aria-current',
      'true',
    )
    await expect(page.getByTestId('experiment-state')).toContainText('in the last 7 days')
    await page.getByText('Show the daily numbers').click()
    await expect(page.getByTestId('daily-numbers').locator('tbody tr')).toHaveCount(7)
    const week = await number(page, 'visitors-a')
    expect(week).toBeGreaterThan(100)
    expect(week).toBeLessThan(SEEDED.a.visitors)
    expect(await number(page, 'daily-visitors-total-a')).toBe(week)

    // The 30-day window opens before the first seeded day. The history still starts on its
    // first day there, as it does under "All time": 28 days and today.
    for (const [label, range] of [
      ['Last 30 days', '30'],
      ['All time', 'all'],
    ]) {
      await period.getByRole('link', { name: label }).click()
      await page.waitForURL(new RegExp(`range=${range}`))
      await expect(page.getByTestId('visitors-a')).toHaveText(formatted(SEEDED.a.visitors))
      await page.getByText('Show the daily numbers').click()
      await expect(page.getByTestId('daily-numbers').locator('tbody tr')).toHaveCount(29)
    }
  })

  test('on a phone the page keeps its order and the charts fit the screen', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 })
    await signIn(page, USERS.viewer, '/admin')
    await page.goto('/admin/experiment-results')
    await expect(page.getByTestId('verdict-headline')).toBeVisible()
    // One drawing of each chart is shown, the narrow one, and it does not run off the screen.
    const rates = page.getByRole('img', { name: /^Conversion rate so far per variant/ })
    await expect(rates).toHaveCount(1)
    const box = (await rates.boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(390)
    await expect(rates).toHaveAttribute('viewBox', /^0 0 360 /)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  })

  test('the admin menu scrolls under the menu button, not over it', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 600 })
    await signIn(page, USERS.viewer, '/admin')
    await page.goto('/admin/experiment-results')
    const toggler = page.locator('.template-default__nav-toggler')
    // The menu is closed for a new visitor; open it when it is.
    if (!(await page.locator('[class*="--nav-open"]').count())) await toggler.click()
    const list = page.locator('.nav__scroll')
    await expect(list).toBeVisible()
    // The list is taller than the window, so it scrolls. Scrolled or not, it starts below the
    // button: no link can pass behind it, and no heading is cut off under the demo banner.
    await list.evaluate((element) => (element.scrollTop = 200))
    expect(await list.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
    const buttonBottom = await toggler.evaluate((element) => element.getBoundingClientRect().bottom)
    const listTop = await list.evaluate((element) => element.getBoundingClientRect().top)
    expect(listTop).toBeGreaterThanOrEqual(buttonBottom)
  })

  test('the admin sees the seeded experiment and at least the seeded numbers', async ({ page }) => {
    await signInToAdmin(page)
    await page.goto('/admin/experiment-results?experiment=home-hero')
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Experiment results')
    await expect(page.getByTestId('experiment-summary').locator('tbody tr')).toHaveCount(2)
    await page.getByText('Show the daily numbers').click()
    for (const variant of ['a', 'b'] as const) {
      const visitors = await number(page, `visitors-${variant}`)
      expect(visitors).toBeGreaterThanOrEqual(SEEDED[variant].visitors)
      // Other tests visit the homepage while this one runs, so compare within one page load.
      expect(await number(page, `daily-visitors-total-${variant}`)).toBe(
        await number(page, `visitors-${variant}`),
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
