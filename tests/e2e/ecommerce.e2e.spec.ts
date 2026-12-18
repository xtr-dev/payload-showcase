import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

import { adminApi, registerMember, signInToAdmin, signInWithForm } from '../helpers/e2e'

/**
 * End-to-end tests for the @xtr-dev/payload-ecommerce integration: the shop's catalogue, cart and
 * checkout, paid through payload-billing's test provider. Every test uses a fresh browser context,
 * and so its own visitor cookie and its own cart.
 */

const setShopFlag = async (request: APIRequestContext, enabled: boolean) => {
  const found = await request.get('/api/feature-flags?where[name][equals]=shop&limit=1')
  const { docs } = (await found.json()) as { docs: Array<{ id: number }> }
  const res = await request.patch(`/api/feature-flags/${docs[0].id}`, { data: { enabled } })
  expect(res.ok()).toBe(true)
}

/** Adds the product on the current product page to the cart and waits for the confirmation. */
const addToCart = async (
  page: Page,
  { glaze, quantity }: { glaze?: string; quantity?: number },
) => {
  const form = page.getByTestId('add-to-cart')
  if (glaze) await form.getByRole('radio', { name: new RegExp(glaze) }).check()
  if (quantity) await form.getByLabel('Quantity').selectOption(String(quantity))
  await form.getByRole('button', { name: /^Add to cart/ }).click()
  await expect(form.getByText('Added to your cart')).toBeVisible()
}

/** Fills in the delivery form on /shop/checkout. Guests also give an email. */
const fillDelivery = async (page: Page, email?: string) => {
  const form = page.getByTestId('checkout-form')
  if (email) await form.getByLabel('Email').fill(email)
  await form.getByLabel('First name').fill('Guus')
  await form.getByLabel('Last name').fill('Gast')
  await form.getByLabel('Street and house number').fill('Vloedlijnpad 7')
  await form.getByLabel('Postcode').fill('2042 SD')
  await form.getByLabel('Town or city').fill('Zandvoort')
}

/** Picks a method and scenario on the test provider's checkout page and submits it. */
const payOnTestProvider = async (page: Page, scenario: string) => {
  await page.waitForURL(/\/api\/payload-billing\/test\/payment\/test_pay_/)
  await expect(page.getByText('Test Payment Checkout')).toBeVisible()
  await page.locator('.method[data-method="ideal"]').click()
  await page.locator(`.scenario[data-scenario="${scenario}"]`).click()
  await page.getByRole('button', { name: 'Process Test Payment' }).click()
  // The provider sends the customer to the return route, which lets this browser into the order
  // and redirects to the order page. The order's token is in neither URL.
  await page.waitForURL(/\/shop\/orders\/ORD-[\d-]+$/, { timeout: 20_000 })
}

