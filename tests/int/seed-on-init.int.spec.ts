import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { getTestPayload, type TestPayload } from '../helpers/payload'

/**
 * `pnpm dev` on an empty database: Payload's `onInit` seeds the demo data (src/seed/onInit.ts).
 * The other integration tests switch that off and call the seed themselves, after Payload has
 * started, so only this file runs the seed where the dev server runs it: inside `onInit`.
 */

let t: TestPayload

beforeAll(async () => {
  // What `next dev` sets. Stubbed before the config is imported, which getTestPayload() does.
  vi.stubEnv('NODE_ENV', 'development')
  vi.stubEnv('SEED_ON_INIT', 'true')
  t = await getTestPayload()
})

afterAll(async () => {
  vi.unstubAllEnvs()
  await t?.cleanup()
})

describe('the first start on an empty database', () => {
  it('seeds the demo data, with every plugin ready for it', async () => {
    const { payload } = t
    // The seed creates payments and invoices (billing), emails (mailing), notifications,
    // flags, products and orders (ecommerce) and workflows (automation). Each plugin has to be
    // initialised before the seed uses it.
    for (const collection of [
      'users',
      'workshops',
      'payments',
      'invoices',
      'emails',
      'notifications',
      'feature-flags',
      'products',
      'workflows',
    ] as const) {
      const { totalDocs } = await payload.count({ collection })
      expect(totalDocs, collection).toBeGreaterThan(0)
    }
  })

  it('does not seed again on a database that has users', async () => {
    const { seedIfEmpty } = await import('@/seed/onInit')
    const before = await t.payload.count({ collection: 'users' })
    await seedIfEmpty(t.payload)
    expect(await t.payload.count({ collection: 'users' })).toEqual(before)
  })
})
