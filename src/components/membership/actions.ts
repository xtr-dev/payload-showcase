'use server'

import { redirect } from 'next/navigation'

import { getCurrentUser, refuseViewer } from '@/lib/auth'
import { beginMembershipCheckout } from '@/lib/checkout'
import { cancelMembership, payMembershipInvoice, resumeMembership } from '@/lib/membership'
import { getPayloadClient } from '@/lib/payload'

/** Starts checkout for the chosen membership plan (see src/lib/checkout.ts). */
export async function joinMembership(formData: FormData): Promise<void> {
  // The viewer has no membership to start; its place is the admin panel.
  if (await refuseViewer()) redirect('/admin')
  const slug = String(formData.get('plan') ?? '')
  const user = await getCurrentUser()
  if (!user) redirect(`/login?next=${encodeURIComponent(`/membership/join/${slug}`)}`)

  const payload = await getPayloadClient()
  const { docs } = await payload.find({
    collection: 'membership-plans',
    where: { slug: { equals: slug } },
    limit: 1,
  })
  if (!docs[0]) redirect('/membership')
  const { redirectTo } = await beginMembershipCheckout({ payload, plan: docs[0], user })
  redirect(redirectTo)
}

/** Reads the membership id that a form on the account page posts. */
const subscriptionIdOf = (formData: FormData): number => Number(formData.get('subscription'))

/** Cancels the signed-in member's membership at the end of the paid month. */
export async function cancelMembershipAction(formData: FormData): Promise<void> {
  if (await refuseViewer()) redirect('/admin')
  const user = await getCurrentUser()
  if (!user) redirect('/login?next=/account')
  const payload = await getPayloadClient()
  await cancelMembership(payload, { user, subscriptionId: subscriptionIdOf(formData) })
  redirect('/account?membership=cancelled')
}

/** Keeps a membership that the member had cancelled, while its last month is still running. */
export async function resumeMembershipAction(formData: FormData): Promise<void> {
  if (await refuseViewer()) redirect('/admin')
  const user = await getCurrentUser()
  if (!user) redirect('/login?next=/account')
  const payload = await getPayloadClient()
  await resumeMembership(payload, { user, subscriptionId: subscriptionIdOf(formData) })
  redirect('/account?membership=resumed')
}

/** Sends the member to pay the open invoice of a membership whose renewal failed. */
export async function payMembershipInvoiceAction(formData: FormData): Promise<void> {
  if (await refuseViewer()) redirect('/admin')
  const user = await getCurrentUser()
  if (!user) redirect('/login?next=/account')
  const payload = await getPayloadClient()
  const { redirectTo } = await payMembershipInvoice(payload, {
    user,
    subscriptionId: subscriptionIdOf(formData),
  })
  redirect(redirectTo)
}