test.describe('Shop (payload-ecommerce)', () => {
  test('lists active products with stock badges and filters by category', async ({ page }) => {
    await page.goto('/')
    await page
      .getByRole('navigation', { name: 'Main' })
      .first()
      .getByRole('link', { name: 'Shop', exact: true })
      .click()
    await expect(page.getByRole('heading', { level: 1 })).toContainText('studio home')
    await expect(page.getByTestId('shop-promo')).toContainText('FREESHIP')

    const products = page.getByTestId('product')
    await expect(products).toHaveCount(6)
    await expect(page.getByText('Raku tea bowl')).toHaveCount(0)
    await expect(products.filter({ hasText: 'Kiln-door vase' })).toContainText('Sold out')
    await expect(products.filter({ hasText: 'Ochre serving plate' })).toContainText('Last one')
    await expect(products.filter({ hasText: 'Stoneware clay 5 kg' })).toContainText('Only 4 left')
    await expect(products.filter({ hasText: 'Speckled mug' })).toContainText('from €28')

    await page
      .getByRole('navigation', { name: 'Categories' })
      .getByRole('link', { name: 'Tools & clay' })
      .click()
    await expect(page.getByTestId('result-count')).toHaveText('2 products in Tools & clay')
    await expect(products).toHaveCount(2)

    // The search looks in descriptions: "ramen" is only in the breakfast bowl's, and "canvas"
    // only in the tool set's, which is in this category. The category stays while searching.
    await page.getByRole('search', { name: 'Search the shop' }).getByLabel('Search').fill('canvas')
    await page.getByRole('button', { name: 'Search' }).click()
    await expect(page.getByTestId('result-count')).toHaveText(
      '1 product in Tools & clay for “canvas”',
    )
    await expect(products).toContainText('Trimming tool set')
    await page.goto('/shop?q=ramen')
    await expect(page.getByTestId('result-count')).toHaveText('1 product for “ramen”')
    await expect(products).toHaveCount(1)
    await expect(products).toContainText('Breakfast bowl')
    await expect(page.getByRole('searchbox', { name: 'Search' })).toHaveValue('ramen')
    // The search also looks in the summary printed on a card: "porridge" is only in the
    // breakfast bowl's summary and "1240" only in the clay's.
    await page.goto('/shop?q=porridge')
    await expect(page.getByTestId('result-count')).toHaveText('1 product for “porridge”')
    await expect(products).toContainText('Breakfast bowl')
    await expect(products).toContainText('A deep bowl for porridge')
    await page.goto('/shop?q=1240')
    await expect(page.getByTestId('result-count')).toHaveText('1 product for “1240”')
    await expect(products).toContainText('Fires to 1240 °C')
    // A word from the draft's description finds nothing, and the search can be cleared.
    await page.goto('/shop?q=Draft%20products')
    await expect(page.getByTestId('result-count')).toHaveText('0 products for “Draft products”')
    await expect(page.getByText('Nothing on the shelves matches that.')).toBeVisible()
    await page.getByRole('link', { name: 'Clear' }).click()
    await expect(products).toHaveCount(6)

    // A draft product has no public page.
    const res = await page.goto('/shop/raku-tea-bowl-draft')
    expect(res?.status()).toBe(404)
  })

  test('a guest adds a glaze to the cart, changes it and tries a discount code', async ({
    page,
  }) => {
    await page.goto('/shop/speckled-mug')
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Speckled mug')
    await addToCart(page, { glaze: 'Cobalt', quantity: 2 })
    await expect(page.getByTestId('cart-link')).toHaveText('Cart (2)')

    await page.goto('/shop/breakfast-bowl')
    await addToCart(page, {})
    await page.getByTestId('add-to-cart').getByRole('link', { name: 'View cart' }).click()
    await page.waitForURL('**/shop/cart')

    const lines = page.getByTestId('cart-lines').getByRole('listitem')
    await expect(lines).toHaveCount(2)
    await expect(lines.first()).toContainText('Cobalt · €32 each')
    // The quantity selectors go up to what can be ordered: three Cobalt mugs are left, and the
    // bowl has more in stock than the ten a line may hold.
    await expect(
      page.getByLabel('Quantity of Speckled mug, Cobalt').getByRole('option'),
    ).toHaveCount(3)
    await expect(page.getByLabel('Quantity of Breakfast bowl').getByRole('option')).toHaveCount(10)
    const summary = page.getByTestId('order-summary')
    // 2 × €32 + €34 = €98: over the free-shipping threshold.
    await expect(summary).toContainText('€98')
    await expect(summary).toContainText('Free')

    await page.getByLabel('Quantity of Speckled mug, Cobalt').selectOption('1')
    await page.getByRole('button', { name: 'Update Speckled mug, Cobalt' }).click()
    await expect(summary).toContainText('€6.95')
    await expect(summary).toContainText('€72.95')
    await expect(page.getByText('Add €9 more for free shipping.')).toBeVisible()

    await page.getByLabel('Discount code').fill('nope')
    await page.getByRole('button', { name: 'Apply' }).click()
    await expect(page.getByText('We don’t know that code.')).toBeVisible()

    await page.getByLabel('Discount code').fill('welcome10')
    await page.getByRole('button', { name: 'Apply' }).click()
    await expect(page.getByTestId('coupon-applied')).toContainText('WELCOME10 takes €6.60 off.')
    await expect(summary).toContainText('€66.35')
    await expect(summary).toContainText('incl. 21% VAT')

    await page.getByRole('button', { name: 'Remove Breakfast bowl' }).click()
    await expect(lines).toHaveCount(1)
    await page.getByRole('button', { name: 'Remove Speckled mug, Cobalt' }).click()
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Your cart is empty')
    await expect(page.getByTestId('cart-link')).toHaveCount(0)
  })

  test('the product form keeps the chosen glaze after adding it to the cart', async ({ page }) => {
    await page.goto('/shop/speckled-mug')
    const form = page.getByTestId('add-to-cart')
    await addToCart(page, { glaze: 'Cobalt', quantity: 1 })

    // The radio button, the price on the button and the quantities on offer name one glaze.
    await expect(form.getByRole('radio', { name: /Cobalt/ })).toBeChecked()
    await expect(form.getByRole('radio', { name: /Oat/ })).not.toBeChecked()
    await expect(form.getByRole('button', { name: /^Add to cart/ })).toHaveText('Add to cart · €32')
    await expect(form.getByLabel('Quantity').locator('option')).toHaveCount(3)

    // A second click, without touching the form, adds the same glaze again.
    await form.getByRole('button', { name: /^Add to cart/ }).click()
    await expect(page.getByTestId('cart-link')).toContainText('Cart (2)')
    await page.goto('/shop/cart')
    const lines = page.getByTestId('cart-lines')
    await expect(lines).toContainText('Cobalt')
    await expect(lines).not.toContainText('Oat')
    await expect(lines.getByRole('listitem')).toHaveCount(1)
  })

  test('a guest whose email address Payload refuses gets the email field marked', async ({
    page,
  }) => {
    await page.goto('/shop/trimming-tool-set')
    await addToCart(page, {})
    await page.goto('/shop/checkout')
    await fillDelivery(page, '"><script>alert(1)</script>@example.com')
    await page.getByRole('button', { name: /^Pay / }).click()
    const form = page.getByTestId('checkout-form')
    await expect(form).toContainText('Enter an email address we can send your confirmation to.')
    // The alert above the button points at the field; it is not the general "Please try again".
    await expect(form).toContainText('Check the marked fields.')
    await expect(form).not.toContainText('Please try again')
    await expect(form.getByLabel('Email')).toHaveAttribute('aria-invalid', 'true')
  })

  test('an order page wraps a name without spaces on a phone', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/shop/trimming-tool-set')
    await addToCart(page, {})
    await page.goto('/shop/checkout')
    await fillDelivery(page, 'long-name@kiln.test')
    const name = 'W'.repeat(80)
    await page.getByTestId('checkout-form').getByLabel('First name').fill(name)
    await page.getByRole('button', { name: /^Pay / }).click()
    await payOnTestProvider(page, 'instant-success')
    await expect(page.getByTestId('order-result')).toContainText(name)
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    )
    expect(overflow).toBe(0)
  })

  test('a sold-out product cannot be added, and stock limits the quantity', async ({ page }) => {
    await page.goto('/shop/kiln-door-vase')
    const button = page.getByTestId('add-to-cart').getByRole('button')
    await expect(button).toHaveText('Sold out')
    await expect(button).toBeDisabled()

    await page.goto('/shop/speckled-mug')
    await page.getByRole('radio', { name: /Cobalt/ }).check()
    await expect(page.getByLabel('Quantity').getByRole('option')).toHaveCount(3)
  })

  test('each visitor has their own cart', async ({ page, browser }) => {
    await page.goto('/shop/trimming-tool-set')
    await addToCart(page, {})

    const other = await (await browser.newContext()).newPage()
    await other.goto('/shop/cart')
    await expect(other.getByRole('heading', { level: 1 })).toHaveText('Your cart is empty')
    await other.context().close()
  })

  test('a member’s cart follows the account, and a guest cart joins it on sign-in', async ({
    page,
    browser,
  }) => {
    // Browser A: a guest cart, then a new account. Signing up signs in, which merges the cart.
    await page.goto('/shop/trimming-tool-set')
    await addToCart(page, {})
    const email = await registerMember(page, 'Carla Cart')
    await page.goto('/shop/cart')
    await expect(page.getByTestId('cart-lines').locator(':scope > li')).toHaveCount(1)

    // Browser B: another guest cart, then the same member signs in there.
    const other = await (await browser.newContext()).newPage()
    await other.goto('/shop/breakfast-bowl')
    await addToCart(other, {})
    await signInWithForm(other, { email, password: 'e2e-password' }, '/shop/cart')
    await expect(other.getByTestId('cart-lines').locator(':scope > li')).toHaveCount(2)
    await expect(other.getByRole('link', { name: 'Cart (2)' }).first()).toBeVisible()

    // Browser A shows the same cart.
    await page.goto('/shop/cart')
    await expect(page.getByTestId('cart-lines').locator(':scope > li')).toHaveCount(2)

    // After signing out, browser B has an empty guest cart: the next person sees nothing.
    await other.goto('/account')
    await other.getByRole('button', { name: 'Sign out' }).click()
    await other.waitForURL((url) => url.pathname === '/')
    await other.goto('/shop/cart')
    await expect(other.getByRole('heading', { level: 1 })).toHaveText('Your cart is empty')

    // A guest who then adds something in browser B gets a cart of their own; the member's cart
    // in browser A is unchanged.
    await other.goto('/shop/trimming-tool-set')
    await addToCart(other, {})
    await other.goto('/shop/cart')
    await expect(other.getByTestId('cart-lines').locator(':scope > li')).toHaveCount(1)
    await page.goto('/shop/cart')
    await expect(page.getByTestId('cart-lines').locator(':scope > li')).toHaveCount(2)
    await expect(page.getByRole('link', { name: 'Cart (2)' }).first()).toBeVisible()
    await other.context().close()
  })

  test('an applied discount code stays when the visitor browses on', async ({ page }) => {
    await page.goto('/shop/trimming-tool-set')
    await addToCart(page, {})
    await page.goto('/shop/cart')
    await page.getByLabel('Discount code').fill('FREESHIP')
    await page.getByRole('button', { name: 'Apply' }).click()
    await expect(page.getByTestId('coupon-applied')).toBeVisible()

    // Keep browsing, then come back to the cart, or open checkout directly.
    await page.goto('/shop')
    await page.goto('/shop/cart')
    await expect(page.getByTestId('coupon-applied')).toContainText('FREESHIP')
    await page.goto('/shop/checkout')
    await page.waitForURL('**/shop/checkout?code=FREESHIP')
    // The tool set is below the free-shipping amount, so only the code makes shipping free.
    await expect(page.getByTestId('order-summary')).toContainText('ShippingFree')

    // Clearing the field forgets the code.
    await page.goto('/shop/cart')
    await page.getByLabel('Discount code').fill('')
    await page.getByRole('button', { name: 'Apply' }).click()
    await expect(page.getByTestId('coupon-applied')).toHaveCount(0)
    await page.goto('/shop/cart')
    await expect(page.getByTestId('coupon-applied')).toHaveCount(0)
  })

  test('a guest checks out with a discount code, pays and sees the confirmation', async ({
    page,
    browser,
    playwright,
    baseURL,
  }) => {
    await page.goto('/shop/speckled-mug')
    await addToCart(page, { glaze: 'Celadon', quantity: 2 })
    await page.goto('/shop/cart')
    await page.getByLabel('Discount code').fill('WELCOME10')
    await page.getByRole('button', { name: 'Apply' }).click()
    await expect(page.getByTestId('coupon-applied')).toBeVisible()
    await page.getByRole('link', { name: 'Checkout' }).click()
    await page.waitForURL('**/shop/checkout?code=WELCOME10')

    await expect(page.getByTestId('checkout-lines')).toContainText('2 × Speckled mug · Celadon')
    const summary = page.getByTestId('order-summary')
    await expect(summary).toContainText('WELCOME10')
    await expect(summary).toContainText('€57.35')
    await expect(page.getByText('Checking out as a guest.')).toBeVisible()

    // The server checks the form: an empty one comes back with a message per field.
    await page.getByRole('button', { name: 'Pay €57.35' }).click()
    await expect(page.getByText('Enter your first name.')).toBeVisible()
    await expect(page.getByText('Enter an email address')).toBeVisible()

    const email = `guest-${Date.now()}@kiln.test`
    await fillDelivery(page, email)
    await page.getByRole('button', { name: 'Pay €57.35' }).click()
    await page.waitForURL(/\/api\/payload-billing\/test\/payment\/test_pay_/)
    await expect(page.locator('.amount')).toHaveText('EUR 57.35')
    await payOnTestProvider(page, 'instant-success')

    await expect(page.getByTestId('order-heading')).toHaveText('Thank you, your order is in!')
    const result = page.getByTestId('order-result')
    await expect(result).toContainText('Paid')
    await expect(result).toContainText('2 × Speckled mug (Celadon)')
    await expect(result).toContainText('−€5.60')
    await expect(result).toContainText('€57.35')
    await expect(result).toContainText('Guus Gast')
    await expect(result).toContainText(email)
    await expect(page.getByTestId('cart-link')).toHaveCount(0)

    // What lets the guest in is a cookie for this order only, which scripts cannot read and
    // which holds no token.
    const url = new URL(page.url())
    expect(url.search).toBe('')
    const grant = (await page.context().cookies()).find((c) => c.name === 'kiln_order')
    expect(grant).toMatchObject({ httpOnly: true, path: url.pathname, sameSite: 'Lax' })
    expect(grant?.value).toMatch(/^\d{13}\.[A-Za-z0-9_-]{43}$/)
    await page.reload()
    await expect(page.getByTestId('order-result')).toContainText('Paid')

    // Without it the order does not exist for anyone else, and not through the API.
    const stranger = await (await browser.newContext()).newPage()
    expect((await stranger.goto(url.pathname))?.status()).toBe(404)
    expect((await stranger.goto(`${url.pathname}?t=${'0'.repeat(43)}`))?.status()).toBe(404)
    const api = await stranger.request.get('/api/orders')
    expect(api.status()).toBe(403)

    // An admin reads the payment and the confirmation email, and finds the return link and a
    // placeholder: nothing that opens the order for someone who is not signed in.
    const number = (await page.getByTestId('order-number').textContent())!.trim()
    const admin = await adminApi(playwright, baseURL)
    try {
      const payments = (await (
        await admin.get(`/api/payments?where[description][contains]=${number}&depth=2`)
      ).json()) as { docs: Array<{ redirectUrl: string; returnToken: string }> }
      expect(payments.docs).toHaveLength(1)
      expect(payments.docs[0].redirectUrl).toBe(
        `/shop/orders/return?t=${payments.docs[0].returnToken}`,
      )
      let stored = ''
      await expect(async () => {
        const emails = await admin.get(
          `/api/emails?where[subject][contains]=${number}&where[status][equals]=sent&depth=2`,
        )
        const outbox = await admin.get(`/api/mail-outbox?where[subject][contains]=${number}`)
        // The `emails` document holds the mailing plugin's placeholder for the token, in the
        // HTML and the text part; the outbox holds a readable one in both, never the plugin's.
        const queued = await emails.text()
        const captured = await outbox.text()
        stored = queued + captured
        expect(
          queued.match(/\?t=~~send-time\.orderToken\.[0-9a-f]+~~/g)?.length,
        ).toBeGreaterThanOrEqual(2)
        expect(captured.match(/\?t=sent-only-to-the-customer/g)?.length).toBeGreaterThanOrEqual(2)
        expect(captured).not.toContain('send-time')
      }).toPass({ timeout: 30_000 })
      expect(stored).not.toMatch(new RegExp(`/shop/orders/${number}\\?t=[A-Za-z0-9_-]{43}`))

      // The return link itself lets a browser in, as it does for a customer whose bank sends
      // them back in another browser; a made-up one leads nowhere.
      expect((await stranger.goto(`/shop/orders/return?t=${'0'.repeat(32)}`))?.status()).toBe(404)
      await stranger.goto(payments.docs[0].redirectUrl)
      await stranger.waitForURL(`**${url.pathname}`)
      await expect(stranger.getByTestId('order-result')).toContainText('Paid')
    } finally {
      await admin.dispose()
      await stranger.context().close()
    }
  })

  test('a member’s order shows up in their account, is confirmed by email and ships', async ({
    page,
    browser,
  }) => {
    await registerMember(page, 'Noor Winkel')
    await page.goto('/shop/breakfast-bowl')
    await addToCart(page, { quantity: 3 })
    await page.goto('/shop/cart')
    // 3 × €34 = €102: free shipping. WELCOME10 takes €10.20 off.
    await page.getByLabel('Discount code').fill('WELCOME10')
    await page.getByRole('button', { name: 'Apply' }).click()
    await expect(page.getByTestId('coupon-applied')).toBeVisible()
    await page.getByRole('link', { name: 'Checkout' }).click()
    await expect(page.getByText(/Signed in as e2e-/)).toBeVisible()
    const form = page.getByTestId('checkout-form')
    await expect(form.getByLabel('Email')).toHaveCount(0)
    await expect(form.getByLabel('First name')).toHaveValue('Noor')
    await fillDelivery(page)
    await page.getByRole('button', { name: 'Pay €91.80' }).click()
    await payOnTestProvider(page, 'instant-success')
    await expect(page.getByTestId('order-heading')).toHaveText('Thank you, your order is in!')
    const number = (await page.getByTestId('order-number').textContent())!.trim()
    // The order page names the discount code, which comes with the plugin's order result.
    await expect(page.getByTestId('order-summary')).toContainText('Discount WELCOME10')

    await page.getByRole('link', { name: 'View invoice' }).click()
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(/^INV-\d{4}-\d{4}$/)
    const invoice = page.getByRole('article')
    await expect(invoice).toContainText('Noor Winkel')
    // The line keeps its normal price; the coupon is the invoice's discount.
    await expect(invoice.getByRole('row', { name: /Breakfast bowl/ })).toContainText('€102')
    await expect(invoice.getByTestId('invoice-discount')).toContainText('−€10.20')
    await expect(invoice.getByRole('row', { name: /Total/ })).toContainText('€91.80')

    await page.goto('/account')
    const orders = page.getByTestId('orders')
    await expect(orders.getByRole('listitem')).toHaveCount(1)
    await expect(orders).toContainText('3 × Breakfast bowl')
    await expect(orders).toContainText(number)
    await expect(orders).toContainText('Paid')
    await expect(page.getByTestId('payments')).toContainText(`Shop order ${number}`)

    // The member reaches their order without the token.
    await orders.getByRole('link').click()
    await page.waitForURL(`**/shop/orders/${number}`)
    await expect(page.getByTestId('order-result')).toContainText('Paid')

    // payload-mailing: the confirmation arrives in the demo mailbox (the mail queue runs every
    // five seconds). The member it was sent to sees the working link back to the order.
    await expect(async () => {
      await page.goto('/mailbox')
      await expect(
        page
          .getByRole('list', { name: 'Captured emails' })
          .getByRole('link', { name: `Your Kiln & Co. order ${number}` }),
      ).toBeVisible({ timeout: 1000 })
    }).toPass({ timeout: 30_000 })
    await page.getByRole('link', { name: `Your Kiln & Co. order ${number}` }).click()
    const email = page.frameLocator('iframe[title^="Email:"]')
    await expect(email.getByText('Thank you, Guus')).toBeVisible()
    await expect(email.getByText('Items: 3 × Breakfast bowl')).toBeVisible()
    await expect(email.getByRole('link', { name: 'Follow your order' })).toHaveAttribute(
      'href',
      new RegExp(`/shop/orders/${number}\\?t=[A-Za-z0-9_-]{43}$`),
    )

    const orderLink = (await email
      .getByRole('link', { name: 'Follow your order' })
      .getAttribute('href'))!
    const signedOut = await (await browser.newContext()).newPage()
    await signedOut.goto(new URL(orderLink).pathname + new URL(orderLink).search)
    await expect(signedOut.getByTestId('order-number')).toHaveText(number)
    await signedOut.context().close()

    // An admin opening the same message in the mailbox sees the link without its token.
    const admin = await (await browser.newContext()).newPage()
    await signInToAdmin(admin)
    await admin.goto('/mailbox')
    await admin
      .getByRole('list', { name: 'Captured emails' })
      .getByRole('link', { name: `Your Kiln & Co. order ${number}` })
      .click()
    await expect(
      admin
        .frameLocator('iframe[title^="Email:"]')
        .getByRole('link', { name: 'Follow your order' }),
    ).toHaveAttribute('href', new RegExp(`/shop/orders/${number}\\?t=sent-only-to-the-customer$`))

    // The same message in the admin panel's Dev outbox: its preview shows the link the same
    // way, and neither the token nor the mailing plugin's placeholder for it.
    const captured = (await (
      await admin.request.get(`/api/mail-outbox?where[subject][contains]=${number}&depth=0&limit=1`)
    ).json()) as { docs: Array<{ id: number; html: string; text: string }> }
    expect(captured.docs).toHaveLength(1)
    expect(captured.docs[0].html + captured.docs[0].text).not.toContain('send-time')
    await admin.goto(`/admin/collections/mail-outbox/${captured.docs[0].id}`)
    const preview = admin.frameLocator('iframe[title="Email preview"]')
    await expect(preview.getByText('Thank you, Guus')).toBeVisible()
    await expect(preview.getByRole('link', { name: 'Follow your order' })).toHaveAttribute(
      'href',
      new RegExp(`/shop/orders/${number}\\?t=sent-only-to-the-customer$`),
    )
    await expect(preview.locator('body')).not.toContainText('send-time')

    // payload-notifications: the admin ships the order and the member hears about it.
    const found = await admin.request.get(
      `/api/orders?where[orderNumber][equals]=${number}&depth=0`,
    )
    const { docs } = (await found.json()) as { docs: Array<{ id: number }> }
    const shipped = await admin.request.patch(`/api/orders/${docs[0].id}`, {
      data: {
        status: 'shipped',
        trackingNumber: '3SKILN0042',
        trackingUrl: 'https://carrier.example/track/3SKILN0042',
      },
    })
    expect(shipped.ok()).toBe(true)
    await admin.context().close()

    await page.goto('/account')
    await expect(page.getByRole('region', { name: /^Notifications/ })).toContainText(
      'Your order has shipped',
    )
    await expect(page.getByTestId('orders')).toContainText('Shipped')
    // The notification and the shipped email link the tracking number to the same page.
    await expect(
      page
        .getByRole('region', { name: /^Notifications/ })
        .getByRole('link', { name: '3SKILN0042' }),
    ).toHaveAttribute('href', 'https://carrier.example/track/3SKILN0042')
    await expect(async () => {
      await page.goto('/mailbox')
      await expect(
        page
          .getByRole('list', { name: 'Captured emails' })
          .getByRole('link', { name: `Your Kiln & Co. order ${number} has shipped` }),
      ).toBeVisible({ timeout: 1000 })
    }).toPass({ timeout: 30_000 })
    await page.getByRole('link', { name: `Your Kiln & Co. order ${number} has shipped` }).click()
    const shippedEmail = page.frameLocator('iframe[title^="Email:"]')
    await expect(shippedEmail.getByText('Tracking number: 3SKILN0042')).toBeVisible()
    await expect(shippedEmail.getByRole('link', { name: '3SKILN0042' })).toHaveAttribute(
      'href',
      'https://carrier.example/track/3SKILN0042',
    )
    await page.goto(`/shop/orders/${number}`)
    await expect(page.getByTestId('order-heading')).toHaveText('Your order is on its way')
    // The tracking number links to the carrier's page that staff entered, in a new tab.
    const tracking = page.getByTestId('order-result').getByRole('link', { name: /3SKILN0042/ })
    await expect(tracking).toHaveAttribute('href', 'https://carrier.example/track/3SKILN0042')
    await expect(tracking).toHaveAttribute('target', '_blank')
    await expect(tracking).toHaveAttribute('rel', 'noopener noreferrer')

    // The invoice of a shop order names the address it was billed to.
    await page.getByRole('link', { name: 'View invoice' }).click()
    await page.waitForURL(/\/account\/invoices\/\d+$/)
    const billedTo = page.getByTestId('invoice-billed-to')
    await expect(billedTo).toContainText('Vloedlijnpad 7')
    await expect(billedTo).toContainText('2042 SD Zandvoort, Netherlands')
    await expect(page.getByTestId('invoice-status')).toHaveText('Paid')
    await expect(page.getByTestId('invoice-date')).toContainText('Paid')
  })

  test('the invoice of a member’s declined order reads "Void" and has no due date', async ({
    page,
  }) => {
    await registerMember(page, 'Vera Void')
    await page.goto('/shop/trimming-tool-set')
    await addToCart(page, {})
    await page.goto('/shop/checkout')
    await fillDelivery(page)
    await page.getByRole('button', { name: /^Pay / }).click()
    await payOnTestProvider(page, 'declined-payment')
    await expect(page.getByTestId('order-result')).toContainText('Cancelled')

    await page.goto('/account')
    const listed = page.getByTestId('invoices').getByRole('listitem')
    await expect(listed).toHaveCount(1)
    await expect(listed).toContainText('Void')
    await listed.getByRole('link').first().click()
    await page.waitForURL(/\/account\/invoices\/\d+$/)
    // The same word as in the list, and nothing to pay by: the invoice is no longer owed.
    await expect(page.getByTestId('invoice-status')).toHaveText('Void')
    await expect(page.getByRole('article')).not.toContainText('Due')
    await expect(page.getByTestId('invoice-date')).toHaveCount(0)
  })

  test('a declined payment cancels the order and the items can go back in the cart', async ({
    page,
  }) => {
    await page.goto('/shop/trimming-tool-set')
    await addToCart(page, {})
    await page.goto('/shop/checkout')
    await fillDelivery(page, 'declined@kiln.test')
    await page.getByRole('button', { name: /^Pay / }).click()
    await payOnTestProvider(page, 'declined-payment')

    await expect(page.getByTestId('order-heading')).toHaveText('Your payment didn’t go through')
    await expect(page.getByTestId('order-result')).toContainText('Cancelled')
    await expect(page.getByTestId('order-result')).toContainText('Nothing was charged')
    await page.getByRole('button', { name: 'Put it back in my cart' }).click()
    await page.waitForURL('**/shop/cart')
    await expect(page.getByTestId('cart-lines')).toContainText('Trimming tool set')
  })

  test('a payment that arrives after the order was cancelled is refunded, and the order page says so', async ({
    page,
  }) => {
    await page.goto('/shop/trimming-tool-set')
    await addToCart(page, {})
    await page.goto('/shop/checkout')
    await fillDelivery(page, 'latepay@kiln.test')
    await page.getByRole('button', { name: /^Pay / }).click()
    await page.waitForURL(/\/api\/payload-billing\/test\/payment\/test_pay_/)
    const checkoutUrl = page.url()
    await payOnTestProvider(page, 'declined-payment')
    await expect(page.getByTestId('order-heading')).toHaveText('Your payment didn’t go through')
    const orderUrl = page.url()

    // The provider's page is opened again and this time the payment goes through.
    await page.goto(checkoutUrl)
    await payOnTestProvider(page, 'instant-success')
    // The refund may be sent by a job a moment later, so the page is reloaded until it shows.
    await expect(async () => {
      await page.goto(orderUrl)
      await expect(page.getByTestId('order-heading')).toHaveText('Your payment was refunded', {
        timeout: 1_000,
      })
    }).toPass({ timeout: 30_000 })
    await expect(page.getByTestId('order-result')).toContainText(
      'arrived after the order was cancelled',
    )
    await expect(page.getByTestId('order-result')).not.toContainText('Nothing was charged')
  })

  test('putting a declined order back in the cart brings its discount code back', async ({
    page,
  }) => {
    await page.goto('/shop/trimming-tool-set')
    await addToCart(page, {})
    await page.goto('/shop/cart?code=FREESHIP')
    await page.getByRole('link', { name: 'Checkout' }).click()
    await fillDelivery(page, 'declined-code@kiln.test')
    await page.getByRole('button', { name: /^Pay / }).click()
    await payOnTestProvider(page, 'declined-payment')
    await expect(page.getByTestId('order-heading')).toHaveText('Your payment didn’t go through')

    await page.getByRole('button', { name: 'Put it back in my cart' }).click()
    await page.waitForURL('**/shop/cart?code=FREESHIP')
    await expect(page.getByTestId('coupon-applied')).toContainText('FREESHIP')
  })

  test('an admin refunds an order from its edit view, which restocks it', async ({
    page,
    browser,
  }) => {
    await page.goto('/shop/stoneware-clay-5-kg')
    await addToCart(page, { quantity: 2 })
    await page.goto('/shop/checkout')
    await fillDelivery(page, 'refund@kiln.test')
    await page.getByRole('button', { name: /^Pay / }).click()
    await payOnTestProvider(page, 'instant-success')
    await expect(page.getByTestId('order-result')).toContainText('Paid')
    const number = (await page.getByTestId('order-number').textContent())!.trim()

    const admin = await (await browser.newContext()).newPage()
    await signInToAdmin(admin)
    const found = await admin.request.get(
      `/api/orders?where[orderNumber][equals]=${number}&depth=0`,
    )
    const { docs } = (await found.json()) as {
      docs: Array<{ id: number; status: string; items: Array<{ product: number }> }>
    }
    expect(docs[0].status).toBe('processing')
    const stock = async () =>
      (
        (await (await admin.request.get(`/api/products/${docs[0].items[0].product}`)).json()) as {
          inventory: { quantity: number }
        }
      ).inventory.quantity
    const held = await stock()

    await admin.goto(`/admin/collections/orders/${docs[0].id}`)
    admin.once('dialog', (dialog) => dialog.accept())
    await admin.getByRole('button', { name: 'Refund order' }).click()
    // The button of the billing entry reloads the edit view once the refund is made.
    await expect(admin.getByRole('button', { name: 'Refund order' })).toBeHidden()
    await expect.poll(stock).toBe(held + 2)
    await admin.context().close()

    await page.reload()
    await expect(page.getByTestId('order-heading')).toHaveText('This order was refunded')
    await expect(page.getByTestId('order-result')).toContainText('Refunded')
  })

  test('shows the Shop showcase section live', async ({ page }) => {
    await page.goto('/showcase#ecommerce')
    const section = page.locator('#ecommerce')
    await expect(section.getByText('Live', { exact: true })).toBeVisible()
    const demo = section.getByTestId('ecommerce-showcase')
    await expect(demo.getByRole('heading', { name: 'Order something' })).toBeVisible()
    await expect(demo).toContainText('WELCOME10')
    await expect(demo).toContainText('Products for sale')
    // The order's path through the five other plugins is closed until the visitor asks for it.
    const steps = section.getByRole('heading', { name: 'What happens to an order' })
    await expect(steps).toBeHidden()
    await section.getByText('How it is wired').click()
    await expect(steps).toBeVisible()
    await section.getByRole('link', { name: 'Visit the shop' }).click()
    await page.waitForURL('**/shop')
  })

  test(
    'the shop disappears while its flag is off',
    { tag: '@site-wide' },
    async ({ page, playwright, baseURL }) => {
      const api = await adminApi(playwright, baseURL)
      const nav = page.getByRole('navigation', { name: 'Main' }).first()
      try {
        await setShopFlag(api, false)
        await page.goto('/')
        await expect(nav.getByRole('link', { name: 'Shop', exact: true })).toHaveCount(0)
        for (const path of ['/shop', '/shop/speckled-mug', '/shop/cart', '/shop/checkout']) {
          expect((await page.goto(path))?.status(), path).toBe(404)
        }
      } finally {
        await setShopFlag(api, true)
        await api.dispose()
      }
      await page.goto('/')
      await expect(nav.getByRole('link', { name: 'Shop', exact: true })).toBeVisible()
    },
  )
})
