import { payloadEcommerce, type CollectionExtender } from '@xtr-dev/payload-ecommerce'
import { ecommerceBilling } from '@xtr-dev/payload-ecommerce/billing'
import {
  parseCookies,
  ValidationError,
  type CollectionAfterChangeHook,
  type CollectionAfterLoginHook,
  type CollectionAfterLogoutHook,
  type Field,
  type FieldHook,
  type Payload,
  type Plugin,
  type TaskConfig,
} from 'payload'

import { getUser, isAdminUser, isViewerUser } from '@/access'
import { perms } from '@/permissions'
import { VISITOR_COOKIE } from '@/lib/experiments'
import { TEMPLATES } from '@/lib/mailing'
import {
  cancelStaleOrders,
  MAX_LINE_QUANTITY,
  detachAccountCarts,
  mergeGuestCart,
  notifyOrderShipped,
  sendOrderConfirmation,
  sendOrderRefunded,
  sendOrderShipped,
  STALE_ORDER_MINUTES,
  toCartSession,
} from '@/lib/shop'
import type { Order, Payment } from '@/payload-types'

import { SKIP_BILLING_SYNC } from './billing'
import { addFields, extendCollection } from './utils'

/**
 * @xtr-dev/payload-ecommerce
 *
 * The studio shop: products with variants and stock, categories, carts, coupons and orders.
 *
 * - Prices are integer cents including VAT, like every other amount on the site and like the
 *   plugin itself counts. No `calculateTax` hook is set: an order's `tax` stays 0 and its total
 *   is what the customer pays.
 * - Access is the plugin's default, with the site's own admin check: everyone reads active
 *   products and categories, coupons are admin-only, a member reads their own orders, and guest
 *   carts and orders are reachable only from server code. The storefront therefore goes through
 *   src/lib/shop.ts, which only ever uses the cart of the visitor's own session cookie.
 * - Each collection is extended with a function rather than edited afterwards, because the plugin
 *   builds its collections twice; the functions below only return new objects.
 * - Orders are paid through @xtr-dev/payload-billing, connected by the plugin's billing entry
 *   (`ecommerceBilling`): payments get an `order` relationship, a payment's status changes drive
 *   the order, a payment that arrives for a cancelled order is refunded, and admins refund an
 *   order with `POST /api/orders/:id/refund` or the "Refund order" button. The plugin puts stock
 *   and the coupon use back whenever an order becomes cancelled or refunded.
 * - Tie-ins with the other plugins hang off the order's own status: a paid order is confirmed by
 *   email (mailing), a shipped one is announced by email and in the member's inbox
 *   (notifications), and two
 *   automation workflows (src/seed/automation.ts) log paid orders with a low-stock warning and
 *   release orders that were never paid.
 */

const relId = (value: unknown): number | undefined => {
  if (value && typeof value === 'object' && 'id' in value) return (value as { id: number }).id
  return typeof value === 'number' ? value : undefined
}

/** Puts a plugin collection under "Shop" in the admin navigation. */
const inShopGroup: CollectionExtender = (collection) => ({
  ...collection,
  admin: { ...collection.admin, group: 'Shop' },
})

/** Products get a one-line `summary`, shown on the shop's product cards and as meta description. */
const extendProducts: CollectionExtender = (collection) => {
  const [title, ...rest] = collection.fields
  return {
    ...inShopGroup(collection),
    fields: [
      title,
      {
        name: 'summary',
        type: 'textarea',
        maxLength: 200,
        admin: { description: 'One or two sentences for the product card.' },
      },
      ...rest,
    ],
  }
}

/** A paid order is confirmed once: a later status change never sends the email again. */
const hasConfirmation = async (payload: Payload, orderId: number): Promise<boolean> => {
  const { totalDocs } = await payload.count({
    collection: 'emails',
    where: { order: { equals: orderId }, templateSlug: { equals: TEMPLATES.orderConfirmation } },
  })
  return totalDocs > 0
}

/**
 * What customers hear about their order, sent from the order's own status changes so it does not
 * matter who made them (the payment sync, an admin, a workflow):
 *
 * - `paymentStatus` becomes `paid`: the confirmation email, to members and guests alike.
 * - `status` becomes `shipped`: the shipped email, to members and guests alike, and an inbox
 *   notification for the member (guests have no inbox, so the email is all they get).
 * - `paymentStatus` becomes `refunded` on a cancelled order: the payment arrived after the order
 *   was cancelled and the plugin refunded it, so the customer gets the refund email.
 *
 * This is the site's own hook rather than the plugin's `afterCreateOrder`, which runs before
 * payment and fails the order when it throws. Problems here are logged and never block the order,
 * and each message is attempted on its own, so a mail failure does not cost the member their
 * notification.
 * Set `context: { skipMail: true }` or `{ skipNotifications: true }` on a write to stay quiet.
 */
