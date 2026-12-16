import { expect, test } from '@playwright/test'
import fs from 'fs'
import path from 'path'

import { showcaseVersion, UNRELEASED } from '../../scripts/showcase-version.mjs'
import { registerMember, signIn, signInWithPicker, USERS } from '../helpers/e2e'

const PLUGINS = [
  'billing',
  'mailing',
  'notifications',
  'feature-flags',
  'automation',
  'ecommerce',
  'permissions',
]

test.describe('home', () => {
  test('renders the hero, featured workshops and testimonials', async ({ page, baseURL }) => {
    // Pin the homepage hero A/B test to the control variant (see src/lib/experiments.ts).
    await page.context().addCookies([{ name: 'kiln_preview_home-hero', value: 'a', url: baseURL! }])
    await page.goto('/')
    await expect(page).toHaveTitle(/Kiln & Co\./)
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Get your hands in the clay.')
    // The line above the heading says what the studio is and names no town: the studio is
    // fictional, so no text or photo description on the homepage places it somewhere real.
    await expect(page.getByText('Ceramics studio by the sea', { exact: true })).toBeVisible()
    await expect(page.locator('body')).not.toContainText(/zandvoort/i)
    await expect(page.locator('img[alt*="Zandvoort" i]')).toHaveCount(0)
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

  /**
   * The header holds the most for a member with something in the cart: five links, the cart,
   * the bell and the account button. Below 1024 px that does not fit next to the logo, so the
   * links move into the menu.
   */
  for (const account of ['visitor', 'member'] as const) {
    test(`the header fits the screen at every width for a ${account} with a cart`, async ({
      page,
    }) => {
      if (account === 'member') await signIn(page, USERS.mara, '/account')
      await page.goto('/shop/trimming-tool-set')
      await page.getByRole('button', { name: /^Add to cart/ }).click()
      await expect(page.getByTestId('cart-link')).toContainText('Cart (1)')

      for (const width of [320, 390, 767, 768, 800, 880, 1023, 1024, 1280]) {
        await page.setViewportSize({ width, height: 800 })
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        )
        expect(overflow, `sideways overflow at ${width} px`).toBe(0)
        const wide = width >= 1024
        await expect(page.getByText('Menu', { exact: true })).toBeVisible({ visible: !wide })
        await expect(page.getByTestId('cart-link')).toBeVisible({ visible: wide })
        // The account button, or for a visitor the "Sign in" link, is in the closed menu.
        await expect(
          page.locator('header').getByRole('link', {
            name: account === 'member' ? 'My studio' : 'Sign in',
          }),
        ).toBeVisible({ visible: wide })
        await expect(
          page.getByRole('navigation', { name: 'Main' }).first().getByRole('link', {
            name: 'Workshops',
          }),
        ).toBeVisible({ visible: wide })
      }

      // The menu of a narrow screen has every link of the wide header.
      await page.setViewportSize({ width: 800, height: 800 })
      await page.getByText('Menu', { exact: true }).click()
      const menu = page.locator('header details').getByRole('navigation', { name: 'Main' })
      await expect(menu.getByRole('link', { name: 'Cart (1)' })).toBeVisible()
      await expect(
        menu.getByRole('link', { name: account === 'member' ? 'My studio' : 'Sign in' }),
      ).toBeVisible()
    })
  }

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
    const membership = page.getByRole('region', { name: 'Membership' })
    await expect(membership).toContainText('Studio Member')
    // Mara's seeded membership has a date one month ahead (`membershipRenewsAt`). Nothing bills
    // a second month on that date, so the card does not announce a renewal.
    await expect(membership).toContainText('/month')
    await expect(membership).not.toContainText(
      /Renews|\d{1,2} (January|February|March|April|May|June|July|August|September|October|November|December)/,
    )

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

test('keeps its cookies httpOnly, and usable over http while the site has no https address', async ({
  page,
}) => {
  // The suite runs on http://localhost without a site address. Secure cookies and the
  // Strict-Transport-Security header follow the address (tests/int/secure-cookies.int.spec.ts
  // and scripts/docker-smoke.sh cover an https one), so here neither may appear.
  const response = await page.goto('/')
  expect(response?.headers()['strict-transport-security']).toBeUndefined()
  await signIn(page, USERS.mara)
  const cookies = await page.context().cookies()
  for (const name of ['kiln_vid', 'payload-token']) {
    expect(
      cookies.find((cookie) => cookie.name === name),
      name,
    ).toMatchObject({ httpOnly: true, sameSite: 'Lax', secure: false })
  }
})

test('the footer gives opening hours and no address or email for the fictional studio', async ({
  page,
}) => {
  await page.goto('/')
  const footer = page.getByRole('contentinfo')
  await expect(footer.getByRole('heading', { name: 'Opening hours' })).toBeVisible()
  await expect(footer).toContainText('Kiln & Co. is a fictional studio. This site is a demo')
  // A visitor could take contact details for real, so the footer has none: no "Visit" column,
  // no postal address and no link that opens a mail program.
  await expect(footer.getByRole('heading', { name: 'Visit' })).toHaveCount(0)
  await expect(footer.locator('address')).toHaveCount(0)
  await expect(footer.locator('a[href^="mailto:"]')).toHaveCount(0)
  await expect(footer).not.toContainText('@kiln.test')
})

test('the footer says which version of the site is running', async ({ page }) => {
  await page.goto('/')
  // The version the server under test was built with. `pnpm test:e2e` builds without
  // KILN_VERSION, so this is normally `dev`.
  const version = showcaseVersion(process.env.KILN_VERSION)
  const shown = page.getByRole('contentinfo').getByTestId('site-version')
  await expect(shown).toHaveAttribute('data-version', version)
  if (version === UNRELEASED) {
    await expect(shown).toHaveText('Unreleased build.')
    await expect(shown.getByRole('link')).toHaveCount(0)
  } else {
    await expect(shown.getByRole('link', { name: `Version ${version}` })).toHaveAttribute(
      'href',
      `https://github.com/xtr-dev/payload-showcase/releases/tag/v${version}`,
    )
  }
})

/** The installed version of a plugin: what the server under test was built with. */
const installedVersion = (name: string): string =>
  (
    JSON.parse(fs.readFileSync(path.resolve('node_modules', name, 'package.json'), 'utf8')) as {
      version: string
    }
  ).version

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
      // with: a dependency bump that left another number on the page fails here. The version
      // stands in the plugin's overview card and again in its section.
      const version = installedVersion(name)
      for (const where of [`[data-plugin-card="${name}"]`, `section[data-plugin="${name}"]`]) {
        const shown = page.locator(where).getByTestId('plugin-version')
        await expect(shown, `${name} in ${where}`).toHaveText(`v${version}`)
        await expect(shown, `${name} in ${where}`).toHaveAttribute(
          'href',
          `https://www.npmjs.com/package/${name}/v/${version}`,
        )
      }
    }
  })

  test('has an overview card for every plugin that leads to its section, a demo, the docs and the source', async ({
    page,
  }) => {
    await page.goto('/showcase')
    const overview = page.getByTestId('plugin-overview')
    await expect(overview.locator('[data-plugin-card]')).toHaveCount(PLUGINS.length)
    for (const pkg of PLUGINS) {
      const card = overview.locator(`[data-plugin-card="@xtr-dev/payload-${pkg}"]`)
      // The plugin's name jumps to its section, which is on this page under that id.
      await expect(card.getByRole('heading').getByRole('link')).toHaveAttribute('href', `#${pkg}`)
      await expect(page.locator(`section#${pkg}`)).toHaveCount(1)
      await expect(card.getByRole('link', { name: 'Docs' })).toHaveAttribute(
        'href',
        `https://plugins.xtr.dev/${pkg}/`,
      )
      await expect(card.getByRole('link', { name: 'Source' })).toHaveAttribute(
        'href',
        `https://github.com/xtr-dev/payload-${pkg}`,
      )
      // The "try it" link is a page of this site that answers, or an anchor that exists here.
      const href = await card.getByTestId('overview-try').getAttribute('href')
      expect(href, pkg).toBeTruthy()
      if (href!.startsWith('#')) {
        await expect(page.locator(href!), href!).toHaveCount(1)
      } else {
        const res = await page.request.get(href!)
        expect(res.status(), href!).toBe(200)
      }
    }
  })

  test('opens each section from the section bar, clear of the bar, with its demo in view', async ({
    page,
  }) => {
    await page.goto('/showcase')
    const bar = page.getByRole('navigation', { name: 'Plugin sections' })
    for (const pkg of PLUGINS) {
      const section = page.locator(`section#${pkg}`)
      await bar.locator(`a[href="#${pkg}"]`).click()
      await expect(page).toHaveURL(new RegExp(`#${pkg}$`))
      await expect(section.getByRole('heading', { level: 2 })).toBeInViewport()
      // The bar sticks to the top of the window and must not cover the section's first line.
      await expect
        .poll(async () => {
          const barBottom = (await bar.boundingBox())!.y + (await bar.boundingBox())!.height
          return (await section.boundingBox())!.y - barBottom
        })
        .toBeGreaterThanOrEqual(0)
      const demo = section.getByTestId('section-demo')
      await expect(demo, pkg).toBeVisible()
      expect((await demo.boundingBox())!.height, `${pkg} demo`).toBeGreaterThan(100)
      // Docs, plugin source and this site's config are linked from the section too.
      await expect(section.getByTestId('read-links').getByRole('link')).toHaveCount(3)
    }
  })

  test('keeps the wiring notes closed, and opens them with the keyboard without moving what is above', async ({
    page,
  }) => {
    await page.goto('/showcase')
    await expect(page.getByTestId('section-wiring')).toHaveCount(PLUGINS.length)
    for (const wiring of await page.getByTestId('section-wiring').all()) {
      await expect(wiring).not.toHaveAttribute('open', '')
    }
    const section = page.locator('section#billing')
    const wiring = section.getByTestId('section-wiring')
    const heading = section.getByRole('heading', { level: 2 })
    const summary = wiring.locator('summary')
    await summary.focus()
    const before = (await heading.boundingBox())!.y
    await page.keyboard.press('Enter')
    await expect(wiring).toHaveAttribute('open', '')
    await expect(wiring.getByText('MOLLIE_API_KEY')).toBeVisible()
    expect((await heading.boundingBox())!.y).toBe(before)
    await page.keyboard.press('Enter')
    await expect(wiring).not.toHaveAttribute('open', '')
  })

  test('keeps its headings in order', async ({ page }) => {
    await page.goto('/showcase')
    const levels = await page
      .locator('main')
      .locator('h1, h2, h3, h4, h5, h6')
      .evaluateAll((headings) => headings.map((h) => Number(h.tagName[1])))
    expect(levels.filter((level) => level === 1)).toHaveLength(1)
    expect(levels[0]).toBe(1)
    // A heading may go one level deeper than the one before it, never two.
    levels.forEach((level, i) => {
      if (i > 0) expect(level - levels[i - 1], `heading ${i}`).toBeLessThanOrEqual(1)
    })
  })

  test('says in each section what the signed-in account gets', async ({ page }) => {
    await page.goto('/showcase')
    await expect(page.locator('#notifications').getByTestId('audience-note')).toContainText(
      'The inbox is for signed-in members.',
    )
    await signIn(page, USERS.mara, '/showcase')
    await expect(page.locator('#notifications').getByTestId('audience-note')).toContainText(
      'Your inbox is in My studio',
    )
    await page.context().clearCookies()
    await signIn(page, USERS.viewer, '/showcase')
    await expect(page.locator('#notifications').getByTestId('audience-note')).toContainText(
      'This account has no inbox.',
    )
    await expect(page.locator('#billing').getByTestId('audience-note')).toContainText(
      'This account is read-only and cannot book.',
    )
  })

  test('fits a phone screen, with every disclosure closed and with all of them open', async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } })
    const page = await context.newPage()
    await page.goto('/showcase')
    await expect(page.locator('section[data-plugin]')).toHaveCount(PLUGINS.length)
    const widths = () =>
      page.evaluate(() => ({
        page: document.documentElement.scrollWidth,
        screen: document.documentElement.clientWidth,
      }))
    const closed = await widths()
    expect(closed.page).toBeLessThanOrEqual(closed.screen)
    // Code samples and workflow conditions have long unbreakable lines, and they are inside the
    // disclosures.
    await page.evaluate(() => {
      for (const details of document.querySelectorAll<HTMLDetailsElement>('main details'))
        details.open = true
    })
    const open = await widths()
    expect(open.page).toBeLessThanOrEqual(open.screen)
    // The section bar holds seven links, more than fit: it scrolls inside itself.
    const bar = page.getByRole('navigation', { name: 'Plugin sections' })
    await bar.locator('a[href="#ecommerce"]').click()
    await expect(
      page.locator('section#ecommerce').getByRole('heading', { level: 2 }),
    ).toBeInViewport()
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
