import type { Payload } from 'payload'

import type { MailOutbox, User } from '@/payload-types'

import { fillOrderLinks, ordersWithPlaceholder } from './orderLinks'

/**
 * What the demo mailbox (/mailbox) shows of a captured message.
 *
 * The outbox stores shop order emails with a placeholder where the order's access token was (see
 * the capturing transport in src/plugins/mailing.ts), because admins read every captured message
 * and the token is not theirs to see. The member the email was sent to did receive the working
 * link, so for them, and only for them, the mailbox shows it again.
 */

const sameAddress = (a: string | null | undefined, b: string | null | undefined): boolean =>
  !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase()

/**
 * The HTML and plain-text body of a captured message as `viewer` may see them. Order links get
 * their access token back when the message was sent to the viewer's address and the order was
 * placed by the viewer's own account. For everyone else, admins included, the links keep the
 * placeholder. A guest's order is never revealed here: the mailbox needs an account, and an
 * account that merely has the same email address as a guest order has not proven it placed it.
 */
export const getMailboxMessage = async (
  payload: Payload,
  message: Pick<MailOutbox, 'to' | 'html' | 'text'>,
  viewer: Pick<User, 'id' | 'email'>,
): Promise<{ html: string; text: string }> => {
  let html = message.html ?? ''
  let text = message.text ?? ''
  if (!message.to.some((address) => sameAddress(address, viewer.email))) return { html, text }

  for (const orderNumber of ordersWithPlaceholder(`${html}\n${text}`)) {
    const { docs } = await payload.find({
      collection: 'orders',
      where: { orderNumber: { equals: orderNumber } },
      depth: 0,
      limit: 1,
    })
    const order = docs[0]
    if (!order?.accessToken || order.user !== viewer.id) continue
    html = fillOrderLinks(html, orderNumber, order.accessToken)
    text = fillOrderLinks(text, orderNumber, order.accessToken)
  }
  return { html, text }
}