const orderMessages: CollectionAfterChangeHook<Order> = async ({
  doc,
  previousDoc,
  operation,
  req,
}) => {
  const { payload, context } = req
  const was = operation === 'create' ? undefined : previousDoc
  const attempt = async (what: string, send: () => Promise<unknown>): Promise<void> => {
    try {
      await send()
    } catch (error) {
      payload.logger.error({ err: error, msg: `${what} for order ${doc.orderNumber} failed` })
    }
  }
  const paid = doc.paymentStatus === 'paid' && was?.paymentStatus !== 'paid'
  const shipped = doc.status === 'shipped' && was?.status !== 'shipped'
  if (!context.skipMail && paid && doc.customerEmail) {
    await attempt('Confirmation email', async () => {
      if (!(await hasConfirmation(payload, doc.id))) await sendOrderConfirmation(payload, doc)
    })
  }
  if (!context.skipMail && shipped && doc.customerEmail) {
    await attempt('Shipped email', () => sendOrderShipped(payload, doc))
  }
  const refundedLate =
    doc.status === 'cancelled' &&
    doc.paymentStatus === 'refunded' &&
    was?.paymentStatus !== 'refunded'
  if (!context.skipMail && refundedLate && doc.customerEmail) {
    await attempt('Refund email', () => sendOrderRefunded(payload, doc))
  }
  if (!context.skipNotifications && shipped) {
    await attempt('Shipped notification', () => notifyOrderShipped(payload, doc, { req }))
  }
  return doc
}

/**
 * Fields of an order that are set when the order is created (by checkout, or by an admin who
 * creates an order by hand) and never change afterwards, with the message a refused change gets
 * and the description the admin panel shows.
 *
 * Both decide who gets the link that opens the order without signing in, which nobody but the
 * customer is meant to have:
 *
 * - `customerEmail`: the order emails go to this address, and the site only puts the link's token
 *   in a message addressed to it (`resolveOrderToken` in src/plugins/mailing.ts). If it could be
 *   edited, an admin could point a placed order at their own mailbox, set it to "shipped" and
 *   receive the working link.
 * - `user`: the demo mailbox shows the working link again to the member who placed the order
 *   (`getMailboxMessage` in src/lib/mailbox.ts). If it could be edited, an admin could make
 *   themselves the order's member, give their own account the customer's email address and read
 *   the link there. A guest order has no user and stays that way.
 */
const WRITE_ONCE_ORDER_FIELDS = {
  customerEmail: {
    message: 'The email address of an order cannot be changed after the order is placed.',
    description:
      'Where the customer is reached about this order. Set when the order is placed; it cannot be changed afterwards.',
  },
  user: {
    message: 'The user of an order cannot be changed after the order is placed.',
    description:
      'The member who placed the order (empty for a guest order). Set when the order is placed; it cannot be changed afterwards.',
  },
} as const satisfies Partial<Record<keyof Order, { message: string; description: string }>>

type WriteOnceOrderField = keyof typeof WRITE_ONCE_ORDER_FIELDS

/**
 * A field value in a form that can be compared: a relationship as the id of its document, whether
 * it arrived as an id or populated, and "no value" always as null.
 */
const comparable = (value: unknown): string | null => {
  const id = value && typeof value === 'object' && 'id' in value ? value.id : value
  return id === undefined || id === null || id === '' ? null : String(id)
}

/**
 * Refuses a new value for a write-once field on an order that exists. Field access (see
 * `writeOnce`) already drops the field from every update made on someone's behalf, so the only
 * writes that get here with a value are server code using the Local API with its default full
 * access. Those are refused with an error rather than ignored: no code of the site changes these
 * fields, so one that tries has a bug, and a silently dropped value would hide it. Saving the
 * value the order already has is not a change and passes; giving a value to a field that was
 * empty (a user on a guest order) is a change.
 */
const refuseChange =
  (name: WriteOnceOrderField): FieldHook<Order> =>
  ({ operation, value, originalDoc, req }) => {
    if (operation !== 'update' || value === undefined) return value
    if (comparable(value) === comparable(originalDoc?.[name])) return value
    throw new ValidationError(
      {
        collection: 'orders',
        errors: [{ path: name, message: WRITE_ONCE_ORDER_FIELDS[name].message }],
      },
      req.t,
    )
  }

