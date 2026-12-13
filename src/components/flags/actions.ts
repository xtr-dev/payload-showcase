'use server'

import { cookies } from 'next/headers'

import {
  EXPERIMENT_NAMES,
  isVariant,
  previewCookie,
  VISITOR_COOKIE,
  VISITOR_COOKIE_MAX_AGE,
} from '@/lib/experiments'
import { getPayloadClient } from '@/lib/payload'
import { moveCartSession, toCartSession } from '@/lib/shop'
import { servedOverHttps } from '@/lib/siteOrigin'

/**
 * Server actions behind the feature-flags debug panel on /showcase. Setting cookies in a server
 * action makes Next.js re-render the page, so the panel and the header show the new state at once.
 *
 * Both set cookies in the visitor's own browser. The only thing they write on the server is the
 * session id of this browser's own shop cart, so they are the one set of actions that does not
 * refuse the read-only viewer account.
 */

/** Pins the homepage hero to variant `a` or `b` for this browser (not counted in the results). */
export async function previewHeroVariant(formData: FormData): Promise<void> {
  const variant = formData.get('variant')
  if (!isVariant(variant)) return
  ;(await cookies()).set(previewCookie('home-hero'), variant, {
    httpOnly: true,
    sameSite: 'lax',
    secure: servedOverHttps(),
    path: '/',
  })
}

/**
 * Drops every preview and gives the browser a fresh visitor id, so it is bucketed again for the
 * hero experiment and the visitor-based rollouts.
 *
 * The shop cart is stored under the same cookie (`toCartSession` in src/lib/shop.ts), so the
 * cart moves to the new id. Without that the reset would empty the visitor's cart and leave the
 * old one in the database where no browser can reach it.
 */
export async function resetAssignment(): Promise<void> {
  const jar = await cookies()
  for (const experiment of EXPERIMENT_NAMES) jar.delete(previewCookie(experiment))
  const visitorId = crypto.randomUUID()
  const cartSession = toCartSession(jar.get(VISITOR_COOKIE)?.value)
  if (cartSession) await moveCartSession(await getPayloadClient(), cartSession, visitorId)
  jar.set(VISITOR_COOKIE, visitorId, {
    httpOnly: true,
    sameSite: 'lax',
    secure: servedOverHttps(),
    path: '/',
    maxAge: VISITOR_COOKIE_MAX_AGE,
  })
}
