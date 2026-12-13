import { NextResponse, type NextRequest } from 'next/server'

import { VISITOR_COOKIE, VISITOR_COOKIE_MAX_AGE } from '@/lib/experiments'
import { HSTS_HEADER, servedOverHttps } from '@/lib/siteOrigin'

/** The Payload admin panel: it gets the HSTS header, and no visitor id. */
const isAdminPanel = (pathname: string): boolean => /^\/admin(\/|$)/.test(pathname)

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
