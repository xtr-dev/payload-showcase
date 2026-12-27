import {
  getEcommerce,
  getOrderRejection,
  isSameCartLine,
  resolveUnitPrice,
  type CouponRefusalReason,
  type OrderRejection,
  type OrderResult,
} from '@xtr-dev/payload-ecommerce'
import { sendEmail } from '@xtr-dev/payload-mailing'
import { type Payload, type PayloadRequest, ValidationError } from 'payload'
import { email as validateEmailField } from 'payload/shared'

import type { Category, Email, Notification, Order, Product, User } from '@/payload-types'
import { checkoutProvider, VAT_CATEGORY } from '@/plugins/billing'

import { paymentLink } from './checkout'
import { formatPrice } from './format'
import { MAIL_QUEUES, siteUrl, TEMPLATES } from './mailing'
import { notifyMember } from './notifications'
import { richText, type RichTextValue } from './richtext'
import { orderPath } from './orderLinks'
import { siteOrigin } from './siteOrigin'

export { orderPath }

/**
 * An order as the plugin's order helpers return it: the order's own fields, with `user` and
 * `coupon` as ids and each line's product reduced to its id, title, slug, SKU and pictures. This
 * is what the storefront works with; code that needs the whole product, user or coupon document
 * reads it itself.
 */
export type ShopOrder = OrderResult<Order>

/**
 * The studio shop's storefront logic, built on @xtr-dev/payload-ecommerce.
 *
 * The plugin's helpers bypass access control, because a guest cart belongs to nobody the API can
 * identify. Everything here therefore takes the cart's owner (see `CartOwner`): the signed-in
 * member, or for a guest the visitor's cart session id (the httpOnly `kiln_vid` cookie, see
 * src/proxy.ts). Only the cart of that owner is ever loaded: a cart id, a price or a total never
 * comes from the browser. A member's cart follows the account to every browser, and the guest
 * cart of the browser they sign in with is merged into it (`mergeGuestCart`). Product ids from the browser are read with the public access
 * rule, so only active products can be added.
 *
 * Checkout (`placeOrder`) creates the order from that cart with the plugin, which prices the lines
 * and applies the coupon itself, and then starts a payment through @xtr-dev/payload-billing. A
 * guest reaches their order afterwards with a short-lived grant cookie for that order (set at
 * checkout and again when the payment provider sends them back), and later with the link in
 * their confirmation email, which carries the order's access token; see ./orderLinks.ts.
 *
 * Once an order is paid its customer gets a confirmation email, a member is told in their inbox
 * when it ships, and orders left unpaid are cancelled by `cancelStaleOrders`; the hooks and the
 * workflow step that call these live in src/plugins/ecommerce.ts.
 *
 * Nothing here reads cookies or imports the Payload config, so the integration tests call these
 * functions directly; the server actions in src/components/shop/actions.ts are thin wrappers.
 */

/** Flat shipping rate in cents, VAT included. */
export const SHIPPING_FLAT = 695
/** Item subtotal in cents from which shipping is free. The coupon discount is not subtracted. */
export const FREE_SHIPPING_FROM = 7500
/** Dutch standard VAT rate in percent. Shop prices include it. */
export const VAT_RATE = 21
/**
 * The most units of one product (and variant) a single cart may hold. Also the plugin's
 * `maxQuantityCap` (src/plugins/ecommerce.ts), so a cart line's `maxQuantity` never exceeds it.
 */
export const MAX_LINE_QUANTITY = 10

/** Thrown for anything the visitor can fix; its message is shown in the form. */
export class ShopError extends Error {}

/**
 * Accepts the visitor cookie as a cart session id only when it looks like the UUID that
 * src/proxy.ts hands out, so an arbitrary cookie value is never stored or queried.
 */
export const toCartSession = (value: string | null | undefined): string | null =>
  typeof value === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)
    ? value.toLowerCase()
    : null

/**
 * Whose cart to use: a guest's cart session id (see `toCartSession`), or the signed-in member.
 */
export type CartOwner = string | { userId: number }

/**
 * The cart owner of a request: the member when someone is signed in, and otherwise the browser's
 * visitor cookie. Null when there is neither, so there is no cart to read or change.
 */
export const cartOwnerFor = (
  user: Pick<User, 'id'> | null | undefined,
  visitorCookie: string | null | undefined,
): CartOwner | null => (user ? { userId: user.id } : toCartSession(visitorCookie))

/** The owner in the form the plugin's cart helpers take. */
const pluginOwner = (owner: CartOwner): { userId?: number; sessionId?: string } =>
  typeof owner === 'string' ? { sessionId: owner } : { userId: owner.userId }

/** The owner's current cart as the plugin shows it, or null when there is none. */
const findCart = (payload: Payload, owner: CartOwner) => {
  const { cart: carts } = getEcommerce(payload)
  return typeof owner === 'string'
    ? carts.getCart(undefined, owner)
    : carts.getCart(owner.userId, undefined)
}

/** A whole number from form input, or null when it is anything else (decimals, text, empty). */
const toInteger = (value: unknown): number | null => {
  const text = typeof value === 'number' ? String(value) : typeof value === 'string' ? value : ''
  return /^\d{1,9}$/.test(text.trim()) ? Number(text.trim()) : null
}

export const shippingFor = (subtotal: number): number =>
  subtotal <= 0 || subtotal >= FREE_SHIPPING_FROM ? 0 : SHIPPING_FLAT

/** The VAT that is part of a VAT-inclusive amount, in cents. */
export const includedVat = (total: number): number =>
  Math.round((total * VAT_RATE) / (100 + VAT_RATE))

/** The fields of a picture that the storefront renders; see `MediaImage`. */
export interface ShopImage {
  url?: string | null
  alt?: string | null
  width?: number | null
  height?: number | null
}

export interface Stock {
  /** Units that can still be ordered; null when the product does not track stock. */
  available: number | null
  state: 'in' | 'low' | 'out'
  /** Short label for a badge; empty when there is nothing worth saying. */
  label: string
}

const describeStock = (available: number, lowStockThreshold: number): Stock => {
  if (!Number.isFinite(available)) return { available: null, state: 'in', label: '' }
  if (available <= 0) return { available: 0, state: 'out', label: 'Sold out' }
  if (available === 1) return { available, state: 'low', label: 'Last one' }
  if (available <= lowStockThreshold) {
    return { available, state: 'low', label: `Only ${available} left` }
  }
  return { available, state: 'in', label: '' }
}

/**
 * Stock per variant name of a product (the empty string for a product without variants), as the
 * plugin counts it: a variant with its own inventory number is counted on its own.
 */
export const getStock = async (
  payload: Payload,
  product: Product,
): Promise<Record<string, Stock>> => {
  const { products } = getEcommerce(payload)
  const names = product.variants?.length ? product.variants.map((v) => v.name) : ['']
  const threshold = product.inventory?.lowStockThreshold ?? 0
  const entries = await Promise.all(
    names.map(async (name) => {
      const { quantity } = await products.checkInventory(product.id, 1, name || undefined)
      return [name, describeStock(quantity, threshold)] as const
    }),
  )
  return Object.fromEntries(entries)
}

