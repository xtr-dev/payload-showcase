import { expect, test, type Page } from '@playwright/test'

import { registerMember, signIn, USERS } from '../helpers/e2e'

/**
 * End-to-end tests for the studio memberships (@xtr-dev/payload-subscriptions): joining through
 * the billing test provider, free wheel time, cancelling and keeping a membership, paying the
 * open invoice of a failed renewal, and what the read-only viewer sees in the admin panel.
 */

/** Picks a method and scenario on the test provider's checkout page and submits it. */
const payOnTestProvider = async (page: Page, scenario: string) => {
  await expect(page.getByText('Test Payment Checkout')).toBeVisible()
  await page.locator('.method[data-method="ideal"]').click()
  await page.locator(`.scenario[data-scenario="${scenario}"]`).click()
  await page.getByRole('button', { name: 'Process Test Payment' }).click()
}

const membershipCard = (page: Page) => page.getByRole('region', { name: 'Membership' })

test.describe('Memberships (payload-subscriptions)', () => {
  test('a new member joins, books wheel time for free, cancels and keeps the membership', async ({
    page,
  }) => {
    await registerMember(page, 'Wim Wiel')

    // A declined first payment starts no membership.
    await page.goto('/membership/join/open-studio')
    await page.getByRole('button', { name: 'Continue to payment' }).click()
    await page.waitForURL(/\/api\/payload-billing\/test\/payment\/test_pay_/)
    await payOnTestProvider(page, 'declined-payment')
    await page.waitForURL(/\/checkout\/return\?t=[0-9a-f]{32}$/, { timeout: 20_000 })
    await expect(page.getByTestId('checkout-heading')).toHaveText('Your payment didn’t go through')
    await page.goto('/account')
    await expect(membershipCard(page)).toContainText('No plan')

    // Joining again, and paying.
    await page.goto('/membership/join/open-studio')
    await page.getByRole('button', { name: 'Continue to payment' }).click()
    await page.waitForURL(/\/api\/payload-billing\/test\/payment\/test_pay_/)
    await payOnTestProvider(page, 'instant-success')
    await page.waitForURL(/\/checkout\/return\?t=[0-9a-f]{32}$/, { timeout: 20_000 })
    await expect(page.getByTestId('checkout-heading')).toHaveText('Welcome to the studio!')
    await page.goto('/account')
    await expect(membershipCard(page)).toContainText('Active')
    await expect(membershipCard(page)).toContainText('Open Studio')
    await expect(membershipCard(page)).toContainText(/Renews on \d{1,2} \w+ \d{4}\./)

    // Wheel time costs a member nothing: the booking is confirmed without a payment.
    await page.goto('/workshops/open-wheel-time')
    await page
      .getByTestId('session')
      .first()
      .getByRole('link', { name: /^Book / })
      .click()
    await expect(page.getByText('Included in your membership').first()).toBeVisible()
    await page.getByRole('button', { name: /^Reserve seat/ }).click()
    await page.waitForURL(/\/account\?booked=KC-/)
    await expect(page.getByTestId('bookings')).toContainText('Open Wheel Time')

    // Cancel at the end of the month, then keep it after all.
    await page.getByRole('button', { name: 'Cancel at the end of the month' }).click()
    await page.waitForURL(/membership=cancelled/)
    await expect(membershipCard(page)).toContainText('Your membership runs until')
    await page.getByRole('button', { name: 'Keep my membership' }).click()
    await page.waitForURL(/membership=resumed/)
    await expect(membershipCard(page)).toContainText(/Renews on/)
  })

  test('a member whose renewal failed pays the open invoice', async ({ page }) => {
    await signIn(page, USERS.jonas)
    await expect(membershipCard(page)).toContainText('Payment failed')
    await page.getByRole('button', { name: 'Pay the open invoice' }).click()
    await page.waitForURL(/\/api\/payload-billing\/test\/payment\/test_pay_/)
    await payOnTestProvider(page, 'instant-success')
    await page.waitForURL(/\/checkout\/return\?t=[0-9a-f]{32}$/, { timeout: 20_000 })
    await expect(page.getByTestId('checkout-heading')).toHaveText('Your membership is paid up')
    await page.goto('/account')
    await expect(membershipCard(page)).toContainText('Active')
    await expect(membershipCard(page)).toContainText(/Renews on/)
  })

  test('a member whose membership ended sees when it ended', async ({ page }) => {
    await signIn(page, USERS.lotte)
    await expect(membershipCard(page)).toContainText('Cancelled')
    await expect(membershipCard(page)).toContainText(/Ended on \d{1,2} \w+ \d{4}\./)
    await expect(membershipCard(page).getByRole('link', { name: 'Join again' })).toBeVisible()
  })

  test('the read-only viewer sees the seeded memberships and cannot change one', async ({
    page,
  }) => {
    await signIn(page, USERS.viewer, '/admin/collections/subscriptions')
    const rows = page.locator('table tbody tr')
    await expect(rows).toHaveCount(3)
    const res = await page.request.post('/api/subscriptions', {
      data: { status: 'active' },
    })
    expect(res.status()).toBe(403)
  })
})
