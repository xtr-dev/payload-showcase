import { PushToggle } from '@/components/notifications/PushToggle'
import { ChannelsForm } from '@/components/notifications/ChannelsForm'
import { ALL_CHANNEL_IDS, CHANNELS, getFollowedChannels, vapidKeys } from '@/lib/notifications'
import { getPayloadClient } from '@/lib/payload'
import type { User } from '@/payload-types'

/**
 * Notification channel preferences (the plugin's per-member channel subscriptions: unticking a
 * channel opts the member out of it) and the web push opt-in for this device. Push only appears
 * when the server has VAPID keys; without them the inbox works and this explains why push is off.
 */
export const PushSetting = async ({ user }: { user: User }) => {
  const followed = await getFollowedChannels(await getPayloadClient(), user)
  const keys = vapidKeys()

  return (
    <div className="space-y-5" data-testid="notification-settings">
      <ChannelsForm channels={CHANNELS} followed={followed} />

      <div>
        <h3 className="font-semibold text-ink">Push notifications</h3>
        {keys ? (
          <PushToggle publicKey={keys.publicKey} channels={ALL_CHANNEL_IDS} />
        ) : (
          <p className="mt-1 text-sm text-ink-soft" data-testid="push-disabled">
            Push is switched off on this server (no VAPID keys configured). Your inbox still works;
            see <code className="font-mono">.env.example</code> to turn it on.
          </p>
        )}
      </div>
    </div>
  )
}