/** One badge for the whole product: sold out only when every variant is. */
export const summariseStock = (stock: Record<string, Stock>): Stock => {
  const all = Object.values(stock)
  if (all.length === 1) return all[0]
  if (all.every((s) => s.state === 'out')) return { available: 0, state: 'out', label: 'Sold out' }
  return { available: null, state: 'in', label: '' }
}

/** The lowest price a product can be bought for, and whether variants differ from it. */
export const priceRange = (product: Product): { from: number; varies: boolean } => {
  const prices = product.variants?.length
    ? product.variants.map((v) => resolveUnitPrice(product, v.name))
    : [resolveUnitPrice(product)]
  const from = Math.min(...prices)
  return { from, varies: prices.some((p) => p !== from) }
}

/** What the cart and checkout pages show of a line's product. */
export interface CartLineProduct {
  id: number
  /**
   * The product's title. For a product that was taken off sale it is the title the cart line
   * stored while the product was for sale, so the customer can be told what to remove.
   */
  title: string
  /** For the link to the product page; absent once the product is no longer for sale. */
  slug?: string
  /** Ids of the product's categories, which a coupon can be restricted to. */
  categories: number[]
}

export interface CartLine {
  /** Stable React key: product id plus variant name. */
  key: string
  product: CartLineProduct
  variant: string | null
  quantity: number
  /** Price of one unit in cents, from the product (or its variant) as it is now. */
  unitPrice: number
  total: number
  image: ShopImage | null
  /**
   * The highest quantity this line can be set to and still be ordered: what is left in stock
   * after the cart's other lines, and never more than `MAX_LINE_QUANTITY`. 0 when the line can
   * only be removed (sold out, or no longer for sale).
   */
  maxQuantity: number
  /** Why this line cannot be ordered as it is; undefined when it can. */
  problem?: string
  /**
   * Only on a line that names no glaze although its product comes in several. The plugin refuses
   * such a line since 0.7, so only a cart stored before that can hold one. These are the glazes
   * the customer picks from to replace the line (`chooseCartLineVariant`).
   */
  variantChoices?: CartVariantChoice[]
}

/** One glaze a customer can pick for a cart line that was stored without one. */
export interface CartVariantChoice {
  name: string
  /** Price of one unit in cents. */
  price: number
  /** False when the glaze is sold out. */
  available: boolean
}

export interface CartView {
  /** The cart document's id; null while the visitor has no cart. */
  id: number | null
  lines: CartLine[]
  /** Sum of the line totals in cents. */
  subtotal: number
  /** Number of units over all lines. */
  count: number
  /** True when at least one line has a `problem`. */
  blocked: boolean
}

const EMPTY_CART: CartView = { id: null, lines: [], subtotal: 0, count: 0, blocked: false }

/**
 * The cart of this owner with everything a page needs to show it, built from the plugin's cart
 * result. The plugin prices the lines from the products as they are now and says per line how
 * many units can be ordered (`maxQuantity`), so no stock number is read here. A line whose
 * product was archived or set back to draft stays in the cart under the title it was added
 * with, marked as a problem the customer solves by removing it. A line without a glaze for a
 * product that has glazes is marked too, and carries the glazes to choose from.
 */
export const getCartView = async (payload: Payload, owner: CartOwner): Promise<CartView> => {
  const cart = await findCart(payload, owner)
  if (!cart) return EMPTY_CART

  const lines = cart.items.map((item): CartLine => {
    const variant = item.variant?.name ?? null
    // `maxQuantityCap` is always set (src/plugins/ecommerce.ts), so the plugin reports a number.
    const maxQuantity = item.maxQuantity ?? 0
    let problem: string | undefined
    if (item.availability === 'unavailable') problem = 'No longer for sale'
    else if (item.availability === 'variant_required') problem = 'Choose a glaze'
    // Compared with `maxQuantity` rather than read from `availability`: `maxQuantity` also counts
    // what the cart's other lines take from the same stock.
    else if (item.quantity > maxQuantity) {
      problem = maxQuantity === 0 ? 'Sold out' : `Only ${maxQuantity} left`
    }
    return {
      key: `${item.product.id}:${variant ?? ''}`,
      product: {
        id: item.product.id as number,
        title: item.product.title ?? 'An item that was removed from the shop',
        slug: item.product.slug,
        categories: (item.product.categories ?? []) as number[],
      },
      variant,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      total: item.total,
      image: item.product.image ?? null,
      maxQuantity,
      problem,
      variantChoices:
        item.availability === 'variant_required'
          ? (item.variantChoices ?? []).map((choice) => ({
              name: choice.name,
              price: choice.price ?? 0,
              available: choice.available,
            }))
          : undefined,
    }
  })
  return {
    id: cart.id as number,
    lines,
    subtotal: cart.subtotal,
    count: lines.reduce((sum, line) => sum + line.quantity, 0),
    blocked: lines.some((line) => line.problem),
  }
}

/**
 * Hands the carts of one cart session to another, for when a browser gets a new visitor cookie
 * and has to keep what is in its cart. Carts the new session already has are left as they are.
 */
export const moveCartSession = async (
  payload: Payload,
  from: string,
  to: string,
): Promise<void> => {
  if (from === to) return
  await payload.update({
    collection: 'carts',
    where: { sessionId: { equals: from } },
    data: { sessionId: to },
  })
}

/** Units in this owner's cart, for the header. Reads the cart without loading its products. */
export const getCartCount = async (payload: Payload, owner: CartOwner): Promise<number> => {
  const { docs } = await payload.find({
    collection: 'carts',
    where: {
      and: [
        typeof owner === 'string'
          ? { sessionId: { equals: owner }, user: { exists: false } }
          : { user: { equals: owner.userId } },
        { expiresAt: { greater_than: new Date().toISOString() } },
      ],
    },
    sort: '-updatedAt',
    limit: 1,
    depth: 0,
  })
  return (docs[0]?.items ?? []).reduce((sum, item) => sum + item.quantity, 0)
}

/**
 * Takes the carts that belong to a member off a browser's visitor cookie, so a guest using that
 * browser later can never reach them. A member's cart is found through the account, so it does
 * not need the cookie. Checkout before carts followed the account wrote the signed-in member into
 * the browser's cart, which left carts naming both; nothing writes such a cart any more.
 *
 * With a session id only that browser's carts are changed; without one, every such cart is (see
 * `upgradeKeptData`). Returns how many carts it changed.
 */
export const detachAccountCarts = async (payload: Payload, sessionId?: string): Promise<number> => {
  const { docs } = await payload.update({
    collection: 'carts',
    where: {
      and: [
        { user: { exists: true } },
        sessionId ? { sessionId: { equals: sessionId } } : { sessionId: { exists: true } },
      ],
    },
    data: { sessionId: null },
    depth: 0,
  })
  return docs.length
}

/**
 * Merges the guest cart of a browser into the cart of the member who signs in with it, so the
 * member keeps what they added before signing in and the browser holds no guest cart afterwards.
 *
 * When the member has no cart yet, the guest cart becomes theirs as it is. Otherwise each guest
 * line is added to the member's cart; a line both carts have gets the sum, up to
 * `MAX_LINE_QUANTITY`. A line the shop refuses now (the product went off sale, or the glaze is
 * gone) is left out. The guest cart is deleted at the end.
 */
