import { type APIRequestContext, expect, type Page, test } from '@playwright/test'

import { adminApi, registerMember } from '../helpers/e2e'

/**
 * End-to-end tests for the @xtr-dev/payload-notifications integration. Every test that changes
 * read state or channels does so as a member it registered itself, so the tests neither depend on
 * nor change the seeded members' inboxes and give the same result however often they run.
 *
 * Other suites post broadcasts while these tests run (the kiln alert webhook posts one on Studio
 * news). Exact unread counts are therefore only asserted for a member who follows no optional
 * channel, whose inbox holds nothing but their own personal notifications.
 */

const bell = (page: Page) => page.getByTestId('notification-bell')
const inbox = (page: Page) => page.getByRole('region', { name: /^Notifications/ })
const unreadInInbox = async (page: Page) =>
  Number(await page.getByTestId('inbox-unread').textContent())

/** The channels a member can switch off; every broadcast is posted on one of them. */
const OPTIONAL_CHANNELS = ['studio-news', 'class-reminders']

/**
 * Posts a personal notification to one member, as the admin: members cannot create
 * notifications. The message is the smallest Lexical document with one paragraph.
 */
const notify = async (admin: APIRequestContext, recipient: number, title: string) => {
  const node = { format: '', indent: 0, version: 1, direction: 'ltr' }
  const res = await admin.post('/api/notifications', {
    data: {
      title,
      channel: 'bookings',
      audience: 'user',
      recipient,
      message: {
        root: {
          ...node,
          type: 'root',
          children: [
            {
              ...node,
              type: 'paragraph',
              textFormat: 0,
              textStyle: '',
              children: [
                {
                  type: 'text',
                  text: `${title}.`,
                  format: 0,
                  style: '',
                  mode: 'normal',
                  detail: 0,
                  version: 1,
                },
              ],
            },
          ],
        },
      },
    },
  })
  expect(res.status()).toBe(201)
}

