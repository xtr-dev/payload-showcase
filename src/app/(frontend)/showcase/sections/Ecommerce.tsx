import { ButtonLink, Card } from '@/components/ui'
import { formatPrice } from '@/lib/format'
import { getPayloadClient } from '@/lib/payload'
import { FREE_SHIPPING_FROM, SHIPPING_FLAT, STALE_ORDER_MINUTES } from '@/lib/shop'

import { checkoutProvider } from '@/plugins/billing'

import { getAudience } from '../audience'
import { ShowcaseSection, WiringNotes, WiringSteps } from '../ShowcaseSection'

const STEPS = [
  [
    'Cart',
    'Adding a mug creates a cart for the browser’s visitor cookie. The plugin’s helpers keep its lines and subtotal, and the site never takes a cart id or a price from the request.',
  ],
  [
    'Checkout',
    'A guest or a member gives an address. The plugin turns the cart into an order: it prices the lines from the products, applies the discount code and takes the stock.',
  ],
  [
    'Pay',
    'The order gets an invoice and a payment from payload-billing. When the payment succeeds, a hook marks the order paid; when it fails, the order is cancelled and the plugin restocks it. The payment provider sends the customer back with the payment’s return token, which lets their browser open the order for an hour.',
  ],
  [
    'Notify',
    'A paid order is confirmed by email (payload-mailing). When an admin sets it to shipped, a second email goes out, to guests too, and a member also hears about it in their inbox (payload-notifications).',
  ],
  [
    'Automate',
    `Two payload-automation workflows run in the background. One warns the admin when a product in a paid order runs low on stock, and the other cancels orders left unpaid for ${STALE_ORDER_MINUTES} minutes.`,
  ],
] as const

/** Live numbers from the shop, without any personal data. */
const getTotals = async () => {
  const payload = await getPayloadClient()
  const [products, paid, coupons] = await Promise.all([
    payload.find({
      collection: 'products',
      where: { status: { equals: 'active' } },
      limit: 0,
      pagination: false,
      depth: 0,
      select: { inventory: true, variants: true },
    }),
    payload.count({ collection: 'orders', where: { paymentStatus: { equals: 'paid' } } }),
    payload.count({ collection: 'coupons', where: { status: { equals: 'active' } } }),
  ])
  const inStock = products.docs.reduce(
    (sum, product) =>
      sum +
      (product.variants?.length
        ? product.variants.reduce((n, variant) => n + (variant.inventory ?? 0), 0)
        : (product.inventory?.quantity ?? 0)),
    0,
  )
  return {
    products: products.docs.length,
    inStock,
    paidOrders: paid.totalDocs,
    coupons: coupons.totalDocs,
  }
}

/** Showcase for @xtr-dev/payload-ecommerce: live shop numbers and what to try in the shop. */
export const EcommerceShowcase = async () => {
  const [totals, { audience }] = await Promise.all([getTotals().catch(() => null), getAudience()])
  return (
    <ShowcaseSection
      id="ecommerce"
      title="The studio shop"
      summary="The shop sells the studio’s mugs, bowls, tools and clay. Products, carts, discount codes and orders come from the ecommerce plugin. The other five plugins take the payment, send the emails and inbox messages, switch the shop on and watch the stock."
      audience={
        audience === 'viewer'
          ? 'This account is read-only and cannot order. The seeded orders, products and discount codes are in the admin panel.'
          : audience === 'visitor'
            ? 'The shop needs no account: a guest gets back to their order through the link in the order email.'
            : undefined
      }
      tryIt={[
        ['Shop', '/shop'],
        ['Cart', '/shop/cart'],
        ['My studio', '/account'],
        ['Orders (admin)', '/admin/collections/orders'],
      ]}
      tone="bisque"
      wiring={
        <>
          <WiringSteps title="What happens to an order" steps={STEPS} />
          <WiringNotes
            notes={[
              'A product can have variants with their own stock and price: the Speckled mug comes in three glazes, and the cobalt one costs more.',
              'There are three kinds of discount code: a percentage, a fixed amount with a minimum order, and free shipping.',
              'When a code is refused, the plugin gives a reason and the shop turns it into a message of its own, such as “This code works from €40.”',
              'An order that loses the last piece to someone else is rejected with its cause, so checkout can say which item it was.',
              'Every order has an access token, hidden from the API and the admin panel. The link in the order email carries it, which is how a guest opens their order.',
              'An order’s email address and member are fixed once the order is placed, so nobody can redirect its emails, and the link in them, to another mailbox or account.',
              'Visitors can read categories and active products, and nothing else. A member can read their own cart and orders. Only admins can read discount codes.',
              `Prices are stored in whole cents and include VAT. Shipping costs ${formatPrice(SHIPPING_FLAT)} and is free from ${formatPrice(FREE_SHIPPING_FROM)}.`,
            ]}
          />
        </>
      }
    >
      <Card
        as="section"
        className="p-6 sm:p-8"
        data-testid="ecommerce-showcase"
        aria-labelledby="ecommerce-demo-heading"
      >
        <h3 id="ecommerce-demo-heading" className="text-2xl text-ink">
          Order something
        </h3>
        <p className="mt-3 text-ink-soft">
          Try <code className="font-mono">WELCOME10</code> for 10% off,{' '}
          <code className="font-mono">FREESHIP</code> for free shipping, or sign in and use{' '}
          <code className="font-mono">STUDIO5</code> (€5 off from €40, once per member). The
          Kiln-door vase is sold out and there is one Ochre serving plate left, so you can see what
          the shop does when stock runs out.
          {checkoutProvider() === 'test' &&
            ' Payment goes through payload-billing’s test provider, so no money moves.'}
        </p>
        <div className="mt-5 flex flex-wrap gap-3">
          <ButtonLink href="/shop" size="sm">
            Visit the shop
          </ButtonLink>
          <ButtonLink href="/shop/speckled-mug" size="sm" variant="outline">
            Pick a glaze
          </ButtonLink>
        </div>

        {totals && (
          <dl className="mt-8 grid grid-cols-2 gap-4 border-t border-line pt-6 text-center sm:grid-cols-4">
            <div>
              <dt className="text-sm text-ink-soft">Products for sale</dt>
              <dd className="font-display text-3xl font-semibold text-ink">{totals.products}</dd>
            </div>
            <div>
              <dt className="text-sm text-ink-soft">Pieces in stock</dt>
              <dd className="font-display text-3xl font-semibold text-ink">{totals.inStock}</dd>
            </div>
            <div>
              <dt className="text-sm text-ink-soft">Orders paid</dt>
              <dd className="font-display text-3xl font-semibold text-ink">{totals.paidOrders}</dd>
            </div>
            <div>
              <dt className="text-sm text-ink-soft">Discount codes</dt>
              <dd className="font-display text-3xl font-semibold text-ink">{totals.coupons}</dd>
            </div>
          </dl>
        )}
      </Card>
    </ShowcaseSection>
  )
}