export const mergeGuestCart = async (
  payload: Payload,
  sessionId: string,
  userId: number,
): Promise<void> => {
  const { cart: carts } = getEcommerce(payload)
  // A cart of the browser that names a member is that member's, whoever signs in now: it stays
  // with its member and is not merged.
  await detachAccountCarts(payload, sessionId)
  const guest = await carts.getCart(undefined, sessionId, { fullDocument: true })
  if (!guest) return
  const member = await carts.getCart(userId, undefined, { fullDocument: true })
  if (!member) {
    await payload.update({
      collection: 'carts',
      id: guest.id,
      data: { user: userId, sessionId: null },
    })
    return
  }
  for (const item of guest.items ?? []) {
    const productId = relId(item.product)
    if (typeof productId !== 'number') continue
    const variant = item.variant || null
    const inCart =
      member.items?.find((line) => isSameCartLine(line, productId, variant))?.quantity ?? 0
    const quantity = Math.min(item.quantity, MAX_LINE_QUANTITY - inCart)
    if (quantity <= 0) continue
    await carts
      .addToCart({ productId, quantity, variant: variant ?? undefined, userId })
      .catch((error: unknown) => {
        if (!getOrderRejection(error)) throw error
      })
  }
  await payload.delete({ collection: 'carts', id: guest.id })
}

export interface CartLineInput {
  productId: unknown
  variant?: unknown
  quantity: unknown
}

/**
 * Reads the product a cart change is about, by the id that came from the browser. It is read
 * with the public access rule, so drafts and archived products count as not found. Whether the
 * glaze fits the product is not checked here: the plugin refuses a glaze the product does not
 * have, and a missing one where the product has glazes, when the line is written.
 */
const resolveLine = async (
  payload: Payload,
  input: CartLineInput,
): Promise<{ product: Product; variant: string | null }> => {
  const productId = toInteger(input.productId)
  const product = productId
    ? await payload.findByID({
        collection: 'products',
        id: productId,
        depth: 0,
        disableErrors: true,
        overrideAccess: false,
      })
    : null
  if (!product) throw new ShopError('That product is no longer for sale.')
  const variant = typeof input.variant === 'string' && input.variant ? input.variant : null
  return { product, variant }
}

/**
 * Refuses a quantity the cart could never be ordered with.
 *
 * Stock is only looked at for a line the plugin would take (`products.checkLine` returns no
 * refusal): one of the product's glazes, or no glaze when it has none. For any other line the
 * plugin would report the product's own stock number, which says nothing about the line (a
 * product with glazes keeps its stock per glaze), and the visitor would read "sold out" where the
 * plugin's refusal of the line itself is the real answer. That refusal comes from the write that
 * follows, which turns it into the message for the visitor.
 */
const assertOrderable = async (
  payload: Payload,
  product: Product,
  variant: string | null,
  quantity: number,
): Promise<void> => {
  if (quantity > MAX_LINE_QUANTITY) {
    throw new ShopError(`You can order up to ${MAX_LINE_QUANTITY} of one item.`)
  }
  const { products } = getEcommerce(payload)
  if (await products.checkLine(product.id, variant ?? undefined)) return
  const stock = await products.checkInventory(product.id, quantity, variant ?? undefined)
  if (!stock.available) {
    throw new ShopError(
      stock.quantity > 0
        ? `Only ${stock.quantity} left of ${product.title}${variant ? ` in ${variant}` : ''}.`
        : `${product.title}${variant ? ` in ${variant}` : ''} is sold out.`,
    )
  }
}

/**
 * Turns the plugin's refusal of a cart change into a message for the visitor: the line names a
 * glaze the product does not have or none where it has several, the cart is being checked out in
 * another tab at this moment, or the product was taken off sale between the site's own check and
 * the write. `product` is the product of the line, so the message can name it. Any other error is
 * passed on unchanged.
 */
const rethrowCartRefusal =
  (product?: Pick<Product, 'id' | 'title'>) =>
  (error: unknown): never => {
    const rejection = getOrderRejection(error)
    if (rejection) {
      throw new ShopError(orderRefusal(rejection, product ? [{ product, variant: null }] : []))
    }
    throw error
  }

/** Adds units of a product to this owner's cart, creating the cart when there is none. */
export const addToCart = async (
  payload: Payload,
  owner: CartOwner,
  input: CartLineInput,
): Promise<void> => {
  const quantity = toInteger(input.quantity)
  if (!quantity || quantity > MAX_LINE_QUANTITY) {
    throw new ShopError(`Choose a quantity between 1 and ${MAX_LINE_QUANTITY}.`)
  }
  const { product, variant } = await resolveLine(payload, input)

  const { cart: carts } = getEcommerce(payload)
  const cart = await findCart(payload, owner)
  const inCart =
    cart?.items.find((item) => isSameCartLine(item, product.id, variant))?.quantity ?? 0
  await assertOrderable(payload, product, variant, inCart + quantity)

  await carts
    .addToCart({
      productId: product.id,
      quantity,
      variant: variant ?? undefined,
      ...pluginOwner(owner),
    })
    .catch(rethrowCartRefusal(product))
}

/**
 * Sets the quantity of one line of this owner's cart; 0 removes the line. The line has to be in
 * the visitor's own cart already, so this cannot be used to add products.
 */
export const setCartLineQuantity = async (
  payload: Payload,
  owner: CartOwner,
  input: CartLineInput,
): Promise<void> => {
  const quantity = toInteger(input.quantity)
  if (quantity === null) throw new ShopError('Enter a whole number.')
  const productId = toInteger(input.productId)
  const variant = typeof input.variant === 'string' && input.variant ? input.variant : null

  const { cart: carts } = getEcommerce(payload)
  const cart = await findCart(payload, owner)
  const line = cart?.items.find((item) => isSameCartLine(item, productId, variant))
  if (!cart || !line || !productId) throw new ShopError('That item is not in your cart.')

  // The cart was found by its owner; passing the owner makes the plugin check that again on the
  // write, so a cart id can never act on another visitor's cart.
  const checked = pluginOwner(owner)
  if (quantity === 0) {
    await carts
      .removeFromCart({ cartId: cart.id, owner: checked, productId, variant })
      .catch(rethrowCartRefusal())
    return
  }
  // Removing a product that is no longer for sale is always possible; changing its quantity is not.
  const { product } = await resolveLine(payload, { productId, variant, quantity })
  await assertOrderable(payload, product, variant, quantity)
  await carts
    .updateCartItem({ cartId: cart.id, owner: checked, productId, quantity, variant })
    .catch(rethrowCartRefusal(product))
}

/**
 * Replaces a cart line that names no glaze by the same quantity of the product in the glaze the
 * customer picked, the way the plugin's upgrade guide describes: the glaze is added first, and
 * the line without one is removed once that worked. When the glaze cannot be added (sold out, or
 * fewer left than the line's quantity) the cart stays as it was and the reason is thrown.
 */
