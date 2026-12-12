import { expect, type Page, test } from '@playwright/test'

/** The `<link>` elements of the page that point a browser at an icon, as rel and href pairs. */
const iconLinks = (page: Page) =>
  page
    .locator('link[rel="icon"], link[rel="apple-touch-icon"]')
    .evaluateAll((links) =>
      links.map((link) => ({ rel: link.getAttribute('rel'), href: link.getAttribute('href')! })),
    )

const ICON_TYPES = /^image\/(svg\+xml|x-icon|vnd\.microsoft\.icon|png)/

for (const [name, path] of [
  ['the storefront', '/'],
  ['the admin panel', '/admin/login'],
] as const) {
  test(`${name} links the Kiln icons and each of them loads`, async ({ page, request }) => {
    await page.goto(path)
    const links = await iconLinks(page)
    const hrefs = links.map((link) => new URL(link.href, page.url()).pathname)

    // The SVG for current browsers, the .ico for older ones, and the touch icon for iOS.
    expect(hrefs).toEqual(expect.arrayContaining(['/icon.svg', '/favicon.ico', '/apple-icon.png']))
    // Payload's own favicon is a hashed file under /_next/static/media.
    expect(hrefs.filter((href) => href.includes('payload-favicon'))).toEqual([])

    for (const link of links) {
      const response = await request.get(link.href)
      expect(response.status(), link.href).toBe(200)
      expect(response.headers()['content-type'], link.href).toMatch(ICON_TYPES)
    }
  })
}

test('/favicon.ico answers without a link pointing at it', async ({ request }) => {
  // Browsers, feed readers and link previews ask for this path whatever the page says.
  const response = await request.get('/favicon.ico')
  expect(response.status()).toBe(200)
  expect(response.headers()['content-type']).toMatch(/^image\/(x-icon|vnd\.microsoft\.icon)/)
  // An .ico file starts with two zero bytes, the type 1 and the number of images.
  expect([...(await response.body()).subarray(0, 4)]).toEqual([0, 0, 1, 0])
})
