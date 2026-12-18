'use server'

import { revalidatePath } from 'next/cache'
import { cookies } from 'next/headers'
import { notFound, redirect } from 'next/navigation'

import { getCurrentUser, refuseViewer, VIEWER_REFUSAL } from '@/lib/auth'
import { COUPON_COOKIE, COUPON_COOKIE_MAX_AGE } from '@/lib/couponCookie'
import { getVisitorId, isEnabled } from '@/lib/flags'
import { ORDER_GRANT_COOKIE, orderGrantCookie, verifyOrderGrant } from '@/lib/orderLinks'
import { getPayloadClient } from '@/lib/payload'
import {
  addToCart,
  CheckoutError,
  chooseCartLineVariant,
  getOrderForVisitor,
  placeOrder,
  restoreCartFromOrder,
  setCartLineQuantity,
  ShopError,
  cartOwnerFor,
  type CartOwner,
  type CheckoutField,
  type CheckoutValues,
} from '@/lib/shop'
import { servedOverHttps } from '@/lib/siteOrigin'

export interface CartFormState {
  error?: string
  /** Set after a successful add, so the form can confirm it. */
  added?: string
}

/**
 * The cart every action works on is the signed-in member's own, or for a guest the one stored
 * under the visitor's own `kiln_vid` cookie (httpOnly, set by src/proxy.ts). No action accepts a
 * cart id, so a visitor cannot reach another visitor's cart.
 */
const cartOwner = async (): Promise<CartOwner> => {
  if (!(await isEnabled('shop'))) notFound()
  const owner = cartOwnerFor(await getCurrentUser(), await getVisitorId())
  if (!owner) throw new ShopError('Your cart needs cookies. Allow them and reload the page.')
  return owner
}

const message = (error: unknown): string =>
  error instanceof ShopError ? error.message : 'Something went wrong. Please try again.'

/** Re-renders every page, so the header's cart count follows the cart. */
const refresh = () => revalidatePath('/', 'layout')

/** Adds the chosen product (and glaze) to the visitor's cart. */
export async function addToCartAction(
  _prev: CartFormState,
  formData: FormData,
): Promise<CartFormState> {
  if (await refuseViewer()) return { error: VIEWER_REFUSAL }
  try {
    const owner = await cartOwner()
    await addToCart(await getPayloadClient(), owner, {
      productId: formData.get('productId'),
      variant: formData.get('variant'),
      quantity: formData.get('quantity'),
    })
  } catch (error) {
    if (!(error instanceof ShopError)) throwIfNextControlFlow(error)
    return { error: message(error) }
  }
  refresh()
  return { added: new Date().toISOString() }
}

/** Changes the quantity of a line in the visitor's cart; a quantity of 0 removes it. */
export async function updateCartLineAction(
  _prev: CartFormState,
  formData: FormData,
): Promise<CartFormState> {
  if (await refuseViewer()) return { error: VIEWER_REFUSAL }
  try {
    const owner = await cartOwner()
    await setCartLineQuantity(await getPayloadClient(), owner, {
      productId: formData.get('productId'),
      variant: formData.get('variant'),
      quantity: formData.get('intent') === 'remove' ? 0 : formData.get('quantity'),
    })
  } catch (error) {
    if (!(error instanceof ShopError)) throwIfNextControlFlow(error)
    return { error: message(error) }
  }
  refresh()
  return {}
}

/**
 * Replaces a line of the visitor's cart that has no glaze by the glaze they picked. Only a cart
 * stored before the shop required a glaze can hold such a line; see `chooseCartLineVariant`.
 */
export async function chooseCartLineVariantAction(
  _prev: CartFormState,
  formData: FormData,
): Promise<CartFormState> {
  if (await refuseViewer()) return { error: VIEWER_REFUSAL }
  try {
    const owner = await cartOwner()
    await chooseCartLineVariant(await getPayloadClient(), owner, {
      productId: formData.get('productId'),
      variant: formData.get('variant'),
    })
  } catch (error) {
    if (!(error instanceof ShopError)) throwIfNextControlFlow(error)
    return { error: message(error) }
  }
  refresh()
  return {}
}

