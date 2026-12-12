import { createHmac, timingSafeEqual } from 'crypto'

/**
 * How a shop order's access token is kept out of everything staff can read.
 *
 * The token (`orders.accessToken`, from @xtr-dev/payload-ecommerce) opens an order page without
 * signing in. The plugin hides the field itself from the API and the admin panel for everyone,
 * admins included, so the site must not copy it into documents that admins can read. Two things
 * here make that possible:
 *
 * - **Order grants.** A visitor who just placed or paid an order gets a short-lived, signed,
 *   httpOnly cookie for that one order instead of a link with the token. The cookie holds an
 *   expiry time and a signature, never the token, so nothing that issues it (the checkout action,
 *   the payment return route) has to store or reveal the token.
 * - **No token in stored mail.** The `emails` collection never holds it: the token is a send-time
 *   variable of the mailing plugin, filled in while the message is handed to the mail transport
 *   (`resolveOrderToken` in src/plugins/mailing.ts). The demo outbox stores what the transport
 *   received, so the token is taken out again there and a readable placeholder is left in its
 *   place. The helpers for that placeholder are below.
 *
 * Everything here is a pure function, so it can be used from hooks, pages and tests alike.
 */

/** Name of the cookie that carries an order grant. Its `Path` is the order's own page. */
export const ORDER_GRANT_COOKIE = 'kiln_order'

/**
 * How long an order grant lasts, in seconds. Long enough to pay, come back and watch the payment
 * settle; after that a guest uses the link in their confirmation email.
 */
export const ORDER_GRANT_TTL_SECONDS = 60 * 60

/** The path of an order's page. On its own it only opens for the member who placed the order. */
export const orderPath = (order: { orderNumber?: string | null }): string =>
  `/shop/orders/${encodeURIComponent(order.orderNumber ?? '')}`

const signature = (secret: string, orderNumber: string, expiresAt: number): string =>
  createHmac('sha256', secret).update(`order-grant:${orderNumber}:${expiresAt}`).digest('base64url')

/**
 * The value of an order grant cookie: `<expiry in ms>.<signature>`. The signature covers the
 * order number, so a grant for one order is worthless for any other.
 */
export const signOrderGrant = (
  secret: string,
  orderNumber: string,
  now: number = Date.now(),
): string => {
  const expiresAt = now + ORDER_GRANT_TTL_SECONDS * 1000
  return `${expiresAt}.${signature(secret, orderNumber, expiresAt)}`
}

/** Whether a cookie value is an unexpired grant for this order, signed with this secret. */
export const verifyOrderGrant = (
  secret: string,
  orderNumber: unknown,
  value: unknown,
  now: number = Date.now(),
): boolean => {
  if (typeof orderNumber !== 'string' || typeof value !== 'string') return false
  const match = /^(\d{13,16})\.([A-Za-z0-9_-]{43})$/.exec(value)
  if (!match) return false
  const expiresAt = Number(match[1])
  if (expiresAt <= now) return false
  const expected = Buffer.from(signature(secret, orderNumber, expiresAt))
  const given = Buffer.from(match[2])
  return expected.length === given.length && timingSafeEqual(expected, given)
}

/**
 * The cookie that lets this browser open one order's page for the next hour. It is httpOnly and
 * scoped to that page's path, so scripts cannot read it and it is not sent with any other
 * request. `secure` should be true whenever the site is served over https.
 */
export const orderGrantCookie = (
  secret: string,
  orderNumber: string,
  { secure = false }: { secure?: boolean } = {},
) => ({
  name: ORDER_GRANT_COOKIE,
  value: signOrderGrant(secret, orderNumber),
  httpOnly: true,
  sameSite: 'lax' as const,
  secure,
  path: orderPath({ orderNumber }),
  maxAge: ORDER_GRANT_TTL_SECONDS,
})

/**
 * What stands in for the access token in the demo outbox's copy of an order email, so a stored
 * link reads `…?t=sent-only-to-the-customer`. The `emails` collection does not use it: there the
 * mailing plugin stores its own signed placeholder for the send-time variable.
 */
export const ORDER_TOKEN_PLACEHOLDER = 'sent-only-to-the-customer'

/** An order page link's query string with a real access token: 43 URL-safe characters. */
const TOKEN_IN_LINK = /(\/shop\/orders\/[A-Za-z0-9-]{1,60}\?t=)[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/g

const PLACEHOLDER_IN_LINK = new RegExp(
  `(/shop/orders/([A-Za-z0-9-]{1,60})\\?t=)${ORDER_TOKEN_PLACEHOLDER}`,
  'g',
)

/** The numbers of the orders whose links in this body have a placeholder for the token. */
export const ordersWithPlaceholder = (body: string): string[] => [
  ...new Set([...body.matchAll(PLACEHOLDER_IN_LINK)].map((match) => match[2])),
]

/**
 * Puts an order's real token back into its links in an outbox copy of an email body, for the
 * mailbox of the customer it was sent to (src/lib/mailbox.ts). Only links to that order
 * are touched, and only the `?t=` value, so text a customer typed (a name, an address) can never
 * turn into a token.
 */
export const fillOrderLinks = (body: string, orderNumber: string, token: string): string =>
  body.replace(PLACEHOLDER_IN_LINK, (link, prefix: string, number: string) =>
    number === orderNumber ? `${prefix}${token}` : link,
  )

/** Replaces the token of every order link in a body with the placeholder. */
export const redactOrderLinks = (body: string): string =>
  body.replace(TOKEN_IN_LINK, `$1${ORDER_TOKEN_PLACEHOLDER}`)