export const chooseCartLineVariant = async (
  payload: Payload,
  owner: CartOwner,
  input: Pick<CartLineInput, 'productId' | 'variant'>,
): Promise<void> => {
  const productId = toInteger(input.productId)
  const variant = typeof input.variant === 'string' && input.variant ? input.variant : null
  const { cart: carts } = getEcommerce(payload)
  const cart = await findCart(payload, owner)
  const line = cart?.items.find((item) => isSameCartLine(item, productId, null))
  if (!cart || !line || !productId) throw new ShopError('That item is not in your cart.')
  if (!variant) throw new ShopError('Choose a glaze first.')

  await addToCart(payload, owner, {
    productId,
    variant,
    quantity: Math.min(line.quantity, MAX_LINE_QUANTITY),
  })
  await carts
    .removeFromCart({ cartId: cart.id, owner: pluginOwner(owner), productId, variant: null })
    .catch(rethrowCartRefusal())
}

export interface Quote {
  subtotal: number
  /** Amount the coupon takes off the subtotal. */
  discount: number
  shipping: number
  /** What the customer pays: subtotal − discount + shipping. VAT is included. */
  total: number
  /** The VAT contained in `total`. */
  vat: number
  /** The applied coupon; undefined when no code was given or it was refused. */
  coupon?: { code: string; freeShipping: boolean }
  /** Why the given code was refused, in words for the customer. */
  couponError?: string
}

/** A coupon code as typed by a customer, tidied; null when it cannot be a code at all. */
export const normaliseCouponCode = (value: unknown): string | null => {
  const code = typeof value === 'string' ? value.trim().toUpperCase() : ''
  return /^[A-Z0-9_-]{1,40}$/.test(code) ? code : null
}

/**
 * Why a coupon code was refused, in the shop's own words. The plugin reports the first of its
 * rules that failed as `reason`, with the coupon's minimum amount when that is what was missed;
 * its `error` text is meant for logs. It gives the same two values when it validates a code for a
 * quote and when it rejects an order for its coupon, so both are worded here.
 */
const couponRefusal = (refusal: { reason: CouponRefusalReason; minPurchase?: number }): string => {
  switch (refusal.reason) {
    case 'not_found':
      return 'We don’t know that code.'
    case 'customer_required':
      // A per-customer limit is counted over the customer's orders, which a guest has none of.
      return 'Sign in to use this code: it works once per customer.'
    case 'customer_limit':
      return 'You have already used this code.'
    case 'min_purchase':
      return `This code works from ${formatPrice(refusal.minPurchase ?? 0)}.`
    case 'expired':
      return 'This code has expired.'
    case 'not_yet_valid':
      return 'This code isn’t valid yet.'
    case 'usage_limit':
      return 'This code has been used as often as it could be.'
    case 'not_applicable':
      return 'This code doesn’t apply to anything in your cart.'
    case 'inactive':
      return 'This code can’t be used right now.'
  }
}

/**
 * What an order for this cart would cost, with an optional coupon code checked by the plugin for
 * this cart and customer. The order created at checkout runs the same coupon rules again, so a
 * quote is a preview and never the source of an order's amounts.
 */
export const quoteCart = async (
  payload: Payload,
  cart: Pick<CartView, 'lines' | 'subtotal'>,
  { couponCode, user }: { couponCode?: string | null; user?: Pick<User, 'id'> | null } = {},
): Promise<Quote> => {
  const { coupons, orders } = getEcommerce(payload)
  const subtotal = cart.subtotal
  let shipping = shippingFor(subtotal)
  let discount = 0
  let coupon: Quote['coupon']
  let couponError: string | undefined

  if (couponCode) {
    const code = normaliseCouponCode(couponCode)
    if (!code) {
      // Not something a code can look like, so it is never sent to the database.
      couponError = 'We don’t know that code.'
    } else {
      const categoryIds = cart.lines.flatMap((line) => line.product.categories)
      const result = await coupons.validateCoupon({
        code,
        cartTotal: subtotal,
        userId: user?.id,
        productIds: cart.lines.map((line) => line.product.id),
        categoryIds,
      })
      if (result.valid) {
        discount = result.discount
        if (result.freeShipping) shipping = 0
        coupon = { code, freeShipping: result.freeShipping }
      } else {
        couponError = couponRefusal(result)
      }
    }
  }

  const total = orders.calculateTotal({ subtotal, discount, shipping, tax: 0 })
  return { subtotal, discount, shipping, total, vat: includedVat(total), coupon, couponError }
}

/** The shop's categories in the order they were created, for the filter on /shop. */
export const getShopCategories = async (payload: Payload): Promise<Category[]> => {
  const { docs } = await payload.find({
    collection: 'categories',
    sort: 'id',
    depth: 0,
    limit: 50,
    overrideAccess: false,
  })
  return docs
}

/** A search word as typed on /shop, trimmed and cut to a length nobody needs more of. */
export const normaliseShopSearch = (value: unknown): string =>
  typeof value === 'string' ? value.trim().slice(0, 60) : ''

/**
 * The products for sale that /shop lists, oldest first. `search` looks in the title, the SKU,
 * the description and the summary on the product's card, through the plugin's `getProducts`.
 * The plugin searches the description's text in `products.descriptionText`, which it writes on
 * every save, and the summary because src/plugins/ecommerce.ts names it in
 * `productSearchFields`. Only active products are returned, whoever asks.
 */
export const getShopProducts = async (
  payload: Payload,
  { category, search }: { category?: number; search?: string } = {},
): Promise<Product[]> => {
  const { docs } = await getEcommerce(payload).products.getProducts({
    category,
    search: search || undefined,
    limit: 50,
  })
  return (docs as Product[]).sort((a, b) => a.id - b.id)
}

/**
 * The line under the Pay button of the shop checkout. It says that nothing is charged only while
 * payments go through the billing plugin's test provider, which simulates them. With a Mollie
 * key the payment is Mollie's, and a live key takes real money.
 */
export const checkoutPaymentNote = (provider: 'mollie' | 'test' = checkoutProvider()): string =>
  provider === 'test'
    ? 'Your items are held while you pay. Nothing is charged on this demo.'
    : 'Your items are held while you pay.'

/** Where the shop ships to. The checkout form offers these and the server accepts no other. */
export const SHIPPING_COUNTRIES = [
  { code: 'NL', name: 'Netherlands' },
  { code: 'BE', name: 'Belgium' },
  { code: 'DE', name: 'Germany' },
] as const

/**
 * The tracking page of a shipped order, when staff entered one that is a web address. Anything
 * else (a typo, a `javascript:` URL) gives null, so the order page never renders a link that an
 * admin's field value could turn into script.
 */
export const trackingLink = (order: { trackingUrl?: string | null }): string | null => {
  const value = order.trackingUrl?.trim()
  if (!value) return null
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null
  } catch {
    return null
  }
}

export type CheckoutField =
  'email' | 'firstName' | 'lastName' | 'address1' | 'address2' | 'postalCode' | 'city' | 'country'

export type CheckoutValues = Partial<Record<CheckoutField, string>>

/** A checkout form that was filled in wrongly; `fields` says which inputs and why. */
export class CheckoutError extends ShopError {
  constructor(public fields: CheckoutValues) {
    super('Check the marked fields.')
  }
}

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')