export interface CheckoutFormState {
  error?: string
  /** Messages per input, when the form was filled in wrongly. */
  fieldErrors?: CheckoutValues
  /** What the customer typed, so the form can be shown again without losing it. */
  values?: CheckoutValues
}

const CHECKOUT_FIELDS: CheckoutField[] = [
  'email',
  'firstName',
  'lastName',
  'address1',
  'address2',
  'postalCode',
  'city',
  'country',
]

/**
 * Places the order for the visitor's cart and sends them to the payment page. The form supplies
 * an address, an email for guests and a coupon code; the cart, the prices and the totals are
 * taken from the server (see `placeOrder`). Works signed in or as a guest.
 *
 * The browser that placed the order also gets a grant cookie for it, so a guest can open the
 * order page straight away: when nothing is left to pay they are sent there directly, and when
 * the payment page is left without paying the order page is still theirs to open.
 */
export async function placeOrderAction(
  _prev: CheckoutFormState,
  formData: FormData,
): Promise<CheckoutFormState> {
  if (await refuseViewer()) return { error: VIEWER_REFUSAL }
  const values: CheckoutValues = {}
  for (const field of CHECKOUT_FIELDS) {
    const value = formData.get(field)
    if (typeof value === 'string') values[field] = value.slice(0, 300)
  }
  let redirectTo: string
  try {
    const owner = await cartOwner()
    const user = await getCurrentUser()
    const payload = await getPayloadClient()
    const placed = await placeOrder(payload, owner, user, {
      ...values,
      couponCode: formData.get('couponCode'),
    })
    redirectTo = placed.redirectTo
    // The code was used on this order: the next cart starts without it.
    ;(await cookies()).delete(COUPON_COOKIE)
    if (placed.order.orderNumber) {
      ;(await cookies()).set(
        orderGrantCookie(payload.secret, placed.order.orderNumber, {
          secure: servedOverHttps(),
        }),
      )
    }
  } catch (error) {
    if (error instanceof CheckoutError) {
      return { error: error.message, fieldErrors: error.fields, values }
    }
    if (!(error instanceof ShopError)) throwIfNextControlFlow(error)
    return { error: message(error), values }
  }
  refresh()
  redirect(redirectTo)
}

/**
 * Puts a cancelled order's items back in the visitor's cart (after a payment that did not go
 * through) and opens the cart. The order is named by its number, and the visitor has to be
 * allowed to see it: by its access token (when they came from an email link), by the grant
 * cookie of the browser that placed it, or as the signed-in member; see `getOrderForVisitor`.
 */
export async function restoreCartAction(formData: FormData): Promise<void> {
  if (await refuseViewer()) redirect('/admin')
  const owner = await cartOwner()
  const payload = await getPayloadClient()
  const orderNumber = formData.get('orderNumber')
  const order = await getOrderForVisitor(payload, orderNumber, {
    token: formData.get('token'),
    granted: verifyOrderGrant(
      payload.secret,
      orderNumber,
      (await cookies()).get(ORDER_GRANT_COOKIE)?.value,
    ),
    user: await getCurrentUser(),
  })
  if (!order) notFound()
  await restoreCartFromOrder(payload, owner, order).catch((error) => {
    if (!(error instanceof ShopError)) throw error
  })
  // The order's discount code comes back with its items. The cart page checks it again and
  // explains when it no longer applies.
  const couponId = order.coupon
  const coupon = couponId
    ? await payload.findByID({ collection: 'coupons', id: couponId, depth: 0, disableErrors: true })
    : null
  if (coupon?.code) {
    ;(await cookies()).set(COUPON_COOKIE, coupon.code, {
      httpOnly: true,
      sameSite: 'lax',
      secure: servedOverHttps(),
      path: '/',
      maxAge: COUPON_COOKIE_MAX_AGE,
    })
    refresh()
    redirect(`/shop/cart?code=${encodeURIComponent(coupon.code)}`)
  }
  refresh()
  redirect('/shop/cart')
}

/** Lets Next.js see its own notFound/redirect errors, which carry a `digest`. */
function throwIfNextControlFlow(error: unknown): void {
  if (error && typeof error === 'object' && 'digest' in error) throw error
}