test.describe('Notifications (payload-notifications)', () => {
  test('a member sees the bell count, opens the inbox and marks a notification as read', async ({
    page,
    playwright,
    baseURL,
  }) => {
    await registerMember(page, 'Bente Bel')
    const me = (await (await page.request.get('/api/users/me')).json()) as { user: { id: number } }
    const admin = await adminApi(playwright, baseURL)
    try {
      await notify(admin, me.user.id, 'Your wheel is booked')
      await notify(admin, me.user.id, 'Your mugs are out of the kiln')
    } finally {
      await admin.dispose()
    }

    // The inbox holds the member's own notifications next to the broadcasts for everyone.
    await page.goto('/account')
    const own = (title: string) =>
      inbox(page).getByTestId('notification').filter({ hasText: title })
    await expect(own('Your wheel is booked')).toHaveAttribute('data-read', 'false')
    await expect(own('Your wheel is booked').getByText('For you')).toBeVisible()
    await expect(inbox(page).getByText('Everyone').first()).toBeVisible()

    // Unfollow the optional channels, so that from here on the unread count is the member's two
    // own notifications and a broadcast from another test cannot change it.
    for (const channel of OPTIONAL_CHANNELS) {
      const res = await page.request.delete(`/api/channel-subscriptions/me/${channel}`)
      expect(res.ok(), channel).toBe(true)
    }

    await page.goto('/workshops')
    await expect(page.getByTestId('notification-count')).toHaveText('2')
    await expect(bell(page)).toHaveAccessibleName('Notifications, 2 unread')

    // On a phone the links are behind the menu button. The bell and its count stay in the
    // header, so a member sees that something is unread without opening anything.
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(page.getByText('Menu', { exact: true })).toBeVisible()
    await expect(bell(page)).toBeVisible()
    await expect(page.getByTestId('notification-count')).toBeVisible()
    await expect(page.getByTestId('notification-count')).toHaveText('2')
    await expect(bell(page)).toBeInViewport()
    await page.setViewportSize({ width: 1280, height: 720 })

    await bell(page).click()
    await expect(page).toHaveURL(/\/account#notifications$/)
    await expect(inbox(page)).toBeVisible()
    await expect(inbox(page).getByTestId('notification')).toHaveCount(2)
    await expect(page.getByTestId('inbox-unread')).toHaveText('2')

    await inbox(page).getByRole('button', { name: 'Mark “Your wheel is booked” as read' }).click()

    await expect(page.getByTestId('inbox-unread')).toHaveText('1')
    await expect(own('Your wheel is booked')).toHaveAttribute('data-read', 'true')
    await expect(own('Your mugs are out of the kiln')).toHaveAttribute('data-read', 'false')
    await expect(page.getByTestId('notification-count')).toHaveText('1')
    await expect(bell(page)).toHaveAccessibleName('Notifications, 1 unread')
  })

  test('a new member follows channels and marks everything as read', async ({ page }) => {
    await registerMember(page, 'Noor Notify')
    await expect(inbox(page).getByText('Kiln firing schedule changed')).toBeVisible()

    // Unfollow Studio news: its broadcasts leave the inbox.
    const settings = page.getByTestId('notification-settings')
    await settings.getByLabel(/Studio news/).uncheck()
    await settings.getByRole('button', { name: 'Save channels' }).click()
    // The form says that the choice was stored, and what is off now.
    await expect(settings.getByRole('status')).toHaveText('Saved. Studio news is switched off.')
    await expect(settings.getByLabel(/Studio news/)).not.toBeChecked()
    await expect(settings.getByLabel(/Class reminders/)).toBeChecked()
    await expect(inbox(page).getByText('Kiln firing schedule changed')).toHaveCount(0)
    await expect(inbox(page).getByText('New: glaze mixing demo before class')).toBeVisible()
    await expect(settings.getByLabel(/Bookings/)).toBeDisabled()

    // The choice is stored as the plugin's channel subscription, which its REST endpoint lists
    // for the signed-in member, and it is still there after a reload.
    const mine = await page.request.get('/api/channel-subscriptions/me')
    expect(mine.status()).toBe(200)
    expect((await mine.json()).channels).toEqual([
      expect.objectContaining({ id: 'bookings', subscribed: true }),
      expect.objectContaining({ id: 'orders', subscribed: true }),
      expect.objectContaining({ id: 'class-reminders', subscribed: true }),
      expect.objectContaining({ id: 'studio-news', subscribed: false }),
    ])
    await page.reload()
    await expect(settings.getByLabel(/Studio news/)).not.toBeChecked()
    await expect(settings.getByLabel(/Class reminders/)).toBeChecked()

    // Without VAPID keys, push is off and says so.
    await expect(page.getByTestId('push-disabled')).toBeVisible()

    expect(await unreadInInbox(page)).toBeGreaterThan(0)
    await inbox(page).getByRole('button', { name: 'Mark all as read' }).click()
    await expect(page.getByTestId('inbox-unread')).toHaveText('0')
    await expect(page.getByTestId('notification-count')).toHaveCount(0)
    await expect(bell(page)).toHaveAccessibleName('Notifications')
  })

  test('shows the Notifications showcase section live', async ({ page }) => {
    await page.goto('/showcase#notifications')
    const section = page.locator('section#notifications')
    await expect(section.getByText('Live', { exact: true })).toBeVisible()
    // The section lists the two newest broadcasts. Which two changes while other tests post
    // broadcasts, so the titles are not checked here; the seed alone provides three.
    await expect(section.getByTestId('showcase-broadcasts').locator('> li')).toHaveCount(2)
    await expect(section.getByTestId('showcase-push-status')).toContainText('Off')
  })

  test('serves the plugin service worker', async ({ request }) => {
    const res = await request.get('/sw.js')
    expect(res.ok()).toBe(true)
    expect(res.headers()['content-type']).toContain('javascript')
    expect(await res.text()).toContain("addEventListener('push'")
  })
})
