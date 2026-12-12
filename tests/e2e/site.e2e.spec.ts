import { expect, test } from '@playwright/test'
import fs from 'fs'
import path from 'path'

import { registerMember, signInWithPicker, USERS } from '../helpers/e2e'

const PLUGINS = ['billing', 'mailing', 'notifications', 'feature-flags', 'automation', 'ecommerce']

test.describe('home', () => {
  test('renders the hero, featured workshops and testimonials', async ({ page, baseURL }) => {
    // Pin the homepage hero A/B test to the control variant (see src/lib/experiments.ts).
    await page.context().addCookies([{ name: 'kiln_preview_home-hero', value: 'a', url: baseURL! }])
    await page.goto('/')
    await expect(page).toHaveTitle(/Kiln & Co\./)
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Get your hands in the clay.')
    const featured = page.getByRole('region', { name: 'Start here' })
    await expect(featured.getByRole('article')).toHaveCount(3)
    await expect(page.getByRole('region', { name: /What our students say/ })).toBeVisible()
    await expect(page.getByRole('navigation', { name: 'Main' }).first()).toBeVisible()
  })

  test('loads a small copy of each photo on a phone and reserves its space', async ({
    browser,
  }) => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 1,
    })
    const page = await context.newPage()
    await page.goto('/workshops')
    const cards = page.getByRole('article').locator('img')
    await expect(cards).toHaveCount(6)
    for (const card of await cards.all()) {
      await card.scrollIntoViewIfNeeded()
      await expect(card).toHaveJSProperty('complete', true)
      const loaded = await card.evaluate((img: HTMLImageElement) => ({
        src: img.currentSrc,
        naturalWidth: img.naturalWidth,
        hasDimensions: img.hasAttribute('width') && img.hasAttribute('height'),
        alt: img.alt,
      }))
      // 390 CSS pixels wide at 1x: the 480 pixel copy is enough, not the 1440 pixel original.
      expect(loaded.src).toMatch(/\/api\/media\/file\/workshop-[a-z-]+-480x\d+\.webp$/)
      // Not 480: with a `srcset` in widths the browser reports the size the image is laid out at.
      expect(loaded.naturalWidth).toBeGreaterThan(0)
      expect(loaded.hasDimensions).toBe(true)
      expect(loaded.alt).not.toBe('')
    }
    // The files may be cached for an hour, so moving between pages does not download them again.
    const file = await page.request.get(
      await cards.first().evaluate((img: HTMLImageElement) => img.currentSrc),
    )
    expect(file.headers()['content-type']).toBe('image/webp')
    expect(file.headers()['cache-control']).toBe('public, max-age=3600')
    await context.close()
  })

  test('credits the photographers on a page linked from the footer', async ({ page }) => {
    await page.goto('/')
    await page.getByRole('contentinfo').getByRole('link', { name: 'Photo credits' }).click()
    await expect(page).toHaveURL(/\/credits$/)
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Photo credits')
    await expect(page.getByRole('link', { name: 'Unsplash License' })).toHaveAttribute(
      'href',
      'https://unsplash.com/license',
    )
    await expect(page.getByRole('listitem').filter({ hasText: 'Homepage hero' })).toHaveCount(2)
    await expect(page.getByRole('link', { name: 'Taylor Heery' })).toHaveAttribute(
      'href',
      'https://unsplash.com/@taylorheeryphoto',
    )
  })
})

test.describe('workshops', () => {
  test('lists published workshops and filters them', async ({ page }) => {
    await page.goto('/workshops')
    await expect(page.getByRole('heading', { level: 1 })).toContainText('place at the wheel')
    await expect(page.getByTestId('result-count')).toHaveText('6 workshops')
    await expect(page.getByText('Raku Firing Weekend')).toHaveCount(0)

    await page.getByLabel('Level').selectOption('advanced')
    await page.getByRole('button', { name: 'Filter' }).click()
    await expect(page).toHaveURL(/level=advanced/)
    await expect(page.getByTestId('result-count')).toHaveText('1 workshop match your filters')
    await expect(
      page.getByRole('heading', { name: 'Advanced Throwing: Large Forms' }),
    ).toBeVisible()

    await page.getByRole('link', { name: 'Clear' }).click()
    await expect(page).toHaveURL(/\/workshops$/)
    await expect(page.getByTestId('result-count')).toHaveText('6 workshops')
    await page.getByLabel('Search').fill('glaze')
    await page.getByRole('button', { name: 'Filter' }).click()
    await expect(page).toHaveURL(/q=glaze/)
    await expect(page.getByRole('heading', { name: 'Glaze Lab' })).toBeVisible()
  })

  test('shows a workshop with its upcoming sessions', async ({ page }) => {
    await page.goto('/workshops')
    await page.getByRole('link', { name: 'Wheel Throwing for Beginners' }).click()
    await expect(page).toHaveURL(/\/workshops\/wheel-throwing-for-beginners$/)
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Wheel Throwing for Beginners')
    await expect(page.getByText('€65 per seat')).toBeVisible()
    await expect(page.getByTestId('session')).toHaveCount(3)
    await expect(
      page
        .getByTestId('session')
        .first()
        .getByRole('link', { name: /^Book / }),
    ).toBeVisible()
  })

  test('returns 404 for draft and unknown workshops', async ({ page }) => {
    const res = await page.goto('/workshops/raku-firing-weekend')
    expect(res?.status()).toBe(404)
    await expect(page.getByRole('heading', { level: 1 })).toContainText('collapsed')
  })
})