const isWriteOnce = (name: string): name is WriteOnceOrderField => name in WRITE_ONCE_ORDER_FIELDS

/**
 * Makes the order fields listed in `WRITE_ONCE_ORDER_FIELDS` write-once.
 *
 * - `access.update` returns false for everyone. Payload then leaves the field out of updates
 *   through REST, GraphQL, the admin panel and the Local API with `overrideAccess: false`, without
 *   failing the rest of the save, and the panel shows the field read-only on an existing order.
 * - The field hook covers the Local API with full access, which skips field access.
 */
const writeOnce = (field: Field): Field => {
  if (!('name' in field) || !isWriteOnce(field.name)) return field
  if (field.type !== 'email' && field.type !== 'relationship') return field
  return {
    ...field,
    access: { ...field.access, update: () => false },
    hooks: {
      ...field.hooks,
      beforeChange: [...(field.hooks?.beforeChange ?? []), refuseChange(field.name)],
    },
    admin: { ...field.admin, description: WRITE_ONCE_ORDER_FIELDS[field.name].description },
  } as Field
}

/**
 * Orders get the customer messages, and a `customerEmail` and `user` that cannot be changed once
 * the order exists. The refund endpoint and its button come from `ecommerceBilling()`.
 */
const extendOrders: CollectionExtender = (collection) => ({
  ...inShopGroup(collection),
  hooks: {
    ...collection.hooks,
    afterChange: [...(collection.hooks?.afterChange ?? []), orderMessages],
  },
  fields: collection.fields.map(writeOnce),
})

/**
 * Voids the open invoice of a shop order whose payment failed or was cancelled. Nobody will pay
 * that invoice any more: an order is not retried, a new cart makes a new order. The billing entry
 * of the shop plugin moves the order itself but leaves invoices alone, so the site does this part.
 * Set `context.skipBillingSync` on the payment write to leave the invoice as it is.
 */
const voidInvoiceOfFailedOrderPayment: CollectionAfterChangeHook<Payment> = async ({
  doc,
  previousDoc,
  operation,
  req,
  context,
}) => {
  if (context[SKIP_BILLING_SYNC]) return doc
  const before = operation === 'create' ? null : previousDoc?.status
  if (before === doc.status) return doc
  if (doc.status !== 'failed' && doc.status !== 'canceled') return doc
  const invoiceId = relId(doc.invoice)
  if (!relId(doc.order) || !invoiceId) return doc
  await req.payload.update({
    collection: 'invoices',
    where: { and: [{ id: { equals: invoiceId } }, { status: { equals: 'open' } }] },
    data: { status: 'void' },
    req,
  })
  return doc
}

/** Order payments void their invoice when they fail (see `voidInvoiceOfFailedOrderPayment`). */
const extendPayments = extendCollection('payments', (collection) => ({
  ...collection,
  hooks: {
    ...collection.hooks,
    afterChange: [...(collection.hooks?.afterChange ?? []), voidInvoiceOfFailedOrderPayment],
  },
}))

/**
 * Emails and notifications can point at the shop order they are about, so each is sent once per
 * order, and "Order shipped" joins the notification events.
 */
const linkMessagesToOrders: Plugin[] = [
  addFields('emails', [
    {
      name: 'order',
      type: 'relationship',
      relationTo: 'orders',
      index: true,
      admin: { position: 'sidebar', readOnly: true },
    },
  ]),
  extendCollection('notifications', (collection) => ({
    ...collection,
    fields: [
      ...collection.fields.map((field) =>
        'name' in field && field.name === 'event' && field.type === 'select'
          ? {
              ...field,
              options: [...field.options, { label: 'Order shipped', value: 'order-shipped' }],
            }
          : field,
      ),
      {
        name: 'order',
        type: 'relationship',
        relationTo: 'orders',
        index: true,
        admin: { position: 'sidebar', description: 'The shop order this notification is about.' },
      },
    ],
  })),
]

/**
 * Merges the guest cart of the browser a member signs in with into their account's cart (see
 * `mergeGuestCart`). It runs on every sign-in: the site's login form, the account picker and
 * the admin panel. The read-only viewer is skipped, because it cannot change a cart and is
 * shared by everyone who tries the demo. A merge that fails is logged and does not stop the
 * sign-in; the guest cart then stays with the browser.
 */