/**
 * Whether Payload will store `value` in an email field, such as an order's `customerEmail`.
 *
 * This is Payload's own check for that field type and not a pattern of the shop's, so the form
 * cannot accept an address (one with quotes or angle brackets, for instance) that the order is
 * then refused for. Such a refusal reaches the customer as "We couldn't place your order" with
 * no field marked. The validator only uses the request to word its message, which is not shown.
 */
const isStorableEmail = (value: string): boolean =>
  value !== '' &&
  validateEmailField(value, {
    required: true,
    req: { payload: {}, t: () => 'invalid' },
  } as unknown as Parameters<typeof validateEmailField>[1]) === true

/**
 * Checks the checkout form. Everything is trimmed and length-limited here, on the server; the
 * form's own `required` and `maxLength` attributes are only a convenience. A signed-in member's
 * email comes from their account, never from the form.
 */
const validateCheckout = (
  raw: Record<string, unknown>,
  user: Pick<User, 'email'> | null | undefined,
): Required<Omit<CheckoutValues, 'address2'>> & { address2?: string } => {
  const errors: CheckoutValues = {}
  const required = (field: CheckoutField, label: string, max: number): string => {
    const value = text(raw[field])
    if (!value) errors[field] = `Enter your ${label}.`
    else if (value.length > max) errors[field] = `Keep your ${label} under ${max} characters.`
    return value
  }

  const email = user ? user.email : text(raw.email).toLowerCase()
  if (!user && (email.length > 254 || !isStorableEmail(email))) {
    errors.email = 'Enter an email address we can send your confirmation to.'
  }
  const firstName = required('firstName', 'first name', 80)
  const lastName = required('lastName', 'last name', 80)
  const address1 = required('address1', 'street and house number', 120)
  const city = required('city', 'town or city', 80)
  const postalCode = required('postalCode', 'postcode', 12)
  if (postalCode && !errors.postalCode && !/^[A-Za-z0-9][A-Za-z0-9 -]+$/.test(postalCode)) {
    errors.postalCode = 'That doesn’t look like a postcode.'
  }
  const address2 = text(raw.address2)
  if (address2.length > 120) errors.address2 = 'Keep this under 120 characters.'
  const country = text(raw.country).toUpperCase()
  if (!SHIPPING_COUNTRIES.some((c) => c.code === country)) {
    errors.country = 'Choose one of the countries we ship to.'
  }

  if (Object.keys(errors).length > 0) throw new CheckoutError(errors)
  return {
    email,
    firstName,
    lastName,
    address1,
    city,
    postalCode,
    country,
    ...(address2 ? { address2 } : {}),
  }
}

const relId = (value: unknown): number | undefined =>
  value && typeof value === 'object' ? (value as { id: number }).id : (value as number | undefined)

/**
 * The order with this number, but only for someone allowed to see it: the holder of its access
 * token, a browser with a valid grant for it, the signed-in member who placed it, or an admin.
 * Anyone else gets null, exactly as for an order number that does not exist, so order numbers
 * cannot be probed.
 *
 * The token is checked by the plugin (`getOrderByToken`), which compares it in constant time and
 * refuses a missing or malformed one. `granted` is the caller's word that it verified the
 * visitor's grant cookie for this order number (`verifyOrderGrant` in ./orderLinks.ts); cookies
 * are not read here. Whichever way the visitor qualifies, the order comes back in the shape of
 * the plugin's order helpers (`ShopOrder`). It contains the token, so it is for server-side
 * rendering only and must not be sent to a browser as a whole.
 */
export const getOrderForVisitor = async (
  payload: Payload,
  orderNumber: unknown,
  {
    token,
    granted = false,
    user,
  }: { token?: unknown; granted?: boolean; user?: Pick<User, 'id' | 'role'> | null },
): Promise<ShopOrder | null> => {
  if (typeof orderNumber !== 'string' || !/^[A-Za-z0-9-]{1,60}$/.test(orderNumber)) return null
  const { orders } = getEcommerce(payload)
  const byToken = await orders.getOrderByToken({ orderNumber, token })
  if (byToken) return byToken
  if (!user && granted !== true) return null
  const { docs } = await payload.find({
    collection: 'orders',
    where: { orderNumber: { equals: orderNumber } },
    depth: 0,
    limit: 1,
  })
  const order = docs[0]
  if (!order) return null
  const allowed = granted === true || user?.role === 'admin' || relId(order.user) === user?.id
  return allowed ? orders.getOrder(order.id) : null
}

/**
 * Where the payment provider sends a shop customer back to. `{returnToken}` is filled in by the
 * billing plugin with the payment's own return token; the route behind this URL
 * (src/app/(frontend)/shop/orders/return/route.ts) looks the payment up by it and lets the browser
 * into the order it paid for. The order's access token is deliberately not part of this URL: it is
 * stored on the payment and sent to the provider, and both are places staff can read.
 */
export const ORDER_RETURN_PATH = '/shop/orders/return?t={returnToken}'

/**
 * How long after a payment was started its return link still lets a browser into the order. The
 * link is a bearer secret that ends up in the provider's dashboard and in browser history, so it
 * stops opening the order once any reasonable checkout is long over.
 */
export const ORDER_RETURN_WINDOW_MS = 24 * 60 * 60 * 1000

/**
 * The shop order a payment return link leads to: the order number to send the browser to, and
 * whether the link still earns a grant for it. Null when the token is not a return token, or
 * belongs to no payment or to a payment for something other than a shop order.
 */
export const getOrderForPaymentReturn = async (
  payload: Payload,
  returnToken: unknown,
  now: number = Date.now(),
): Promise<{ orderNumber: string; grant: boolean } | null> => {
  if (typeof returnToken !== 'string' || !/^[0-9a-f]{32}$/.test(returnToken)) return null
  const { docs } = await payload.find({
    collection: 'payments',
    where: { returnToken: { equals: returnToken } },
    depth: 0,
    limit: 1,
  })
  const payment = docs[0]
  const orderId = relId(payment?.order)
  if (!payment || !orderId) return null
  const order = await payload.findByID({
    collection: 'orders',
    id: orderId,
    depth: 0,
    disableErrors: true,
    select: { orderNumber: true },
  })
  if (!order?.orderNumber) return null
  return {
    orderNumber: order.orderNumber,
    grant: now - new Date(payment.createdAt).getTime() < ORDER_RETURN_WINDOW_MS,
  }
}

/**
 * "Speckled mug (Cobalt)" for an order line, from its populated product. Takes a line of an order
 * document and of the plugin's order result alike; a product that was deleted since has no title.
 */
export const orderLineLabel = (item: {
  product: number | { title?: string | null }
  variant?: string | null
}): string => {
  const title = (typeof item.product === 'object' && item.product.title) || 'Item'
  return item.variant ? `${title} (${item.variant})` : title
}

/**
 * The order's lines at their normal prices, plus shipping, as invoice lines. A coupon's discount
 * is not a line (invoice lines cannot be negative): it goes on the invoice as `discountAmount`,
 * which the billing plugin takes off the lines' subtotal. Amounts include VAT, like every invoice
 * on the site.
 */
