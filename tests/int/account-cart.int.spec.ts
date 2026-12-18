import { randomUUID } from 'crypto'
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { VISITOR_COOKIE } from '@/lib/experiments'
import {
  addToCart,
  cartOwnerFor,
  getCartCount,
  getCartView,
  MAX_LINE_QUANTITY,
  mergeGuestCart,
} from '@/lib/shop'
import type { Product, User } from '@/payload-types'
import { seed } from '@/seed'

import { getTestPayload, type TestPayload } from '../helpers/payload'

/**
 * A signed-in member has one cart that belongs to the account, whichever browser they use. A
 * guest's cart belongs to the browser's visitor cookie, and is merged into the member's cart when
 * they sign in, so it is gone from the browser after they sign out again.
 */
let t: TestPayload
let payload: Payload
let mara: User
let jonas: User

beforeAll(async () => {
  t = await getTestPayload()
  payload = t.payload
  ;[mara, jonas] = (await seed(payload)).members
})

afterAll(async () => {
  await t?.cleanup()
})

const product = async (title: string): Promise<Product> => {
  const { docs } = await payload.find({
    collection: 'products',
    where: { title: { equals: title } },
    limit: 1,
  })
  return docs[0]!
}

const linesOf = async (owner: Parameters<typeof getCartView>[1]) =>
  (await getCartView(payload, owner)).lines.map((l) => [l.product.title, l.variant, l.quantity])

describe('account carts', () => {
  it('picks the member when signed in and the visitor cookie otherwise', () => {
    const session = randomUUID()
    expect(cartOwnerFor(jonas, session)).toEqual({ userId: jonas.id })
    expect(cartOwnerFor(null, session)).toBe(session)
    expect(cartOwnerFor(null, 'not-a-uuid')).toBeNull()
  })

  it('gives a member the same cart in every browser', async () => {
    const bowl = await product('Breakfast bowl')
    await addToCart(payload, { userId: mara.id }, { productId: bowl.id, quantity: 1 })

    expect(await linesOf({ userId: mara.id })).toEqual([['Breakfast bowl', null, 1]])
    expect(await getCartCount(payload, { userId: mara.id })).toBe(1)
    // Another browser of hers has a guest cart of its own until she signs in there.
    expect(await getCartCount(payload, randomUUID())).toBe(0)
    // The cart is hers through the API as well.
    const own = await payload.find({ collection: 'carts', user: mara, overrideAccess: false })
    expect(own.totalDocs).toBe(1)
  })

  it('merges a guest cart into the member cart on sign-in, adding up the same lines', async () => {
    const session = randomUUID()
    const bowl = await product('Breakfast bowl')
    const mug = await product('Speckled mug')
    await addToCart(payload, { userId: jonas.id }, { productId: bowl.id, quantity: 2 })
    await addToCart(payload, session, { productId: bowl.id, quantity: 1 })
    await addToCart(payload, session, { productId: mug.id, variant: 'Oat', quantity: 1 })

    await mergeGuestCart(payload, session, jonas.id)

    expect(await linesOf({ userId: jonas.id })).toEqual([
      ['Breakfast bowl', null, 3],
      ['Speckled mug', 'Oat', 1],
    ])
    expect(await getCartCount(payload, session)).toBe(0)
  })

  it('never merges a line past the most one cart may hold', async () => {
    const member = await payload.create({
      collection: 'users',
      data: { name: 'Cap Test', email: 'cap@kiln.test', password: 'cap-test-123', role: 'member' },
    })
    const session = randomUUID()
    const bowl = await product('Breakfast bowl')
    await addToCart(payload, { userId: member.id }, { productId: bowl.id, quantity: 4 })
    await addToCart(payload, session, { productId: bowl.id, quantity: 4 })
    await mergeGuestCart(payload, session, member.id)
    expect((await getCartView(payload, { userId: member.id })).lines[0]?.quantity).toBe(8)
    // Another 4 would make 12; the merge stops at the most one line may hold.
    const again = randomUUID()
    await addToCart(payload, again, { productId: bowl.id, quantity: 4 })
    await mergeGuestCart(payload, again, member.id)
    const [line] = (await getCartView(payload, { userId: member.id })).lines
    expect(line?.quantity).toBe(MAX_LINE_QUANTITY)
    expect(await getCartCount(payload, again)).toBe(0)
  })

  it('hands the whole guest cart over when the member has none', async () => {
    const member = await payload.create({
      collection: 'users',
      data: { name: 'No Cart', email: 'nocart@kiln.test', password: 'no-cart-123', role: 'member' },
    })
    const session = randomUUID()
    const mug = await product('Speckled mug')
    await addToCart(payload, session, { productId: mug.id, variant: 'Cobalt', quantity: 2 })

    await mergeGuestCart(payload, session, member.id)

    expect(await linesOf({ userId: member.id })).toEqual([['Speckled mug', 'Cobalt', 2]])
    expect(await getCartCount(payload, session)).toBe(0)
  })

  it('merges the browser cart when a member signs in', async () => {
    const session = randomUUID()
    const member = await payload.create({
      collection: 'users',
      data: {
        name: 'Signs In',
        email: 'signsin@kiln.test',
        password: 'signs-in-123',
        role: 'member',
      },
    })
    const bowl = await product('Breakfast bowl')
    await addToCart(payload, session, { productId: bowl.id, quantity: 1 })

    await payload.login({
      collection: 'users',
      data: { email: 'signsin@kiln.test', password: 'signs-in-123' },
      req: { headers: new Headers({ cookie: `${VISITOR_COOKIE}=${session}` }) },
    })

    expect(await linesOf({ userId: member.id })).toEqual([['Breakfast bowl', null, 1]])
    expect(await getCartCount(payload, session)).toBe(0)
  })
})
