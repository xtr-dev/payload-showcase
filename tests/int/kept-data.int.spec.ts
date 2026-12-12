import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { upgradeKeptData } from '@/lib/keptData'
import { getShopProducts } from '@/lib/shop'
import { seed } from '@/seed'

import { getTestPayload, type TestPayload } from '../helpers/payload'

/**
 * What the plugin upgrades to ecommerce 0.7 and billing 0.14 need of the stored data: the seed
 * leaves it in the new form, and a database kept from an earlier version is brought there when
 * the server starts.
 */

let t: TestPayload
let payload: Payload

/** Runs SQL on the test database, past Payload: this is how an older version left its rows. */
const sql = async (statement: string, args: unknown[] = []): Promise<void> => {
  const { client } = payload.db as unknown as {
    client: { execute: (query: { sql: string; args: unknown[] }) => Promise<unknown> }
  }
  await client.execute({ sql: statement, args })
}

const titles = async (search: string): Promise<string[]> =>
  (await getShopProducts(payload, { search })).map((product) => product.title)

beforeAll(async () => {
  t = await getTestPayload()
  payload = t.payload
  await seed(payload)
})

afterAll(async () => {
  await t?.cleanup()
})

describe('the seeded data after the plugin upgrades', () => {
  it('has the search text of every product, so the shop finds a word from a description', async () => {
    const { docs } = await payload.find({ collection: 'products', limit: 100 })
    expect(docs.length).toBeGreaterThan(5)
    for (const product of docs) {
      expect(product.descriptionText, product.title).toBeTruthy()
    }
    // "ramen" is in the bowl's description and nowhere in a title, summary or SKU.
    expect(await titles('ramen')).toEqual(['Breakfast bowl'])
    expect(await titles('RAMEN')).toEqual(['Breakfast bowl'])
    expect(await titles('dishwasher')).toEqual(['Speckled mug', 'Breakfast bowl'])
    // Title and SKU are searched as before.
    expect(await titles('vase')).toEqual(['Kiln-door vase'])
    expect(await titles('KC-TOOLS')).toEqual(['Trimming tool set'])
    // The rich text's structure is not text, and a draft is not for sale.
    expect(await titles('paragraph')).toEqual([])
    expect(await titles('children')).toEqual([])
    expect(await titles('Draft products')).toEqual([])
    expect(await titles('no such thing')).toEqual([])
  })

  it('has no return token in the provider data of a payment, and nothing to bring up to date', async () => {
    const { docs } = await payload.find({ collection: 'payments', limit: 100 })
    expect(docs.length).toBeGreaterThan(3)
    for (const payment of docs) {
      expect(payment.returnToken).toBeTruthy()
      expect(JSON.stringify(payment.providerData ?? null)).not.toContain(payment.returnToken)
      expect(JSON.stringify(payment.providerData ?? null)).not.toContain('client_secret')
    }
    expect(await upgradeKeptData(payload)).toEqual({ products: 0, payments: 0, settings: 0 })
  })
})

describe('a database kept from before the upgrades', () => {
  it('gets its product search text and clean payment data at the next start', async () => {
    // Ecommerce 0.6 had no `description_text`; the Docker image adds the column, empty.
    await sql('UPDATE products SET description_text = NULL')
    expect(await titles('ramen')).toEqual([])
    expect(await titles('bowl')).toEqual(['Breakfast bowl'])

    // Billing 0.12 kept a copy of the payment, return token included, in the test provider's
    // provider data, and a Stripe PaymentIntent with its client secret.
    const { docs } = await payload.find({ collection: 'payments', limit: 2, sort: 'id', depth: 0 })
    const [first, second] = docs
    await sql('UPDATE payments SET provider_data = ? WHERE id = ?', [
      JSON.stringify({
        raw: { id: 'test_pay_1', returnToken: first.returnToken, status: 'succeeded' },
        redirectUrl: `/checkout/return?t=${first.returnToken}`,
      }),
      first.id,
    ])
    await sql("UPDATE payments SET provider = 'stripe', provider_data = ? WHERE id = ?", [
      JSON.stringify({
        raw: { id: 'pi_1', client_secret: 'pi_1_secret_abc', status: 'succeeded' },
      }),
      second.id,
    ])
    const before = await payload.findByID({ collection: 'payments', id: first.id })
    expect(JSON.stringify(before.providerData)).toContain(first.returnToken)

    expect(await upgradeKeptData(payload)).toEqual({ products: 7, payments: 2, settings: 0 })

    expect(await titles('ramen')).toEqual(['Breakfast bowl'])
    const cleaned = await payload.find({ collection: 'payments', limit: 2, sort: 'id', depth: 0 })
    expect(JSON.stringify(cleaned.docs.map((p) => p.providerData))).not.toContain(first.returnToken)
    expect(JSON.stringify(cleaned.docs.map((p) => p.providerData))).not.toContain('pi_1_secret')
    expect(cleaned.docs[0].providerData).toMatchObject({
      redirectUrl: '/checkout/return?t={returnToken}',
    })
    // The payment itself is as it was: token, status, and what it paid for.
    expect(cleaned.docs[0]).toMatchObject({
      returnToken: first.returnToken,
      status: first.status,
      booking: first.booking,
    })

    // Nothing is left for a second start.
    expect(await upgradeKeptData(payload)).toEqual({ products: 0, payments: 0, settings: 0 })
  })
})