test.describe('accounts', () => {
  test('a seeded member can sign in and see their bookings', async ({ page }) => {
    // The only test that logs Mara in on the login page (see createSeededSessions).
    await signInWithPicker(page, USERS.mara)
    await page.waitForURL('/account')
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Welcome back, Mara')
    const bookings = page.getByTestId('bookings')
    await expect(bookings.getByRole('listitem')).toHaveCount(2)
    await expect(bookings).toContainText('Wheel Throwing for Beginners')
    await expect(page.getByRole('region', { name: 'Membership' })).toContainText('Studio Member')

    await page.getByRole('button', { name: 'Sign out' }).click()
    await page.waitForURL('/')
    await page.goto('/account')
    await expect(page).toHaveURL(/\/login\?next=%2Faccount/)
  })

  test('rejects a wrong password', async ({ page }) => {
    await page.goto('/login?form=manual')
    await page.getByLabel('Email').fill(USERS.mara.email)
    await page.getByLabel('Password').fill('wrong-password')
    await page.getByRole('button', { name: 'Sign in' }).click()
    await expect(page.getByRole('alert').filter({ hasText: 'don’t match' })).toBeVisible()
  })

  test('a new visitor can register and book a seat', async ({ page }) => {
    await registerMember(page, 'Pim Jansen')

    await page.goto('/workshops/glaze-lab')
    await page
      .getByTestId('session')
      .first()
      .getByRole('link', { name: /^Book / })
      .click()
    await expect(page.getByRole('heading', { name: 'Booking for Pim Jansen' })).toBeVisible()
    await page.getByRole('button', { name: /Reserve seat/ }).click()

    // Checkout (payload-billing) sends the visitor to the payment page; the seat is held meanwhile.
    await page.waitForURL(/\/api\/payload-billing\/test\/payment\//)
    await page.goto('/account')
    const bookings = page.getByTestId('bookings')
    await expect(bookings.getByRole('listitem')).toHaveCount(1)
    await expect(bookings).toContainText('Awaiting payment')
  })

  test('booking requires signing in first', async ({ page }) => {
    await page.goto('/workshops/mugs-handles')
    await page
      .getByTestId('session')
      .first()
      .getByRole('link', { name: /^Book / })
      .click()
    await expect(page).toHaveURL(/\/login\?next=%2Fbook%2F\d+/)
  })
})

test.describe('showcase', () => {
  test('has a section for every plugin', async ({ page }) => {
    await page.goto('/showcase')
    for (const pkg of PLUGINS) {
      await expect(page.locator(`section[data-plugin="@xtr-dev/payload-${pkg}"]`)).toBeVisible()
    }
  })

  test('shows the installed version of every plugin, linked to that version on npm', async ({
    page,
  }) => {
    await page.goto('/showcase')
    for (const pkg of PLUGINS) {
      const name = `@xtr-dev/payload-${pkg}`
      // Read from the package this test run has installed, which is what the server was built
      // with: a dependency bump that left another number on the page fails here.
      const { version } = JSON.parse(
        fs.readFileSync(path.resolve('node_modules', name, 'package.json'), 'utf8'),
      ) as { version: string }
      const shown = page.locator(`section[data-plugin="${name}"]`).getByTestId('plugin-version')
      await expect(shown, name).toHaveText(`v${version}`)
      await expect(shown, name).toHaveAttribute(
        'href',
        `https://www.npmjs.com/package/${name}/v/${version}`,
      )
    }
  })

  test('fits a phone screen', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } })
    const page = await context.newPage()
    await page.goto('/showcase')
    await expect(page.locator('section[data-plugin]')).toHaveCount(PLUGINS.length)
    const widths = await page.evaluate(() => ({
      page: document.documentElement.scrollWidth,
      screen: document.documentElement.clientWidth,
    }))
    expect(widths.page).toBeLessThanOrEqual(widths.screen)
    await context.close()
  })
})

test.describe('a URL that is no page', () => {
  test('gets the studio’s own not-found page, with a 404', async ({ page }) => {
    for (const url of ['/no-such-page', '/workshops/wheel/extra/deep', '/shop/cart/nothing']) {
      const res = await page.goto(url)
      expect(res?.status(), url).toBe(404)
      await expect(page.getByRole('heading', { level: 1 }), url).toContainText('collapsed')
      await expect(page.getByRole('navigation', { name: 'Main' }).first()).toBeVisible()
      await expect(page.getByRole('link', { name: 'Browse workshops' })).toBeVisible()
    }
  })

  test('leaves the API and the admin panel their own answers', async ({ page }) => {
    const api = await page.request.get('/api/no-such-collection')
    expect(api.status()).toBe(404)
    expect(await api.text()).not.toContain('collapsed')
    await page.goto('/admin/no-such-view')
    await expect(page.getByText('collapsed')).toHaveCount(0)
  })
})