const mergeCartOnLogin: CollectionAfterLoginHook = async ({ req, user }) => {
  if (isViewerUser(user)) return
  const sessionId = toCartSession(parseCookies(req.headers).get(VISITOR_COOKIE))
  if (!sessionId) return
  try {
    await mergeGuestCart(req.payload, sessionId, user.id as number)
  } catch (error) {
    req.payload.logger.error({ err: error }, 'The guest cart could not be merged on sign-in')
  }
}

/**
 * Takes the member's carts off the visitor cookie of the browser they sign out of (see
 * `detachAccountCarts`), so the next guest of that browser starts with an empty cart of their
 * own. A failure is logged and does not stop the sign-out.
 */
const detachCartOnLogout: CollectionAfterLogoutHook = async ({ req }) => {
  const sessionId = toCartSession(parseCookies(req.headers).get(VISITOR_COOKIE))
  if (!sessionId) return
  try {
    await detachAccountCarts(req.payload, sessionId)
  } catch (error) {
    req.payload.logger.error({ err: error }, 'The cart could not be detached on sign-out')
  }
}

const accountCarts = extendCollection('users', (collection) => ({
  ...collection,
  hooks: {
    ...collection.hooks,
    afterLogin: [...(collection.hooks?.afterLogin ?? []), mergeCartOnLogin],
    afterLogout: [...(collection.hooks?.afterLogout ?? []), detachCartOnLogout],
  },
}))

/**
 * A custom payload-automation step: cancels shop orders that have waited longer than
 * `olderThanMinutes` for their payment (see `cancelStaleOrders`). The "Release unpaid orders"
 * workflow in src/seed/automation.ts runs it on a schedule; src/plugins/automation.ts registers
 * it next to the plugin's built-in steps. A step is an ordinary Payload jobs task that returns
 * `output` and `state`.
 */
export const CANCEL_STALE_ORDERS_STEP = 'cancel-stale-orders' as const

export const CancelStaleOrdersStepTask: TaskConfig<'cancel-stale-orders'> = {
  slug: CANCEL_STALE_ORDERS_STEP,
  inputSchema: [
    {
      name: 'olderThanMinutes',
      type: 'number',
      min: 1,
      admin: { description: 'Cancel pending orders placed more than this many minutes ago.' },
    },
  ],
  outputSchema: [
    { name: 'cancelled', type: 'number' },
    { name: 'orderNumbers', type: 'json' },
  ],
  handler: async ({ input, req }) => {
    const minutes = Number(input?.olderThanMinutes)
    const orderNumbers = await cancelStaleOrders(req.payload, {
      olderThanMinutes: Number.isFinite(minutes) && minutes >= 1 ? minutes : STALE_ORDER_MINUTES,
    })
    return { output: { cancelled: orderNumbers.length, orderNumbers }, state: 'succeeded' }
  },
}

export const ecommerce: Plugin[] = [
  payloadEcommerce({
    userCollection: 'users',
    mediaCollection: 'media',
    // The studio admin, and staff who hold `shop:manage` (the Shop role, src/permissions.ts).
    // The plugin builds its own rules from this: a customer still reads their own orders.
    isAdmin: async ({ req }) => isAdminUser(getUser(req)) || (await perms.has(req, 'shop:manage')),
    // A cart line's `maxQuantity` is the stock left for it, up to the shop's own limit per line.
    maxQuantityCap: MAX_LINE_QUANTITY,
    // The shop's search also reads `summary`, the line of text on a product's card that
    // `extendProducts` adds. Without it a word a visitor reads on a card finds nothing, because
    // the plugin searches the title, the SKU and the description only.
    productSearchFields: ['summary'],
    collections: {
      products: extendProducts,
      categories: inShopGroup,
      orders: extendOrders,
      carts: inShopGroup,
      coupons: inShopGroup,
    },
  }),
  // After both payloadEcommerce() and billing's plugin (src/plugins/index.ts puts billing first):
  // the entry reads the collections they create. Its default refund access is the `isAdmin`
  // above, so no `access` option is needed.
  //
  // `reservePendingPayments` stays off (the default): an open payment holds nothing, so a
  // customer who abandoned the provider's page could start a fresh payment for the whole amount.
  // Kiln never starts a second payment for an order itself (checkout creates one, and the order
  // page links back to that same payment), so two open payments that both succeed can only come
  // from an admin. The order's `amountDue` then goes below 0 and the excess is refunded by hand.
  ecommerceBilling(),
  extendPayments,
  accountCarts,
  ...linkMessagesToOrders,
]
