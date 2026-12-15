import { expect, test, type APIRequestContext } from '@playwright/test'

import { adminApi, registerMember, signIn, signInToAdmin, USERS } from '../helpers/e2e'

/**
 * End-to-end tests for the @xtr-dev/payload-feature-flags integration.
 * Cookie names match src/lib/experiments.ts.
 */
const VISITOR_COOKIE = 'kiln_vid'
const HERO_PREVIEW_COOKIE = 'kiln_preview_home-hero'

const HEADINGS = {
  a: 'Get your hands in the clay.',
  b: 'Your first bowl is one evening away.',
}

/** The photo each hero variant shows (file names from src/seed/photos.ts, without extension). */
const HERO_PHOTOS = {
  a: 'hero-wheel-and-tools',
  b: 'hero-first-bowl',
}

const setFlag = async (
  request: APIRequestContext,
  name: string,
  data: { enabled?: boolean; rolloutPercentage?: number },
) => {
  const found = await request.get(`/api/feature-flags?where[name][equals]=${name}&limit=1`)
  const { docs } = (await found.json()) as { docs: Array<{ id: number }> }
  const res = await request.patch(`/api/feature-flags/${docs[0].id}`, { data })
  expect(res.ok()).toBe(true)
}

test.describe('FeatureFlags (payload-feature-flags)', () => {
  for (const variant of ['a', 'b'] as const) {
    test(`renders hero variant ${variant} for a visitor pinned to it`, async ({
      page,
      baseURL,
    }) => {
      await page
        .context()
        .addCookies([{ name: HERO_PREVIEW_COOKIE, value: variant, url: baseURL! }])
      await page.goto('/')
      await expect(page.locator('[data-hero-variant]')).toHaveAttribute(
        'data-hero-variant',
        variant,
      )
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(HEADINGS[variant])

      // Each variant has its own photo. The browser picks one of the pre-generated sizes, all
      // of which carry the photo's name, and the file is served by the site itself.
      const photo = page.locator('[data-hero-variant] img')
      await expect(photo).toHaveAttribute('alt', /\S/)
      await expect(photo).toHaveJSProperty('complete', true)
      const loaded = await photo.evaluate((img: HTMLImageElement) => ({
        src: img.currentSrc,
        width: img.naturalWidth,
      }))
      expect(loaded.src).toContain(`/api/media/file/${HERO_PHOTOS[variant]}`)
      expect(new URL(loaded.src).origin).toBe(new URL(baseURL!).origin)
      expect(loaded.width).toBeGreaterThan(0)
    })
  }

  test('keeps a visitor on one hero variant and records exposure and conversion', async ({
    page,
    playwright,
    baseURL,
  }) => {
    await page.goto('/')
    const visitorId = (await page.context().cookies()).find((c) => c.name === VISITOR_COOKIE)?.value
    expect(visitorId).toBeTruthy()
    const variant = await page.locator('[data-hero-variant]').getAttribute('data-hero-variant')

    await page.reload()
    await expect(page.locator('[data-hero-variant]')).toHaveAttribute('data-hero-variant', variant!)

    const cta = page.locator('[data-hero-variant] a').first()
    await cta.click()
    await page.waitForURL((url) => url.pathname.startsWith('/workshops'))

    const api = await adminApi(playwright, baseURL)
    await expect
      .poll(async () => {
        const res = await api.get(
          `/api/experiment-events?where[visitorId][equals]=${visitorId}&sort=type`,
        )
        const { docs } = (await res.json()) as { docs: Array<{ type: string; variant: string }> }
        return docs.map((d) => `${d.type}:${d.variant}`)
      })
      .toEqual([`conversion:${variant}`, `exposure:${variant}`])
    await api.dispose()
  })

  test('shows the debug panel, previews a variant and resets the assignment', async ({ page }) => {
    await page.goto('/showcase#feature-flags')
    const section = page.locator('#feature-flags')
    await expect(section.getByText('Live', { exact: true })).toBeVisible()

    const panel = page.getByTestId('flag-debug')
    for (const flag of ['home-hero', 'gift-cards', 'new-booking-flow']) {
      const server = await panel.getByTestId(`server-${flag}`).textContent()
      const client = panel.getByTestId(`client-${flag}`)
      await expect(client).toHaveText(server!)
    }

    await panel.getByRole('button', { name: 'Preview hero B' }).click()
    await expect(panel.getByTestId('server-home-hero')).toHaveText('b')
    await page.goto('/')
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(HEADINGS.b)

    await page.goto('/showcase#feature-flags')
    const before = await panel.getByTestId('visitor-id').textContent()
    await panel.getByRole('button', { name: 'Reset my assignment' }).click()
    await expect(panel.getByTestId('visitor-id')).not.toHaveText(before!)
    expect((await page.context().cookies()).some((c) => c.name === HERO_PREVIEW_COOKIE)).toBe(false)
  })

  test('keeps the shop cart when the assignment is reset', async ({ page }) => {
    await page.goto('/shop/trimming-tool-set')
    await page.getByRole('button', { name: /^Add to cart/ }).click()
    await expect(page.getByTestId('cart-link')).toContainText('Cart (1)')

    await page.goto('/showcase#feature-flags')
    const panel = page.getByTestId('flag-debug')
    const before = await panel.getByTestId('visitor-id').textContent()
    await panel.getByRole('button', { name: 'Reset my assignment' }).click()
    await expect(panel.getByTestId('visitor-id')).not.toHaveText(before!)

    await page.goto('/shop/cart')
    await expect(page.getByRole('main')).toContainText('Trimming tool set')
    await expect(page.getByTestId('cart-link')).toContainText('Cart (1)')
  })

  test('gives one demo member the new booking form and the other the old one', async ({ page }) => {
    await page.goto('/showcase#feature-flags')
    await expect(page.getByTestId('rollout-demo-members')).toHaveText(
      'Of the two demo members, Mara Visser gets the new booking form and Jonas de Wit the old one. Sign in as either and book a workshop to see their form.',
    )

    const bookingForm = async () => {
      await page.goto('/workshops/hand-building-pinch-coil-slab')
      await page
        .getByTestId('session')
        .first()
        .getByRole('link', { name: /^Book / })
        .click()
      return page.locator('[data-booking-flow]')
    }
    await signIn(page, USERS.mara)
    await expect(await bookingForm()).toHaveAttribute('data-booking-flow', 'v2')
    await page.goto('/showcase#feature-flags')
    await expect(page.getByTestId('server-new-booking-flow')).toHaveText('in rollout')

    await page.context().clearCookies()
    await signIn(page, USERS.jonas)
    await expect(await bookingForm()).not.toHaveAttribute('data-booking-flow', 'v2')
    await page.goto('/showcase#feature-flags')
    await expect(page.getByTestId('server-new-booking-flow')).toHaveText('not yet')
  })

  test('shows the plugin dashboard at /admin/feature-flags-overview to an admin', async ({
    page,
  }) => {
    await signInToAdmin(page)

    const res = await page.goto('/admin/feature-flags-overview')
    expect(res?.status()).toBe(200)
    await expect(page.getByText('new-booking-flow').first()).toBeVisible()
    await expect(page.getByText('Authentication Required')).toHaveCount(0)
  })

  test('finds the events of a visitor with the search field of the admin list', async ({
    page,
    playwright,
    baseURL,
  }) => {
    const api = await adminApi(playwright, baseURL)
    const res = await api.get('/api/experiment-events?limit=1&sort=-createdAt')
    const [event] = ((await res.json()) as { docs: Array<{ visitorId: string }> }).docs
    await api.dispose()

    await signInToAdmin(page)
    await page.goto('/admin/collections/experiment-events')
    await page.getByPlaceholder(/^Search by/).fill(event.visitorId.slice(0, 12))
    await page.waitForURL(/search=/)
    const rows = page.locator('table tbody tr')
    await expect(rows.first()).toContainText(event.visitorId)
    await expect(page.getByText('No results')).toHaveCount(0)
  })

  test.describe('gift cards', () => {
    test(
      'appear and disappear with the gift-cards flag',
      { tag: '@site-wide' },
      async ({ page, playwright, baseURL }) => {
        const api = await adminApi(playwright, baseURL)
        const nav = page.getByRole('navigation', { name: 'Main' }).first()
        try {
          await page.goto('/')
          await expect(nav.getByRole('link', { name: 'Gift cards' })).toBeVisible()
          await page.goto('/gift-cards')
          await expect(page.getByRole('heading', { level: 1 })).toContainText('Give someone')

          await setFlag(api, 'gift-cards', { enabled: false })
          await page.goto('/')
          await expect(nav.getByRole('link', { name: 'Gift cards' })).toHaveCount(0)
          const res = await page.goto('/gift-cards')
          expect(res?.status()).toBe(404)

          await setFlag(api, 'gift-cards', { enabled: true })
          await page.goto('/')
          await expect(nav.getByRole('link', { name: 'Gift cards' })).toBeVisible()
        } finally {
          await setFlag(api, 'gift-cards', { enabled: true })
          await api.dispose()
        }
      },
    )
  })

  test(
    'rolls BookingFlowV2 out and hands over to billing checkout',
    { tag: '@site-wide' },
    async ({ page, playwright, baseURL }) => {
      const api = await adminApi(playwright, baseURL)
      try {
        // Roll out to everyone, so the new member is certainly in the rollout.
        await setFlag(api, 'new-booking-flow', { rolloutPercentage: 100 })
        await registerMember(page, 'Fenna Flags')
        await page.goto('/workshops/hand-building-pinch-coil-slab')
        await page
          .getByTestId('session')
          .first()
          .getByRole('link', { name: /^Book / })
          .click()
        const flow = page.locator('[data-booking-flow]')
        await expect(flow).toHaveAttribute('data-booking-flow', 'v2')
        await flow.getByLabel('I throw regularly').check()
        await flow.getByLabel(/Anything we should know/).fill('Left-handed')
        await expect(page.getByTestId('booking-summary')).toContainText(
          'Experience: I throw regularly.',
        )
        await page.getByRole('button', { name: /^Reserve seat/ }).click()
        await page.waitForURL(/\/api\/payload-billing\/test\/payment\//)

        await page.goto('/account')
        await expect(page.getByTestId('bookings')).toContainText('Awaiting payment')
      } finally {
        await setFlag(api, 'new-booking-flow', { rolloutPercentage: 50 })
        await api.dispose()
      }
    },
  )
})