const invoiceItems = (order: Order) => {
  const goods = order.items.map((item) => ({
    description: orderLineLabel(item),
    quantity: item.quantity,
    unitAmount: item.price,
    taxCategory: VAT_CATEGORY,
  }))
  const shipping = order.shipping ?? 0
  return shipping > 0
    ? [
        ...goods,
        { description: 'Shipping', quantity: 1, unitAmount: shipping, taxCategory: VAT_CATEGORY },
      ]
    : goods
}

/**
 * Starts the payment for a freshly placed order: an open invoice (for the member, or for a guest
 * under the name and email they gave) and a payment linked to it and to the order. Creating the
 * payment makes the billing plugin ask the provider for a checkout. After paying, the provider
 * sends the customer to the return route (`ORDER_RETURN_PATH`), which takes them to the order
 * page, and the payment's status change marks the order paid or cancels it. That sync is the
 * ecommerce plugin's billing entry (`ecommerceBilling()` in src/plugins/ecommerce.ts).
 *
 * The payment is for the order's `amountDue`, which the plugin keeps as `total − amountPaid +
 * amountRefunded`; for a freshly placed order that is its total.
 */
export const beginOrderCheckout = async ({
  payload,
  order: placed,
  user,
}: {
  payload: Payload
  order: Pick<Order, 'id'>
  user?: Pick<User, 'id'> | null
}): Promise<{ redirectTo: string }> => {
  const order = await payload.findByID({ collection: 'orders', id: placed.id, depth: 1 })
  const page = orderPath(order)

  // Nothing to pay (a coupon covered everything): payments must be at least one cent.
  if (!order.total) {
    await payload.update({
      collection: 'orders',
      id: order.id,
      data: { status: 'processing', paymentStatus: 'paid' },
    })
    return { redirectTo: page }
  }

  const address = order.shippingAddress
  // The plugin copies the shipping address to the order's billing address, because checkout asks
  // for one address. The invoice gets it too, so it says who was billed where.
  const billedTo = order.billingAddress?.address1 ? order.billingAddress : address
  const invoice = await payload.create({
    collection: 'invoices',
    data: {
      billingAddress: {
        line1: billedTo?.address1,
        line2: billedTo?.address2,
        postalCode: billedTo?.postalCode,
        city: billedTo?.city,
        country: billedTo?.country,
      },
      // A member's name and email are copied from their account by the billing plugin's
      // `customerInfoExtractor` (src/plugins/billing.ts). A guest has no account, so the invoice
      // has no customer and carries the name and email given at checkout.
      ...(user
        ? { customer: user.id }
        : {
            customerInfo: {
              name: `${address?.firstName} ${address?.lastName}`,
              email: order.customerEmail,
            },
          }),
      currency: 'EUR',
      status: 'open',
      pricesIncludeTax: true,
      items: invoiceItems(order),
      discountAmount: order.discount ?? 0,
      notes: `Shop order ${order.orderNumber}`,
      metadata: { order: order.orderNumber },
    },
  })
  const provider = checkoutProvider()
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
      // The test provider redirects from a page on this site, so a path works on any host and
      // port; other providers need an absolute URL.
      redirectUrl: provider === 'test' ? ORDER_RETURN_PATH : `${siteOrigin()}${ORDER_RETURN_PATH}`,
      metadata: { invoice: invoice.number, order: order.orderNumber },
    },
  })
  await payload.update({
    collection: 'invoices',
    id: invoice.id,
    data: { payment: payment.id },
  })
  return { redirectTo: paymentLink(payment) }
}

/**
 * Why the plugin refused to create an order, in the shop's own words. The cart was checked just
 * before, so this is what a customer sees when the stock or the coupon changed in between: another
 * order took the last units or the coupon's last use.
 *
 * A stock rejection names the product by id; its title and glaze come from the cart's lines. The
 * number left is only mentioned when the plugin reports one, which it does not when the units
 * were lost to an order placed at the same moment.
 */
export const orderRefusal = (
  rejection: OrderRejection,
  lines: { product: Pick<CartLineProduct, 'id' | 'title'>; variant: string | null }[] = [],
): string => {
  if (rejection.type === 'coupon') {
    return `Your discount code wasn’t applied. ${couponRefusal(rejection)}`
  }
  if (rejection.type === 'cart') {
    // The same cart is being ordered twice: a double click, or checkout open in two tabs.
    return rejection.reason === 'already_ordered'
      ? 'This cart has already been ordered. Check your email for the confirmation before ordering again.'
      : 'Your order is already being placed. Give it a moment and check your cart.'
  }
  if (rejection.type === 'amount') {
    // A subtotal passed by server code did not match the cart's lines. The site passes none, so
    // this would be a bug here and not something the customer can fix.
    return 'We couldn’t place your order. Please try again.'
  }
  if (rejection.type === 'line') {
    if (rejection.reason === 'invalid_quantity') {
      return 'Quantities have to be whole numbers. Change the quantity in your cart and try again.'
    }
    const title = lines.find((line) => String(line.product.id) === String(rejection.product))
      ?.product.title
    const name = title ? `“${title}”` : 'One of your items'
    if (rejection.reason === 'variant_required') {
      // The glazes themselves are on the rejection (`variantChoices`); the cart page offers them
      // on the line, so the message only has to say what is missing.
      return `${name} comes in more than one glaze. Choose one and try again.`
    }
    if (rejection.reason === 'unknown_variant') {
      return `${name} doesn’t come in “${rejection.variant ?? 'that glaze'}”. Choose another glaze.`
    }
    return `${name} is no longer for sale. Remove it from your cart and try again.`
  }
  const ofProduct = lines.filter((line) => String(line.product.id) === String(rejection.product))
  // A variant is only named on the rejection when it keeps its own stock; otherwise the product's
  // shared stock is short and the product is named without a glaze.
  const line = rejection.variant
    ? ofProduct.find((candidate) => candidate.variant === rejection.variant)
    : ofProduct[0]
  const title = line?.product.title ?? ofProduct[0]?.product.title
  const name = title
    ? rejection.variant
      ? `“${title} (${rejection.variant})”`
      : `“${title}”`
    : 'one of your items'
  const left = rejection.available
  if (left === undefined) {
    return `Someone just bought the last of ${name}. Check your cart and try again.`
  }
  return left > 0
    ? `We only have ${left} of ${name} left. Change the quantity in your cart and try again.`
    : `We just sold the last of ${name}. Remove it from your cart and try again.`
}

/**
 * Checkout: turns this owner's cart into an order and starts its payment.
 *
 * The browser supplies an address, an email (guests only) and optionally a coupon code; nothing
 * else. The cart is the one stored under the session, the lines are priced by the plugin from the
 * products, shipping is worked out here, and the coupon is validated and applied by the plugin
 * when it creates the order. Creating the order takes the stock, so an order that turns out to be
 * unpayable is cancelled again to release it.
 */
