import { describe, expect, it } from 'vitest'

import { checkoutPaymentNote } from '@/lib/shop'

/**
 * The line under the Pay button of the shop checkout. "Nothing is charged" is true while the
 * billing plugin's test provider simulates the payment, and false on a site with a Mollie key.
 */
describe('the note under the Pay button of the shop checkout', () => {
  it('says that nothing is charged while the test provider takes the payment', () => {
    expect(checkoutPaymentNote('test')).toBe(
      'Your items are held while you pay. Nothing is charged on this demo.',
    )
  })

  it('makes no promise about the charge when Mollie takes the payment', () => {
    expect(checkoutPaymentNote('mollie')).toBe('Your items are held while you pay.')
  })
})
