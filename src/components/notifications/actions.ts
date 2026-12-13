'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'

import { getCurrentUser, refuseViewer, VIEWER_REFUSAL } from '@/lib/auth'
import { CHANNELS, notifyMember, setFollowedChannels } from '@/lib/notifications'
import { getPayloadClient } from '@/lib/payload'
import type { User } from '@/payload-types'

const signedIn = async (): Promise<User> => {
  const user = await getCurrentUser()
  if (!user) redirect('/login?next=%2Faccount%23notifications')
  return user
}

/** Re-renders every page, so the header bell's unread count updates along with the inbox. */
const refresh = () => revalidatePath('/', 'layout')

export interface ChannelsState {
  error?: string
  /** Set after a save, so the form can confirm it and say which channels are off. */
  message?: string
}

/**
 * Saves which broadcast channels the member follows (checkboxes named `channel`) and returns a
 * sentence for the form that says what is stored now.
 */
export async function saveNotificationChannels(
  _prev: ChannelsState,
  formData: FormData,
): Promise<ChannelsState> {
  if (await refuseViewer()) return { error: VIEWER_REFUSAL }
  const user = await signedIn()
  const followed = formData.getAll('channel').map(String)
  try {
    // Always written for the signed-in member: the plugin keeps one channel-subscription row
    // per member and channel, and an unticked channel is stored as an opt-out.
    await setFollowedChannels(await getPayloadClient(), user, followed)
  } catch {
    return { error: 'We couldn’t save your channels. Please try again.' }
  }
  refresh()
  const off = CHANNELS.filter((c) => c.optional && !followed.includes(c.id)).map((c) => c.name)
  if (off.length === 0) return { message: 'Saved. You follow every channel.' }
  return {
    message: `Saved. ${new Intl.ListFormat('en-GB', { type: 'conjunction' }).format(off)} ${
      off.length === 1 ? 'is' : 'are'
    } switched off.`,
  }
}

/**
 * Sends the member a personal test notification. With web push configured, the plugin's autoPush
 * hook also delivers it to every device they subscribed.
 */
export async function sendTestNotification(): Promise<void> {
  if (await refuseViewer()) redirect('/admin')
  const user = await signedIn()
  await notifyMember(await getPayloadClient(), user.id, {
    title: 'Test notification',
    channel: 'bookings',
    message: 'Push works on this device. This notification is also in your inbox.',
  })
  refresh()
}
