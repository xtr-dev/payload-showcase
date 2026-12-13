import { expect, test } from '@playwright/test'

import { adminApi, signInToAdmin } from '../helpers/e2e'

/**
 * Two things that only the production server shows, because `next build` gives the code that
 * runs at start-up (src/instrumentation.ts), the REST route and the pages each their own copy
 * of `payload`: a validation error keeps its field on the way to the browser
 * (src/plugins/errorDetails.ts), and the job crons that the start-up code starts are running.
 */

test.describe('a validation error from the REST API', () => {
  test('names the error and the fields, for Payload’s own validation', async ({
    playwright,
    baseURL,
  }) => {
    const api = await adminApi(playwright, baseURL)
    const res = await api.post('/api/workshops', { data: {} })
    expect(res.status()).toBe(400)
    const [error] = ((await res.json()) as { errors: Array<Record<string, unknown>> }).errors
    expect(error.name).toBe('ValidationError')
    expect(error.message).toContain('Title')
    const data = error.data as { collection: string; errors: Array<{ path: string }> }
    expect(data.collection).toBe('workshops')
    expect(data.errors[0].path).toBe('title')
    expect(data.errors.map((e) => e.path)).toContain('price')
    await api.dispose()
  })

  test('still hides what a visitor may not know', async ({ request }) => {
    // Without a login the create is forbidden: no field list for someone who cannot write.
    const res = await request.post('/api/workshops', { data: {} })
    expect(res.status()).toBe(403)
    const [error] = ((await res.json()) as { errors: Array<Record<string, unknown>> }).errors
    expect(error.data).toBeUndefined()
  })

  test('marks the field in the admin form', async ({ page }) => {
    await signInToAdmin(page)
    await page.goto('/admin/collections/feature-flags/create')
    // The form cannot know that the name is taken: the seed has a flag `shop`, and only the
    // database refuses a second one, with a validation error on the field `name`.
    await page.locator('#field-name').fill('shop')
    await page.locator('#action-save').click()

    await expect(page.locator('.field-type.error #field-name')).toBeVisible()
    await expect(page.locator('.field-type.error')).toContainText('unique')
    await expect(page).toHaveURL(/\/create$/)
  })
})

test.describe('the job crons', () => {
  test('fire the scheduled workflows minute by minute', async ({ playwright, baseURL }) => {
    // "Release unpaid orders" is scheduled for every minute. A run that released nothing is
    // not kept, so what shows a tick is the moment its trigger last fired.
    test.setTimeout(150_000)
    const api = await adminApi(playwright, baseURL)
    const lastFiredAt = async (): Promise<number> => {
      const res = await api.get(
        '/api/workflows?where[slug][equals]=release-unpaid-orders&depth=1&limit=1',
      )
      const { docs } = (await res.json()) as {
        docs: Array<{ triggers: Array<{ lastFiredAt?: string }> }>
      }
      return Date.parse(docs[0].triggers[0].lastFiredAt ?? '')
    }

    const first = await lastFiredAt()
    await expect.poll(lastFiredAt, { timeout: 90_000, intervals: [5_000] }).toBeGreaterThan(first)
    // The trigger stores the moment it fired, not the minute it fired for, and the seed sets
    // that moment too. So two readings can be any time apart; what a tick shows is that the
    // moment moved, and not into the future.
    expect(await lastFiredAt()).toBeLessThanOrEqual(Date.now())
    await api.dispose()
  })
})
