import { randomUUID } from 'crypto'
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { VISITOR_COOKIE } from '@/lib/experiments'
import { upgradeKeptData } from '@/lib/keptData'
import { addToCart, getCartCount, getCartView } from '@/lib/shop'
import type { Product, User } from '@/payload-types'
import { seed } from '@/seed'

import { getTestPayload, type TestPayload } from '../helpers/payload'

/**
 * A browser keeps its visitor cookie (`kiln_vid`) when a member signs in or out, so the cart of
 * a guest using that browser later is stored under the same cookie. These tests check that the
 * guest never reaches the member's cart through it, and the member never gets the guest's lines.
 *
 * Before carts followed the account, checkout wrote the signed-in member into the browser's
 * cart, so a kept database can hold carts that name a member and a visitor cookie at once. The
 * "legacy" cart below is made the same way.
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

const signIn = (user: User, password: string, session: string) =>
  payload.login({
    collection: 'users',
    data: { email: user.email, password },
    req: { headers: new Headers({ cookie: `${VISITOR_COOKIE}=${session}` }) },
  })

const newMember = (name: string) =>
  payload.create({
    collection: 'users',
    data: {
      name,
      email: `${name.toLowerCase().replace(/\W+/g, '-')}@kiln.test`,
      password: 'member-pass-123',
      role: 'member',
    },
  })

/** A cart as checkout left it before carts followed the account: the browser's, naming a member. */
const legacyCart = async (session: string, member: User, productId: number) => {
  await addToCart(payload, session, { productId, quantity: 1 })
  await payload.update({
    collection: 'carts',
    where: { sessionId: { equals: session } },
    data: { user: member.id },
  })
}

/** Runs the hooks Payload runs when this member signs out of the browser with this cookie. */
const signOut = async (member: User, session: string) => {
  const hooks = payload.collections.users.config.hooks.afterLogout ?? []
  const req = {
    payload,
    user: member,
    headers: new Headers({ cookie: `${VISITOR_COOKIE}=${session}` }),
  }
  for (const hook of hooks) {
    await hook({ collection: payload.collections.users.config, context: {}, req } as never)
  }
}

describe('a browser shared by a member and a guest', () => {
  it('keeps a guest who adds after the member signed out out of the member’s cart', async () => {
    const member = await newMember('Plain Case')
    const session = randomUUID()
    const bowl = await product('Breakfast bowl')
    const mug = await product('Speckled mug')
    await addToCart(payload, session, { productId: bowl.id, quantity: 1 })
    await signIn(member, 'member-pass-123', session)
    await signOut(member, session)

    await addToCart(payload, session, { productId: mug.id, variant: 'Oat', quantity: 1 })

    expect(await linesOf({ userId: member.id })).toEqual([['Breakfast bowl', null, 1]])
    expect(await linesOf(session)).toEqual([['Speckled mug', 'Oat', 1]])
  })

  it('does not show a guest the legacy cart of the member who signed out', async () => {
    const member = await newMember('Legacy Signout')
    const session = randomUUID()
    const bowl = await product('Breakfast bowl')
    const mug = await product('Speckled mug')
    await legacyCart(session, member, bowl.id)
    // Signed in from before the change, so no sign-in hook ran; now they sign out.
    await signOut(member, session)

    expect(await getCartCount(payload, session)).toBe(0)
    await addToCart(payload, session, { productId: mug.id, variant: 'Oat', quantity: 1 })

    expect(await linesOf({ userId: member.id })).toEqual([['Breakfast bowl', null, 1]])
    expect(await linesOf(session)).toEqual([['Speckled mug', 'Oat', 1]])
  })

  it('takes legacy carts off the browser when the server starts', async () => {
    const member = await newMember('Legacy Start')
    const session = randomUUID()
    const bowl = await product('Breakfast bowl')
    const mug = await product('Speckled mug')
    // The member's session ran out instead of being signed out, so no hook ran at all.
    await legacyCart(session, member, bowl.id)
    await upgradeKeptData(payload)

    expect(await getCartCount(payload, session)).toBe(0)
    await addToCart(payload, session, { productId: mug.id, variant: 'Oat', quantity: 1 })

    expect(await linesOf({ userId: member.id })).toEqual([['Breakfast bowl', null, 1]])
    expect(await linesOf(session)).toEqual([['Speckled mug', 'Oat', 1]])
  })

  it('keeps a member’s legacy cart once, and whole, when they sign in again', async () => {
    const member = await newMember('Legacy Signin')
    const session = randomUUID()
    const bowl = await product('Breakfast bowl')
    await legacyCart(session, member, bowl.id)

    await signIn(member, 'member-pass-123', session)

    expect(await linesOf({ userId: member.id })).toEqual([['Breakfast bowl', null, 1]])
    expect(await getCartCount(payload, session)).toBe(0)
  })

  it('does not give one member the legacy cart of another on a shared browser', async () => {
    const session = randomUUID()
    const bowl = await product('Breakfast bowl')
    const marasBefore = await linesOf({ userId: mara.id })
    await legacyCart(session, jonas, bowl.id)
    const jonasBefore = await linesOf({ userId: jonas.id })

    await signIn(mara, 'kiln-member', session)

    expect(await linesOf({ userId: mara.id })).toEqual(marasBefore)
    expect(await linesOf({ userId: jonas.id })).toEqual(jonasBefore)
  })
})