export const placeOrder = async (
  payload: Payload,
  owner: CartOwner,
  user: Pick<User, 'id' | 'email'> | null | undefined,
  raw: Record<string, unknown>,
): Promise<{ order: ShopOrder; redirectTo: string }> => {
  const form = validateCheckout(raw, user)
  const cart = await getCartView(payload, owner)
  if (!cart.id || cart.lines.length === 0) throw new ShopError('Your cart is empty.')
  if (cart.blocked) {
    throw new ShopError('Some items in your cart can’t be ordered any more. Check your cart.')
  }

  const couponCode = text(raw.couponCode)
  const quote = await quoteCart(payload, cart, { couponCode, user })
  if (quote.couponError)
    throw new ShopError(`Your discount code wasn’t applied. ${quote.couponError}`)

  // The plugin copies the cart's user to the order. A member's cart already names them, and a
  // guest cart names nobody; it is set on every checkout anyway, so the order always belongs to
  // the member who is signed in now, or to nobody.
  await payload.update({
    collection: 'carts',
    id: cart.id,
    data: { user: user?.id ?? null },
  })

  const { orders } = getEcommerce(payload)
  let order: ShopOrder
  try {
    order = await orders.createOrderFromCart({
      cartId: cart.id,
      // The cart was loaded by its owner; the plugin checks the same before it orders. A member's
      // cart names them as its user just above.
      owner: pluginOwner(owner),
      orderData: {
        customerEmail: form.email,
        shippingAddress: {
          firstName: form.firstName,
          lastName: form.lastName,
          address1: form.address1,
          address2: form.address2,
          postalCode: form.postalCode,
          city: form.city,
          country: form.country,
        },
        shipping: shippingFor(cart.subtotal),
        couponCode: quote.coupon?.code,
        paymentMethod: checkoutProvider(),
      },
    })
  } catch (error) {
    // The plugin's own refusals (someone else just bought the last one, the coupon ran out) are
    // something the customer can act on, so they are told which; anything else is logged and
    // kept vague.
    const rejection = getOrderRejection(error)
    if (rejection) throw new ShopError(orderRefusal(rejection, cart.lines))
    // Payload refused the order's email address after the form's own check let it through.
    // The customer can fix that, so the field is marked instead of the order failing vaguely.
    if (
      error instanceof ValidationError &&
      error.data?.errors?.some((fieldError) => fieldError.path === 'customerEmail')
    ) {
      throw new CheckoutError({
        email: 'Enter an email address we can send your confirmation to.',
      })
    }
    payload.logger.error({ err: error }, 'Shop order could not be created')
    throw new ShopError('We couldn’t place your order. Please try again.')
  }

  try {
    const { redirectTo } = await beginOrderCheckout({ payload, order, user })
    return { order, redirectTo }
  } catch (error) {
    payload.logger.error({ err: error }, `Payment for order ${order.orderNumber} could not start`)
    await orders.updateOrderStatus({ orderId: order.id, status: 'cancelled' })
    throw new ShopError('We couldn’t start the payment, so nothing was ordered or charged.')
  }
}

/**
 * Puts the lines of a cancelled order back into this owner's cart, for a customer whose payment
 * did not go through. Lines that are no longer for sale or in stock are skipped; the number of
 * lines that made it is returned. Restoring brings each line up to the order's quantity instead
 * of adding it again, so a customer who clicks the button twice (from the order page opened a
 * second time) still has the order once.
 */
export const restoreCartFromOrder = async (
  payload: Payload,
  owner: CartOwner,
  order: {
    status: Order['status']
    items: { product: number | { id: number }; variant?: string | null; quantity: number }[]
  },
): Promise<number> => {
  if (order.status !== 'cancelled') throw new ShopError('This order can’t be changed any more.')
  let restored = 0
  const { lines } = await getCartView(payload, owner)
  for (const item of order.items) {
    const productId = relId(item.product)
    const variant = item.variant ?? null
    const inCart = lines.find((line) => line.product.id === productId && line.variant === variant)
    try {
      if (!inCart) {
        await addToCart(payload, owner, { productId, variant, quantity: item.quantity })
      } else if (inCart.quantity < item.quantity) {
        await setCartLineQuantity(payload, owner, {
          productId,
          variant,
          quantity: item.quantity,
        })
      }
      restored += 1
    } catch (error) {
      if (!(error instanceof ShopError)) throw error
    }
  }
  return restored
}

/**
 * Sends the order confirmation, rendered from the `order-confirmation` template, to the email on
 * the order (the member's, or the one a guest gave at checkout). The order's access token in its
 * link is a send-time variable of the mailing plugin: the queued `emails` document, whose body and
 * variables admins can read, holds a placeholder there, and the token is filled in each time the
 * message is handed to the mail transport (`resolveOrderToken` in src/plugins/mailing.ts).
 * Goes out on the priority mail queue, like booking confirmations. Returns the queued `emails`
 * document.
 */
export const sendOrderConfirmation = async (
  payload: Payload,
  order: Order | number,
  { processImmediately = false }: { processImmediately?: boolean } = {},
): Promise<Email> => {
  const doc = await payload.findByID({
    collection: 'orders',
    id: typeof order === 'number' ? order : order.id,
    depth: 1,
  })
  if (!doc.customerEmail || !doc.orderNumber) {
    throw new Error(`Order ${doc.id} has no email address to confirm to`)
  }
  const address = doc.shippingAddress
  return sendEmail<Email>(payload, {
    template: {
      slug: TEMPLATES.orderConfirmation,
      variables: {
        siteUrl: siteUrl(),
        preheader: `Order ${doc.orderNumber} is paid. We are wrapping it now.`,
        firstName: address?.firstName ?? 'there',
        orderNumber: doc.orderNumber,
        items: doc.items.map((item) => `${item.quantity} × ${orderLineLabel(item)}`).join(', '),
        // In euros: the template formats them with the plugin's `formatCurrency` filter.
        shipping: (doc.shipping ?? 0) / 100,
        discount: (doc.discount ?? 0) / 100,
        total: doc.total / 100,
        shipTo: [
          `${address?.firstName} ${address?.lastName}`,
          address?.address1,
          `${address?.postalCode} ${address?.city}`,
        ].join(', '),
      },
      // The link's access token is not stored: see `resolveOrderToken` in src/plugins/mailing.ts.
      sendTimeVariables: ['orderToken'],
    },
    data: {
      to: [doc.customerEmail],
      priority: 1,
      order: doc.id,
      recipient: relId(doc.user),
    },
    queue: MAIL_QUEUES.priority,
    processImmediately,
  })
}

/**
 * Emails "your order has shipped", rendered from the `order-shipped` template, to the email on the
 * order: the member's, or the one a guest gave at checkout. For a guest this is the only word they
 * get about shipping, since they have no inbox. Sent at most once per order, also when an admin
 * moves it back and to "shipped" again: the `emails` document it queues is linked to the order,
 * and an order that already has one is skipped. Its order link gets the access token at send
 * time, like the confirmation's. Returns the queued email, or null when nothing was sent.
 */
