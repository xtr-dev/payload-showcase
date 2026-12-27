# How Kiln fits together

Kiln is the demo pottery studio at [kiln.xtr.dev](https://kiln.xtr.dev). It runs eight xtr-dev plugins in one Payload app. This page follows one shop purchase through that app, from the cart to the refund, and shows at each step which plugin does the work and which code of Kiln connects it to the next one.

Each plugin's manual explains the plugin on its own. This page covers what the manuals do not: the conventions that let the plugins work on the same data. The excerpts are from Kiln [v0.10.7](https://github.com/xtr-dev/payload-showcase/tree/v0.10.7), and each one links to its file at that tag. Lines left out of an excerpt are marked with `// ...`.

## The plugins and the order they load in

Kiln adds the plugins in this order ([`src/plugins/index.ts`](https://github.com/xtr-dev/payload-showcase/blob/v0.10.7/src/plugins/index.ts#L44-L53)):

```typescript
export const plugins: Plugin[] = [
  ...billing,
  ...mailing,
  ...notifications,
  ...featureFlags,
  ...ecommerce,
  ...automation,
  ...permissions,
  // ...
]
```

The current source also lists `...subscriptions`, right after `...billing`, because payload-subscriptions adds fields to billing's payments and invoices. See [A studio membership renews every month](#a-studio-membership-renews-every-month).

The order matters in two places. `ecommerceBilling()`, the billing entry of the shop plugin, reads the collections of both payload-billing and payload-ecommerce, so it comes after both. Automation comes after the shop, because its triggers name the `orders` collection.

Each plugin owns its collections. Kiln adds fields and hooks to them from its own config files and never edits a collection another plugin created by hand.

| Plugin | Collections it creates | What Kiln adds |
| --- | --- | --- |
| [payload-ecommerce](https://plugins.xtr.dev/ecommerce/index.html) | `products`, `categories`, `carts`, `coupons`, `orders` | Customer messages on `orders`; `customerEmail` and `user` that cannot be changed |
| [payload-billing](https://plugins.xtr.dev/billing/index.html) | `payments`, `invoices`, `refunds`, `billing-sequences`, `billing-upgrade-steps` | Access rules; `order` on `payments` (added by `ecommerceBilling()`) |
| [payload-subscriptions](https://github.com/xtr-dev/payload-subscriptions) | `prices`, `subscriptions` | Read access for members; a `member` on each subscription payment; the membership emails |
| [payload-mailing](https://plugins.xtr.dev/mailing/index.html) | `email-templates`, `emails` | `order`, `booking` and `recipient` on `emails` |
| [payload-notifications](https://plugins.xtr.dev/notifications/index.html) | `notifications`, `push-subscriptions`, `notification-reads`, `channel-subscriptions` | `order` and the event `order-shipped` on `notifications` |
| [payload-automation](https://plugins.xtr.dev/automation/index.html) | `workflows`, `workflow-runs`, `automation-triggers`, `automation-steps` | Two custom steps; the seeded workflows |
| [payload-permissions](https://plugins.xtr.dev/permissions/index.html) | `roles`, `permission-grants` | The capabilities and the Shop role |

The `studio-log` and `mail-outbox` collections are Kiln's own.

## Money is integer cents

Every amount in Kiln is a whole number of euro cents, VAT included. A price of €24.50 is stored as `2450`. Billing counts in cents, and so does the shop: since payload-ecommerce 0.15.0, every money field of the shop holds whole cents and refuses a value with a fraction. An amount goes from the shop to billing unchanged, with no `* 100`.

The shop rounds every amount it works out, such as a percentage discount, to whole cents with `Math.round`. That is the plugin's default, so Kiln passes no `roundMoney` option.

Each order also records what its payments did, in three fields the plugin writes:

| Field | What it holds |
| --- | --- |
| `amountPaid` | The cents its payments paid |
| `amountRefunded` | The cents that were refunded of that |
| `amountDue` | `total − amountPaid + amountRefunded`, what is left to pay |

Kiln creates the payment for `amountDue`, which is the total for a new order. The email that tells a customer about a refund states `amountRefunded`. A payment for less than `amountDue` gives the order `paymentStatus: partially_paid` and leaves it `pending`. Kiln's checkout never does that, but an admin can, and the order pages then say "Partly paid". Read [The payment ledger](https://github.com/xtr-dev/payload-ecommerce/blob/main/docs/collections.md#the-payment-ledger) for how the plugin keeps these fields.

Prices include VAT, so Kiln sets no `calculateTax` hook and an order's `tax` stays `0`. The invoice works out the VAT in the price instead, see [Checkout](#checkout-creates-the-order-the-invoice-and-the-payment). Read [Prices and tax](https://plugins.xtr.dev/ecommerce/prices-and-tax.html) for the options.

## Add to cart

The storefront never calls the plugins from a page. Its server actions call `src/lib/shop.ts`, which works on the cart of the visitor's own session: the account of a signed-in member, or the cart stored under the `kiln_vid` cookie of a guest. No action accepts a cart id from the browser.

Adding a line checks the quantity and the stock, then calls the plugin's cart helper with the owner, which the plugin checks again ([`src/lib/shop.ts`](https://github.com/xtr-dev/payload-showcase/blob/v0.10.7/src/lib/shop.ts#L510-L517)):

```typescript
await carts
  .addToCart({
    productId: product.id,
    quantity,
    variant: variant ?? undefined,
    ...pluginOwner(owner),
  })
  .catch(rethrowCartRefusal(product))
```

The plugin works out every price on the server. Read [Checkout](https://plugins.xtr.dev/ecommerce/checkout.html) and [Helpers](https://plugins.xtr.dev/ecommerce/helpers.html).

## Checkout creates the order, the invoice and the payment

`placeOrder` checks the address and the coupon, then has the plugin turn the cart into an order ([`src/lib/shop.ts`](https://github.com/xtr-dev/payload-showcase/blob/v0.10.7/src/lib/shop.ts#L1147-L1167)):

```typescript
order = await orders.createOrderFromCart({
  cartId: cart.id,
  owner: pluginOwner(owner),
  orderData: {
    customerEmail: form.email,
    shippingAddress: {
      // ...
    },
    shipping: shippingFor(cart.subtotal),
    couponCode: quote.coupon?.code,
    paymentMethod: checkoutProvider(),
  },
})
```

The plugin prices the lines, applies the coupon and takes the stock. The order starts as `status: pending` and `paymentStatus: pending`. The plugin claims the cart while it makes the order, so a form that is sent twice makes one order.

`beginOrderCheckout` then creates an open invoice and a payment in payload-billing. The payment's `amount` is the order's `amountDue` as it is, because both count in cents. For a new order that is its `total`; the field is optional in the generated types, so the code falls back to `total`. Its `order` field is the link that the billing entry follows later ([`src/lib/shop.ts`](https://github.com/xtr-dev/payload-showcase/blob/v0.10.7/src/lib/shop.ts#L1018-L1034)):

```typescript
const payment = await payload.create({
  collection: 'payments',
  data: {
    provider,
    status: 'pending',
    amount: order.amountDue ?? order.total,
    currency: 'EUR',
    description: `Shop order ${order.orderNumber}`,
    invoice: invoice.id,
    member: user?.id,
    order: order.id,
    // ...
    redirectUrl: provider === 'test' ? ORDER_RETURN_PATH : `${siteOrigin()}${ORDER_RETURN_PATH}`,
    // ...
  },
})
```

The invoice lists the order's lines in the `standard` tax category with `pricesIncludeTax: true`, so billing works out the 21% VAT in each price. A coupon is the invoice's `discountAmount`, so the invoice's amount equals the order's total. Billing refuses a payment of less than one cent, so an order that a coupon paid in full skips billing and is marked paid directly ([`src/lib/shop.ts`](https://github.com/xtr-dev/payload-showcase/blob/v0.10.7/src/lib/shop.ts#L973-L981)).

If the payment cannot start, `placeOrder` cancels the order, and the plugin puts the stock back ([`src/lib/shop.ts`](https://github.com/xtr-dev/payload-showcase/blob/v0.10.7/src/lib/shop.ts#L1188-L1195)). Read [Payments](https://plugins.xtr.dev/billing/payments.html) and [Invoices](https://plugins.xtr.dev/billing/invoices.html).

## The payment settles and the order becomes paid

Creating the payment makes billing ask the provider for a checkout page, and the customer pays there. Kiln uses billing's test provider, unless `MOLLIE_API_KEY` is set. The provider's answer changes the payment's `status`: Mollie through its webhook, the test provider through its own checkout page, which billing applies like a webhook. Read [Providers](https://plugins.xtr.dev/billing/providers.html).

Kiln has no code of its own for this step. `ecommerceBilling()` adds an `afterChange` hook to `payments` that copies the payment's status to the order in the same request ([`src/plugins/ecommerce.ts`](https://github.com/xtr-dev/payload-showcase/blob/v0.10.7/src/plugins/ecommerce.ts#L415-L418)):

```typescript
// After both payloadEcommerce() and billing's plugin (src/plugins/index.ts puts billing first):
// the entry reads the collections they create. Its default refund access is the `isAdmin`
// above, so no `access` option is needed.
ecommerceBilling(),
```

This is the status mapping the entry applies:

| The payment becomes | The order is | The order becomes |
| --- | --- | --- |
| `succeeded` | `pending` | `status: processing`, `paymentStatus: paid` |
| `failed` or `canceled` | `pending` | `status: cancelled`, `paymentStatus: failed` |
| `succeeded`, for less than `amountDue` | `pending` | `paymentStatus: partially_paid`, still `pending` |
| `refunded` | paid | `status: refunded`, `paymentStatus: refunded` |
| `succeeded` | `cancelled` | unchanged, and the payment is refunded |

A partial refund changes nothing on the order. The full table is in [What a payment does to its order](https://plugins.xtr.dev/ecommerce/billing.html#what-a-payment-does-to-its-order).

The entry leaves invoices alone. Kiln voids the open invoice of an order payment that failed or was cancelled, in a payments hook of its own ([`src/plugins/ecommerce.ts`](https://github.com/xtr-dev/payload-showcase/blob/v0.10.7/src/plugins/ecommerce.ts#L252-L272)).

The provider sends the customer back to `/shop/orders/return?t={returnToken}`. That route finds the payment by billing's return token and redirects to the order page with a cookie that opens that one order ([`src/app/(frontend)/shop/orders/return/route.ts`](https://github.com/xtr-dev/payload-showcase/blob/v0.10.7/src/app/(frontend)/shop/orders/return/route.ts)).

## The paid order sends its confirmation email

The confirmation does not hang off the payment. Kiln's `orderMessages` hook on `orders` watches the order's own status, so the email goes out whoever marks the order paid: the billing entry, an admin, or the zero-total checkout ([`src/plugins/ecommerce.ts`](https://github.com/xtr-dev/payload-showcase/blob/v0.10.7/src/plugins/ecommerce.ts#L129-L135)):

```typescript
const paid = doc.paymentStatus === 'paid' && was?.paymentStatus !== 'paid'
const shipped = doc.status === 'shipped' && was?.status !== 'shipped'
if (!context.skipMail && paid && doc.customerEmail) {
  await attempt('Confirmation email', async () => {
    if (!(await hasConfirmation(payload, doc.id))) await sendOrderConfirmation(payload, doc)
  })
}
```

`attempt` logs a failure and returns, so a mail problem never fails the order update. Kiln uses this hook rather than the plugin's `afterCreateOrder`, which runs before payment and fails the order when it throws.

`sendOrderConfirmation` renders the `order-confirmation` template through payload-mailing's `sendEmail` and queues it on the `mail-priority` queue ([`src/lib/shop.ts`](https://github.com/xtr-dev/payload-showcase/blob/v0.10.7/src/lib/shop.ts#L1247-L1292)). The template's variables are in euros, `doc.total / 100`, because the template formats them with the plugin's `formatCurrency` filter. That division is the only place where Kiln leaves cents.

The link in the email opens the order without signing in, with the order's access token. That token is a send-time variable: the stored `emails` document holds a placeholder, and Kiln's `resolveOrderToken` supplies the token on each delivery attempt, only when every recipient is the order's `customerEmail` ([`src/plugins/mailing.ts`](https://github.com/xtr-dev/payload-showcase/blob/v0.10.7/src/plugins/mailing.ts#L313-L350)). Read [Sending](https://plugins.xtr.dev/mailing/sending.html) and [Templates](https://plugins.xtr.dev/mailing/templates.html).

## The workflow logs the sale and warns about stock

payload-automation runs the "Shop order paid" workflow on the same change of the order. Its trigger is a collection hook with a condition ([`src/seed/automation.ts`](https://github.com/xtr-dev/payload-showcase/blob/v0.10.7/src/seed/automation.ts#L559-L567)):

```typescript
triggers: [
  {
    type: 'collection-hook',
    parameters: { collectionSlug: 'orders', hook: 'afterChange' },
    // Only the change into "paid", so shipping or refunding the order later does not run it.
    condition:
      'trigger.operation = "update" and trigger.doc.paymentStatus = "paid" and trigger.previousDoc.paymentStatus != "paid"',
  },
],
```

The workflow reads the ordered products, writes an entry to the studio log, and creates an inbox notification for the admin when a product is low on stock. It does not send the confirmation email: that stays in code, where it is sent once per order whatever happens to the workflow.

A workflow sees only the fields that Kiln's `FIELD_POLICY` allows. For `orders` that is the order number, the payment status and each line's product and quantity, so a run never stores the customer's email, address or the order's access token ([`src/plugins/automation.ts`](https://github.com/xtr-dev/payload-showcase/blob/v0.10.7/src/plugins/automation.ts#L386-L407)). Read [Triggers](https://plugins.xtr.dev/automation/triggers.html) and [Field policy](https://plugins.xtr.dev/automation/field-policy.html).

## Shipping sends an email and an inbox notification

When staff set the order to `shipped` in the admin panel, the same `orderMessages` hook sends the `order-shipped` email to `customerEmail` and calls `notifyOrderShipped` ([`src/plugins/ecommerce.ts`](https://github.com/xtr-dev/payload-showcase/blob/v0.10.7/src/plugins/ecommerce.ts#L136-L141)). The notification goes to the member who placed the order, on the `orders` channel, which members cannot switch off. A guest has no inbox and gets the email only ([`src/lib/shop.ts`](https://github.com/xtr-dev/payload-showcase/blob/v0.10.7/src/lib/shop.ts#L1375-L1396)):

```typescript
const memberId = relId(order.user)
if (order.status !== 'shipped' || !memberId) return null
const { totalDocs } = await payload.count({
  collection: 'notifications',
  where: { and: [{ order: { equals: order.id } }, { event: { equals: 'order-shipped' } }] },
  req,
})
if (totalDocs > 0) return null
return notifyMember(payload, memberId, {
  channel: 'orders',
  order: order.id,
  event: 'order-shipped',
  // ...
})
```

The notification appears in the member's inbox and header bell, and on their devices when web push is configured. Read [Sending notifications](https://plugins.xtr.dev/notifications/sending-notifications.html) and [Channels](https://plugins.xtr.dev/notifications/channels.html).

## Staff see the order through permissions

payload-permissions decides what a member of staff may do. Kiln defines one capability for the shop, `shop:manage`, and a Shop role that holds it with read access to payments and refunds ([`src/permissions.ts`](https://github.com/xtr-dev/payload-showcase/blob/v0.10.7/src/permissions.ts#L60-L66)):

```typescript
{
  key: 'shop',
  label: 'Shop',
  description:
    'Runs the studio shop: products, categories, discount codes and orders, and reads payments and refunds.',
  capabilities: ['shop:manage', 'payments:read', 'refunds:read'],
},
```

Each plugin takes the capability in its own access option:

- The shop's `isAdmin` accepts the admin and anyone with `shop:manage` (see the excerpt in [Money is integer cents](#money-is-integer-cents)). That covers products, coupons and orders, and the **Refund order** button, because `ecommerceBilling()` uses the same rule for refunds by default.
- Billing's `payments` and `refunds` take `perms.can('payments:read')` and `perms.can('refunds:read')` next to the member's own documents ([`src/plugins/billing.ts`](https://github.com/xtr-dev/payload-showcase/blob/v0.10.7/src/plugins/billing.ts#L542-L559)). Writes stay admin-only.

The low-stock notification of the workflow goes to the first user with the role `admin`, not to Shop staff. Read [Recipes](https://plugins.xtr.dev/permissions/recipes.html) and [Who may refund](https://plugins.xtr.dev/ecommerce/billing.html#who-may-refund).

## An order that is never paid

An order holds its stock from the moment it is placed. The "Release unpaid orders" workflow runs every minute on a scheduled trigger. Its custom step `cancel-stale-orders` cancels orders that are still `pending` after 30 minutes, and marks their pending payments `canceled` ([`src/lib/shop.ts`](https://github.com/xtr-dev/payload-showcase/blob/v0.10.7/src/lib/shop.ts#L1408-L1452)):

```typescript
if (payments.some((payment) => payment.status === 'processing')) continue
await orders.updateOrderStatus({ orderId: order.id, status: 'cancelled' })
for (const payment of payments) {
  await payload.update({
    collection: 'payments',
    id: payment.id,
    data: { status: 'canceled' },
  })
}
```

The shop plugin puts the stock and the coupon use back when the order becomes `cancelled`. An order whose payment the provider is still processing is left alone.

The step is an ordinary Payload jobs task. Kiln defines it next to the shop code ([`src/plugins/ecommerce.ts`](https://github.com/xtr-dev/payload-showcase/blob/v0.10.7/src/plugins/ecommerce.ts#L370-L391)) and registers it in the automation plugin's `steps`, next to the built-in ones ([`src/plugins/automation.ts`](https://github.com/xtr-dev/payload-showcase/blob/v0.10.7/src/plugins/automation.ts#L412-L425)). Read [Steps](https://plugins.xtr.dev/automation/steps.html) and [Scheduled triggers](https://plugins.xtr.dev/automation/scheduled-triggers.html).

## A payment that arrives late

The customer may still pay after the order was cancelled. The payment then becomes `succeeded` for a `cancelled` order. The order cannot be delivered, because its stock is on sale again, so the billing entry refunds the payment in full under the idempotency key `late-payment-<payment id>`.

The payment and the cancel can also happen at the same moment. The entry marks an order paid only when it is still `pending`, checked and written in one statement with `claimUpdate` from [payload-tx](https://plugins.xtr.dev/tx/index.html). When the cancel wins, the payment is refunded. An order that becomes `cancelled` while it has a `succeeded` payment it did not know about also gets that payment refunded. Read [A payment for a cancelled order](https://plugins.xtr.dev/ecommerce/billing.html#a-payment-for-a-cancelled-order).

## A refund

An admin, or staff with `shop:manage`, selects **Refund order** in the order's sidebar. The button calls `POST /api/orders/:id/refund` of the billing entry, which refunds every paid payment of the order through billing's `refundPayment`, under the key `order-<order id>-payment-<payment id>`. A double click returns the same refund.

When the provider confirms, the payment becomes `refunded`. The billing entry then sets the order to `refunded`, and the shop puts the stock and the coupon use back. Kiln's access rule on billing's `refunds` lets a member read the refunds of their own payments.

Kiln registers billing's `refundJobs` on the `billing` queue. A refund an admin creates by hand under **Billing → Refunds** is a reservation, and the job sends it to the provider. A sweep every five minutes picks up refunds left pending ([`src/plugins/billing.ts`](https://github.com/xtr-dev/payload-showcase/blob/v0.10.7/src/plugins/billing.ts#L538-L541)). Read [Refunds](https://plugins.xtr.dev/billing/refunds.html) and [Refund an order](https://plugins.xtr.dev/ecommerce/billing.html#refund-an-order).

## Jobs and retries

Three plugins work through Payload's job queue. Kiln runs each queue with a cron. The config file of each plugin adds its cron to `jobs.autoRun` and keeps the crons the other files added:

| Queue | Cron | Added in | Runs |
| --- | --- | --- | --- |
| `mail-priority` | every 5 seconds | `src/plugins/mailing.ts` | Order and booking emails |
| `mail` | every 15 seconds | `src/plugins/mailing.ts` | Other email, when due |
| `automation` | every minute | `src/plugins/automation.ts` | Scheduled workflow triggers |
| `billing` | every minute | `src/plugins/billing.ts` | Refund jobs and the refund sweep |

This is how the mail runner merges ([`src/plugins/mailing.ts`](https://github.com/xtr-dev/payload-showcase/blob/v0.10.7/src/plugins/mailing.ts#L177-L194)):

```typescript
const withMailJobRunner: Plugin = (config) => {
  const jobs = config.jobs ?? {}
  const ours = [
    { cron: '*/5 * * * * *', queue: MAIL_QUEUES.priority, limit: 10 },
    { cron: '*/15 * * * * *', queue: MAIL_QUEUES.default, limit: 25 },
  ]
  const existing = jobs.autoRun
  // ...
      autoRun:
        typeof existing === 'function'
          ? async (payload) => [...(await existing(payload)), ...ours]
          : [...(existing ?? []), ...ours],
```

Each plugin retries its own work:

- payload-mailing retries a failed send. Kiln sets `retryAttempts: 3`. Read [Queue](https://plugins.xtr.dev/mailing/queue.html).
- payload-automation retries a step only when the step declares `retryOnFailure`. Kiln's shop steps do not, and every seeded workflow stops at the first failed step. The next run, a minute later, finds the same orders again. Read [Retries and timeout](https://plugins.xtr.dev/automation/retries-and-timeout.html).
- payload-billing's refund sweep picks up refunds that did not finish. A late-payment refund that fails is logged, and an admin retries it from the payment.

## How duplicates are avoided

Each message and each refund is tied to the order, so a hook or webhook that runs twice does nothing the second time:

- The confirmation email: `hasConfirmation` counts the `emails` with the order and the template `order-confirmation`.
- The shipped email and notification: `sendOrderShipped` and `notifyOrderShipped` count the order's earlier ones, so an order moved back and to `shipped` again sends nothing.
- The workflow: its condition requires the change into `paid`, so a later update of a paid order does not run it.
- Refunds: billing's idempotency keys, `late-payment-<payment id>` and `order-<order id>-payment-<payment id>`.
- The order: the plugin claims the cart while it makes an order, and the billing entry claims the order before it marks it paid.
- Email sends: payload-mailing claims an email with one conditional statement before each attempt, so two jobs never send it both.

## A studio membership renews every month

A studio membership is a subscription of payload-subscriptions. Each membership plan has a monthly price in the plugin's `prices` collection, linked to the plan by `product`. The amount is the plan's price in cents, VAT included, like every other amount in Kiln.

Joining a plan calls `createSubscription` with billing's test provider (or Mollie when it is configured). The first payment goes through the same checkout page as a booking, and saves the payment method. The subscription is `active` once that payment succeeds. The code is in `src/lib/membership.ts`.

The plugin's renewal task, `subscriptionRenewals`, is scheduled every 15 minutes on the `subscriptions` queue, and `jobs.autoRun` runs that queue every minute (`src/plugins/subscriptions.ts`). Each run charges the memberships whose month has ended. A declined renewal makes the membership `past_due`, with an open invoice. The account page has a button that pays that invoice with `payOpenInvoice`, and the card used there is charged from then on.

Kiln connects the plugin to the rest of the site in four places:

- The subscriptions collection gets an `afterChange` hook that sends the member an email through payload-mailing: membership started, renewal failed, and cancelled. The cancellation email is sent once, when the member cancels, and names the last day. When the renewal run ends the membership on that day, the hook sends nothing more. Kiln does not use the plugin's `onStatusChange`: it runs after the change is committed, and asking to cancel at the end of the month is no change of status, so it is not called for that.
- A payment of a subscription gets the member as `member` when it is created. Billing's read access for members goes by that field.
- A workshop has `includedInMembership`. When a member whose membership is `trialing`, `active` or `past_due` books a session of such a workshop, a `beforeChange` hook on bookings sets the amount to 0. The booking checkout then confirms the booking without a payment, as it does for any free seat.
- Members read their own subscriptions (`customer` is the member). Nobody writes them through the API: the account page calls `cancelSubscription`, `resumeSubscription` and `payOpenInvoice` from server actions, after a check that the membership is the member's.

## What Kiln simplifies

Kiln is a public demo, and some choices fit a demo and not a shop that takes money:

- The test provider is on in production (`allowInProduction: true`). Anyone with a payment's checkout URL can settle it. A real shop leaves this off and uses Mollie or Stripe.
- Stripe is registered but not used for checkout, because its provider needs a Stripe.js payment form that Kiln does not have.
- The database is SQLite, which has no transactions in Kiln. The billing entry then refunds a late payment at once instead of after the commit. On Postgres the payment's status change, the order update and the claim share one transaction.
- Without SMTP settings, mail is captured in `mail-outbox` and shown at `/mailbox` instead of sent.
- Kiln never calls payload-mailing's `retryFailedEmails`. An email whose send was cut off by a crash stays `processing`. A production shop calls it on a schedule, see [Recommended production setup](https://plugins.xtr.dev/mailing/queue.html#recommended-production-setup).
- The job crons run inside the web server process. A larger shop runs a separate worker.
- There is one VAT rate, prices include it, and shipping is a flat €6.95, free from €75.
- Kiln has no migrations: the schema is pushed in development and copied into the Docker image. A production shop creates a migration for each plugin upgrade, as each plugin's upgrade guide describes.
- A seeded membership asks billing's test provider to decline its renewals (`testRenewalOutcome` in its `metadata`), so the demo has a membership that is past due. Paying the open invoice removes that request.
- A refund is always for the whole order. A refund of a shipped order puts its stock back on sale even if the goods do not come back.

[`docs/ARCHITECTURE.md`](ARCHITECTURE.md) describes the rest of Kiln: bookings, memberships, the read-only viewer and the Docker image.
