/**
 * The discount code a visitor applied on the cart. The cart and checkout pages read the code
 * from `?code=`, which is lost when the visitor browses on or opens checkout another way, so the
 * proxy (src/proxy.ts) also keeps it in this cookie and puts it back in the address. It lives in
 * its own module because the proxy must not import the shop code, which loads Payload.
 */
export const COUPON_COOKIE = 'kiln_coupon'

/** How long an applied code is remembered: as long as a cart is kept (30 days). */
export const COUPON_COOKIE_MAX_AGE = 30 * 24 * 60 * 60

/** The pages that take a discount code in `?code=`. */
export const COUPON_PATHS = ['/shop/cart', '/shop/checkout']

/** The same limit the cart and checkout pages apply to a typed code. */
export const normaliseCookieCode = (value: string | null | undefined): string =>
  (value ?? '').trim().slice(0, 40)
