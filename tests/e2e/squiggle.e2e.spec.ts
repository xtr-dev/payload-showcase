import { expect, type Page, test } from '@playwright/test'

/**
 * The hand-drawn line under a phrase of a heading (the Squiggle component) draws itself once as
 * a CSS animation of the path's stroke-dashoffset: 1.05 is nothing drawn, 0 is the whole line.
 * Whatever the browser allows, the page has to end with the whole line.
 */

/** The drawn state of the first squiggle on the page: its dash offset and its animation. */
const line = (page: Page) =>
  page
    .locator('.squiggle path')
    .first()
    .evaluate((path) => {
      const style = getComputedStyle(path)
      return { offset: style.strokeDashoffset, animation: style.animationName }
    })

const PAGES_WITH_A_LINE_IN_THE_HERO = ['/workshops', '/membership', '/shop']

test.describe('the line under a heading', () => {
  for (const path of PAGES_WITH_A_LINE_IN_THE_HERO) {
    test(`draws itself on ${path} and ends fully drawn`, async ({ page }) => {
      await page.goto(path, { waitUntil: 'commit' })
      await expect(page.locator('.squiggle path')).toBeAttached()
      // Polled, because the path is in the page before its stylesheet has loaded.
      await expect.poll(async () => (await line(page)).animation).toBe('squiggle-draw')
      await expect.poll(async () => (await line(page)).offset).toBe('0px')
      // Stays drawn: the animation does not run a second time.
      await page.waitForTimeout(500)
      expect((await line(page)).offset).toBe('0px')
      // The line is 3.2em wide and a tenth of that high, under the phrase, inside the heading.
      const svg = await page.locator('.squiggle svg').boundingBox()
      const phrase = await page.locator('.squiggle').boundingBox()
      expect(svg!.width / svg!.height).toBeCloseTo(10, 0)
      expect(svg!.x).toBeGreaterThanOrEqual(phrase!.x)
      expect(svg!.x + svg!.width).toBeLessThanOrEqual(phrase!.x + phrase!.width + 1)
    })
  }

  test('waits below the first screen of the homepage and draws when scrolled to', async ({
    page,
  }) => {
    await page.goto('/')
    const phrase = page.locator('.squiggle')
    await expect(phrase).toHaveAttribute('data-squiggle', 'waiting')
    expect((await line(page)).offset).toBe('1.05px')

    await phrase.scrollIntoViewIfNeeded()
    await expect(phrase).toHaveAttribute('data-squiggle', 'drawing')
    await expect.poll(async () => (await line(page)).offset).toBe('0px')
  })

  test('is there from the start, without animation, when the visitor asked for reduced motion', async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    for (const path of [...PAGES_WITH_A_LINE_IN_THE_HERO, '/']) {
      await page.goto(path, { waitUntil: 'commit' })
      await expect(page.locator('.squiggle path')).toBeAttached()
      expect(await line(page), path).toEqual({ offset: '0px', animation: 'none' })
      await page.waitForLoadState('networkidle')
      // The script holds no line back either, on the homepage included.
      await expect(page.locator('.squiggle')).not.toHaveAttribute('data-squiggle')
      expect(await line(page), path).toEqual({ offset: '0px', animation: 'none' })
    }
  })

  test('ends fully drawn without JavaScript', async ({ browser, baseURL }) => {
    const context = await browser.newContext({ javaScriptEnabled: false, baseURL })
    const page = await context.newPage()
    for (const path of ['/workshops', '/']) {
      await page.goto(path)
      await expect.poll(async () => (await line(page)).offset, path).toBe('0px')
    }
    await context.close()
  })

  test('keeps the phrase on one line at phone width, and the page does not scroll sideways', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 740 })
    for (const path of [...PAGES_WITH_A_LINE_IN_THE_HERO, '/']) {
      await page.goto(path)
      const fragments = await page.locator('.squiggle').evaluate((el) => el.getClientRects().length)
      expect(fragments, path).toBe(1)
      const overflows = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth,
      )
      expect(overflows, path).toBe(false)
    }
  })
})