export const sendOrderShipped = async (
  payload: Payload,
  order: Order | number,
  { processImmediately = false }: { processImmediately?: boolean } = {},
): Promise<Email | null> => {
  const doc = await payload.findByID({
    collection: 'orders',
    id: typeof order === 'number' ? order : order.id,
    depth: 1,
  })
  if (doc.status !== 'shipped' || !doc.customerEmail || !doc.orderNumber) return null
  const { totalDocs } = await payload.count({
    collection: 'emails',
    where: {
      and: [{ order: { equals: doc.id } }, { templateSlug: { equals: TEMPLATES.orderShipped } }],
    },
  })
  if (totalDocs > 0) return null
  const address = doc.shippingAddress
  return sendEmail<Email>(payload, {
    template: {
      slug: TEMPLATES.orderShipped,
      variables: {
        siteUrl: siteUrl(),
        preheader: `Order ${doc.orderNumber} has left the studio.`,
        firstName: address?.firstName ?? 'there',
        orderNumber: doc.orderNumber,
        trackingNumber: doc.trackingNumber ?? '',
        // Empty unless staff entered a web address; the template then prints the number as text.
        trackingUrl: trackingLink(doc) ?? '',
        items: doc.items.map((item) => `${item.quantity} × ${orderLineLabel(item)}`).join(', '),
        shipTo: [
          `${address?.firstName} ${address?.lastName}`,
          address?.address1,
          `${address?.postalCode} ${address?.city}`,
        ].join(', '),
      },
      // The link's access token is not stored: see `resolveOrderToken` in src/plugins/mailing.ts.
      sendTimeVariables: ['orderToken'],
    },
    data: {
      to: [doc.customerEmail],
      priority: 1,
      order: doc.id,
      recipient: relId(doc.user),
    },
    queue: MAIL_QUEUES.priority,
    processImmediately,
  })
}

/**
 * Emails "we refunded your payment", rendered from the `order-refunded` template, to the email on
 * the order. Meant for a payment that arrived after its order was cancelled: the ecommerce plugin
 * refunds such a payment at once and sets the order's `paymentStatus` to `refunded` while its
 * `status` stays `cancelled`. Any other order is skipped. Sent at most once per order, so a
 * provider that delivers the same webhook again sends nothing new: the `emails` document it
 * queues is linked to the order, and an order that already has one is skipped. Returns the
 * queued email, or null when nothing was sent.
 */
export const sendOrderRefunded = async (
  payload: Payload,
  order: Order | number,
  { processImmediately = false }: { processImmediately?: boolean } = {},
): Promise<Email | null> => {
  const doc = await payload.findByID({
    collection: 'orders',
    id: typeof order === 'number' ? order : order.id,
    depth: 1,
  })
  if (doc.status !== 'cancelled' || doc.paymentStatus !== 'refunded') return null
  if (!doc.customerEmail || !doc.orderNumber) return null
  const { totalDocs } = await payload.count({
    collection: 'emails',
    where: {
      and: [{ order: { equals: doc.id } }, { templateSlug: { equals: TEMPLATES.orderRefunded } }],
    },
  })
  if (totalDocs > 0) return null
  return sendEmail<Email>(payload, {
    template: {
      slug: TEMPLATES.orderRefunded,
      variables: {
        siteUrl: siteUrl(),
        preheader: `Your payment for order ${doc.orderNumber} came in after it was cancelled, so we sent it back.`,
        firstName: doc.shippingAddress?.firstName ?? 'there',
        orderNumber: doc.orderNumber,
        items: doc.items.map((item) => `${item.quantity} × ${orderLineLabel(item)}`).join(', '),
        // In euros: the template formats it with the plugin's `formatCurrency` filter. The amount
        // comes from the order's payment ledger, because a refund does not have to be the order's
        // total: an order can be paid in parts, and a part can have been refunded before. An
        // order the ledger has not been filled for yet has no `amountRefunded`; its late payment
        // was for the whole total.
        total: (doc.amountRefunded || doc.total) / 100,
      },
      // The link's access token is not stored: see `resolveOrderToken` in src/plugins/mailing.ts.
      sendTimeVariables: ['orderToken'],
    },
    data: {
      to: [doc.customerEmail],
      priority: 1,
      order: doc.id,
      recipient: relId(doc.user),
    },
    queue: MAIL_QUEUES.priority,
    processImmediately,
  })
}

/**
 * The text of the "order shipped" notification. The tracking number is in it when the order has
 * one, as a link to the carrier's page when staff entered a web address for it (`trackingLink`),
 * as on the order page.
 */
const shippedMessage = (
  order: Pick<Order, 'orderNumber' | 'trackingNumber' | 'trackingUrl'>,
): string | RichTextValue => {
  const start = `Order ${order.orderNumber} left the studio today`
  const end = '. Unwrap it carefully: there is a lot of paper.'
  if (!order.trackingNumber) return start + end
  const url = trackingLink(order)
  if (!url) return `${start} (tracking ${order.trackingNumber})${end}`
  return richText([`${start} (tracking `, { a: order.trackingNumber, href: url }, `)${end}`])
}

/**
 * Tells the member who placed an order that it has shipped, on the Orders channel. Sent at most
 * once per order, also when an admin moves it back and to "shipped" again. Guests have no inbox,
 * so a guest order sends nothing here; `sendOrderShipped` emails members and guests alike. Returns
 * the notification, or null when nothing was sent.
 */
export const notifyOrderShipped = async (
  payload: Payload,
  order: Order,
  { req }: { req?: PayloadRequest } = {},
): Promise<Notification | null> => {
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
    title: 'Your order has shipped',
    message: shippedMessage(order),
    req,
  })
}

/** How long an order may wait for its payment before `cancelStaleOrders` releases it. */
export const STALE_ORDER_MINUTES = 30

/**
 * Cancels orders that were placed more than `olderThanMinutes` ago and never paid, so the stock
 * they hold goes back on sale (the plugin restocks a cancelled order and gives its coupon use
 * back). Their pending payments are marked cancelled too, which stops "Pay now" from being
 * offered for them. An order whose payment the provider is still processing is left alone.
 * Returns the numbers of the orders it cancelled.
 */
export const cancelStaleOrders = async (
  payload: Payload,
  { olderThanMinutes = STALE_ORDER_MINUTES, now = new Date() } = {},
): Promise<string[]> => {
  const { orders } = getEcommerce(payload)
  const { docs } = await payload.find({
    collection: 'orders',
    where: {
      and: [
        { status: { equals: 'pending' } },
        { paymentStatus: { equals: 'pending' } },
        {
          createdAt: {
            less_than: new Date(now.getTime() - olderThanMinutes * 60_000).toISOString(),
          },
        },
      ],
    },
    sort: 'createdAt',
    limit: 50,
    depth: 0,
  })
  const cancelled: string[] = []
  for (const order of docs) {
    const { docs: payments } = await payload.find({
      collection: 'payments',
      where: {
        and: [{ order: { equals: order.id } }, { status: { in: ['pending', 'processing'] } }],
      },
      depth: 0,
      limit: 10,
    })
    if (payments.some((payment) => payment.status === 'processing')) continue
    await orders.updateOrderStatus({ orderId: order.id, status: 'cancelled' })
    for (const payment of payments) {
      await payload.update({
        collection: 'payments',
        id: payment.id,
        data: { status: 'canceled' },
      })
    }
    cancelled.push(order.orderNumber ?? String(order.id))
  }
  return cancelled
}
