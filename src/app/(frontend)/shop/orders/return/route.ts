import { cookies } from 'next/headers'
import { notFound, redirect } from 'next/navigation'
import type { NextRequest } from 'next/server'

import { siteOrigin } from '@/lib/checkout'
import { isEnabled } from '@/lib/flags'
import { orderGrantCookie, orderPath } from '@/lib/orderLinks'
import { getPayloadClient } from '@/lib/payload'
import { getOrderForPaymentReturn } from '@/lib/shop'

/**
 * `GET /shop/orders/return?t={returnToken}`: where the payment provider sends a shop customer
 * after paying (or giving up).
 *
 * The link carries the billing plugin's return token for the payment, not the order's access
 * token, because the URL is stored on the payment and handed to the provider. The payment is
 * looked up by that token here, on the server, and the browser is sent on to the plain order page
 * with a grant cookie for that one order: httpOnly, limited to the order page's path, valid for an
 * hour and holding only an expiry time and a signature. The order's access token is never part of
 * a URL, a cookie or a stored document on this route.
 *
 * This is a route handler rather than a page because a page cannot set cookies. A return link
 * older than a day still leads to the order page, but without a grant: the member who placed the
 * order sees it when signed in, and a guest uses the link from their confirmation email.
 */
export async function GET(request: NextRequest): Promise<never> {
  if (!(await isEnabled('shop'))) notFound()
  const payload = await getPayloadClient()
  const found = await getOrderForPaymentReturn(payload, request.nextUrl.searchParams.get('t'))
  if (!found) notFound()
  if (found.grant) {
    ;(await cookies()).set(
      orderGrantCookie(payload.secret, found.orderNumber, {
        secure: siteOrigin().startsWith('https://'),
      }),
    )
  }
  redirect(orderPath(found))
}
