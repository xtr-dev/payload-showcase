'use client'

import { useActionState } from 'react'

import { Alert, Button } from '@/components/ui'

import { type ChannelsState, saveNotificationChannels } from './actions'

export interface ChannelOption {
  id: string
  name: string
  description: string
  /** False for a channel every member gets: its box is ticked and cannot be changed. */
  optional: boolean
}

/**
 * The checkboxes for the notification channels a member follows, with a message once the choice
 * is saved. Without the message nothing on the page shows that "Save channels" did anything
 * when the unticked channel has no notification in the inbox.
 *
 * The boxes are not controlled: React resets the form after the action, to `followed` as the
 * server then renders it, which is the choice that was just saved.
 */
export const ChannelsForm = ({
  channels,
  followed,
}: {
  channels: ChannelOption[]
  followed: string[]
}) => {
  const [state, action, pending] = useActionState<ChannelsState, FormData>(
    saveNotificationChannels,
    {},
  )
  return (
    <form action={action}>
      <fieldset>
        <legend className="font-semibold text-ink">Notification channels</legend>
        <ul className="mt-2 space-y-2">
          {channels.map((c) => (
            <li key={c.id}>
              <label className="flex items-start gap-3 text-sm">
                <input
                  type="checkbox"
                  name="channel"
                  value={c.id}
                  defaultChecked={!c.optional || followed.includes(c.id)}
                  disabled={!c.optional}
                  className="mt-0.5 size-4 accent-clay"
                />
                <span>
                  <span className="font-semibold text-ink">{c.name}</span>
                  <span className="block text-ink-soft">{c.description}</span>
                </span>
              </label>
            </li>
          ))}
        </ul>
      </fieldset>
      <Button type="submit" variant="outline" size="sm" className="mt-3" disabled={pending}>
        {pending ? 'Saving…' : 'Save channels'}
      </Button>
      {/* Alert has role="status" or "alert", so a screen reader announces the result. */}
      {state.message && (
        <Alert tone="success" className="mt-3">
          {state.message}
        </Alert>
      )}
      {state.error && (
        <Alert tone="danger" className="mt-3">
          {state.error}
        </Alert>
      )}
    </form>
  )
}
