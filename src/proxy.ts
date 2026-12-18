import { NextResponse, type NextRequest } from 'next/server'

import {
  COUPON_COOKIE,
  COUPON_COOKIE_MAX_AGE,
  COUPON_PATHS,
  normaliseCookieCode,
} from '@/lib/couponCookie'
import { VISITOR_COOKIE, VISITOR_COOKIE_MAX_AGE } from '@/lib/experiments'
import { HSTS_HEADER, servedOverHttps } from '@/lib/siteOrigin'

/** The Payload admin panel: it gets the HSTS header, and no visitor id. */
const isAdminPanel = (pathname: string): boolean => /^\/admin(\/|$)/.test(pathname)

/**
 * Keeps the discount code of the cart and checkout pages (`?code=`) in a cookie, so it is not
 * lost when the visitor browses on. A visit with `?code=` stores the code, or forgets it when the
 * field was cleared; a visit without one is redirected to the same page with the stored code.
 * Whether the code is valid is up to the pages, which explain a code that does not apply. Returns
 * null for every other page and for a visitor without a visitor id yet, who has no cart either.
 */
const rememberCoupon = (request: NextRequest, https: boolean): NextResponse | null => {
  const { pathname, searchParams } = request.nextUrl
  if (!COUPON_PATHS.includes(pathname) || !request.cookies.get(VISITOR_COOKIE)?.value) return null
  const stored = normaliseCookieCode(request.cookies.get(COUPON_COOKIE)?.value)
  if (!searchParams.has('code')) {
    if (!stored) return null
    const url = request.nextUrl.clone()
    url.searchParams.set('code', stored)
    return NextResponse.redirect(url)
  }
  // A link prefetch is not a visit: the cart page prefetches its checkout link, which carries
  // the code, and that request must not store the code again after the visitor cleared it.
  if (request.headers.has('next-router-prefetch')) return null
  const code = normaliseCookieCode(searchParams.get('code'))
  if (code === stored) return null
  const response = NextResponse.next()
  response.cookies.set(COUPON_COOKIE, code, {
    httpOnly: true,
    sameSite: 'lax',
    secure: https,
    path: '/',
    maxAge: code ? COUPON_COOKIE_MAX_AGE : 0,
  })
  return response
}

/**
 * Runs before every page of the site and of the admin panel.
 *
 * Gives every browser a random visitor id (`kiln_vid`) on its first view of a site page.
 * Feature-flag experiments and rollouts bucket on it (see src/lib/flags.ts), which keeps a
 * visitor's homepage hero variant the same across visits, and the shop cart is stored under it.
 * Server components cannot set cookies, so this runs as the Next.js proxy; the new id is also
 * written into the forwarded request so the very first render already sees it.
 *
 * On a site with an https address it also adds the Strict-Transport-Security header
 * (`HSTS_HEADER` in src/lib/siteOrigin.ts). `headers()` in next.config.ts cannot do that: it is
 * worked out when the site is built, and the Docker image is built before its address is known.
 */
export function proxy(request: NextRequest) {
  const https = servedOverHttps()
  const withHsts = (response: NextResponse): NextResponse => {
    if (https) response.headers.set('Strict-Transport-Security', HSTS_HEADER)
    return response
  }
  const coupon = rememberCoupon(request, https)
  if (coupon) return withHsts(coupon)
  if (isAdminPanel(request.nextUrl.pathname) || request.cookies.get(VISITOR_COOKIE)?.value) {
    return withHsts(NextResponse.next())
  }

  const visitorId = crypto.randomUUID()
  request.cookies.set(VISITOR_COOKIE, visitorId)
  const response = NextResponse.next({ request: { headers: request.headers } })
  response.cookies.set(VISITOR_COOKIE, visitorId, {
    httpOnly: true,
    sameSite: 'lax',
    secure: https,
    path: '/',
    maxAge: VISITOR_COOKIE_MAX_AGE,
  })
  return withHsts(response)
}

export const config = {
  // Pages of the site and of the admin panel: not the API, Next.js assets, or files with an
  // extension.
  matcher: ['/((?!api|_next|.*\\..*).*)'],
}
