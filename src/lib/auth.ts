import { headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { cache } from 'react'

import { isViewerUser } from '@/access'
import type { User } from '@/payload-types'

import { getPayloadClient } from './payload'

/** The signed-in site user for this request (from the `payload-token` cookie), or null. */
export const getCurrentUser = cache(async (): Promise<User | null> => {
  const payload = await getPayloadClient()
  const { user } = await payload.auth({ headers: await headers() })
  return user && user.collection === 'users' ? (user as User) : null
})

/** Like getCurrentUser, but sends visitors to the login page and back to `returnTo` afterwards. */
export const requireUser = async (returnTo: string): Promise<User> => {
  const user = await getCurrentUser()
  if (!user) redirect(`/login?next=${encodeURIComponent(returnTo)}`)
  return user
}

/** What a server action tells the read-only demo account instead of doing its work. */
export const VIEWER_REFUSAL =
  'This demo account is read-only. Sign in as a member, or create an account, to try this.'

/**
 * Says whether the signed-in account is the read-only viewer. Every server action of the
 * storefront starts with this and refuses when it is true: actions write with the Local API's
 * full access (carts, orders, payments, notifications), which the access functions in
 * src/access/viewer.ts never see. tests/int/viewer.int.spec.ts fails for an action without it.
 */
export const refuseViewer = async (): Promise<boolean> => isViewerUser(await getCurrentUser())

/** Only allows same-site relative paths as post-login redirect targets. */
export const safeNext = (next: string | string[] | undefined, fallback = '/account'): string => {
  const value = Array.isArray(next) ? next[0] : next
  return value && value.startsWith('/') && !value.startsWith('//') ? value : fallback
}
