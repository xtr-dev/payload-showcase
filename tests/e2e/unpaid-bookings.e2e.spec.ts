import { DatabaseSync } from 'node:sqlite'

import { expect, test } from '@playwright/test'

import { adminApi, createSession, registerMember } from '../helpers/e2e'

/**
 * A booking that is not paid holds its seat for 30 minutes, and the every-minute "Release unpaid
 * orders" workflow then gives the seat back. The member sees the hold on the booking form, the
 * return page and the account page, and sees that the seat was released.
 */

/** The e2e server's database (scripts/e2e-server.sh), opened next to the running server. */
const E2E_DATABASE = '.e2e/kiln-e2e.db'

/**
 * Makes a booking look as if it was made, and last written, 40 minutes ago. The release uses the
 * real time and no API can backdate a booking, so the test writes the database the server uses.
 */
const backdate = (reference: string) => {
  const db = new DatabaseSync(E2E_DATABASE)
  try {
    db.exec('PRAGMA busy_timeout = 20000')
    const at = new Date(Date.now() - 40 * 60_000).toISOString()
    const result = db
      .prepare('UPDATE bookings SET created_at = ?, updated_at = ? WHERE reference = ?')
      .run(at, at, reference)
    expect(result.changes).toBe(1)
  } finally {
    db.close()
  }
}

test('an unpaid booking says how long it holds the seat, and gives the seat back', async ({
  page,
  playwright,
  baseURL,
}) => {
  // The release runs once a minute, so the wait below can take up to two minutes.
  test.setTimeout(180_000)
  const api = await adminApi(playwright, baseURL)
  const sessionId = await createSession(api, 'glaze-lab')
  const seatsLeft = async () =>
    ((await (await api.get(`/api/sessions/${sessionId}`)).json()) as { seatsLeft: number })
      .seatsLeft

  await registerMember(page, 'Wim Wachter')
  const free = await seatsLeft()
  await page.goto(`/book/${sessionId}`)
  await expect(page.getByText('Your seat is held for 30 minutes')).toBeVisible()
  await page.getByRole('button', { name: /^Reserve seat/ }).click()
  await page.waitForURL(/\/api\/payload-billing\/test\/payment\/test_pay_/)
  expect(await seatsLeft()).toBe(free - 1)

  // The member cancels on the provider's page and comes back to a seat that is held for a while.
  await page.locator('.method[data-method="ideal"]').click()
  await page.locator('.scenario[data-scenario="cancelled-payment"]').click()
  await page.getByRole('button', { name: 'Process Test Payment' }).click()
  await page.waitForURL(/\/checkout\/return\?t=[0-9a-f]{32}$/, { timeout: 20_000 })
  const result = page.getByTestId('checkout-result')
  await expect(result).toContainText(
    /Your seat stays reserved until \d{2}:\d{2} while you try again/,
  )
  const returnPage = page.url()
  const reference = (await result.locator('.font-mono').textContent())?.trim() ?? ''
  expect(reference).toMatch(/^KC-/)

  await page.goto('/account')
  const bookings = page.getByTestId('bookings')
  await expect(bookings).toContainText('Awaiting payment')
  await expect(bookings.getByTestId('seat-held')).toContainText(/held until \d{2}:\d{2}/)

  backdate(reference)
  await expect.poll(seatsLeft, { timeout: 150_000, intervals: [5_000] }).toBe(free)

  await page.reload()
  await expect(bookings).toContainText('Seat released')
  await expect(bookings.getByTestId('seat-released')).toContainText(
    'Not paid within 30 minutes, so the seat went back on sale.',
  )
  await expect(page.getByRole('region', { name: 'Notifications' })).toContainText('Seat released')
  // The payment is cancelled, so there is nothing left to pay.
  await expect(page.getByTestId('payments').getByRole('link', { name: 'Pay now' })).toHaveCount(0)

  // Back on the return page, the member reads why the seat is gone and cannot retry.
  await page.goto(returnPage)
  await expect(result).toContainText('The booking was not paid within 30 minutes')
  await expect(page.getByRole('button', { name: 'Try again' })).toHaveCount(0)
  await api.dispose()
})
