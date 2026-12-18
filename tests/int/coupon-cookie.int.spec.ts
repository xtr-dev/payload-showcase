import { NextRequest } from 'next/server'
import { describe, expect, it } from 'vitest'

import { COUPON_COOKIE } from '@/lib/couponCookie'
import { proxy } from '@/proxy'

/**
 * A discount code applied on the cart is remembered in a cookie, so a visitor who browses on and
 * comes back to the cart or opens checkout another way still has it (see `proxy` in
 * src/proxy.ts). The cart and checkout pages keep reading the code from `?code=`.
 */

const visit = (path: string, cookies: Record<string, string> = {}) => {
  const request = new NextRequest(`http://localhost:3000${path}`)
  request.cookies.set('kiln_vid', 'visitor')
  for (const [name, value] of Object.entries(cookies)) request.cookies.set(name, value)
  return proxy(request)
}

describe('the remembered discount code', () => {
  it('remembers a code applied on the cart', () => {
    const response = visit('/shop/cart?code=FREESHIP')
    expect(response.cookies.get(COUPON_COOKIE)?.value).toBe('FREESHIP')
    expect(response.headers.get('location')).toBeNull()
  })

  it('brings the code back on the cart and on checkout', () => {
    for (const path of ['/shop/cart', '/shop/checkout']) {
      const response = visit(path, { [COUPON_COOKIE]: 'FREESHIP' })
      expect(response.status).toBe(307)
      expect(new URL(response.headers.get('location')!).pathname).toBe(path)
      expect(new URL(response.headers.get('location')!).searchParams.get('code')).toBe('FREESHIP')
    }
  })

  it('forgets the code when the visitor clears the field', () => {
    const response = visit('/shop/cart?code=', { [COUPON_COOKIE]: 'FREESHIP' })
    expect(response.headers.get('location')).toBeNull()
    expect(response.cookies.get(COUPON_COOKIE)?.value).toBe('')
  })

  it('does not store a code from a link prefetch', () => {
    const request = new NextRequest('http://localhost:3000/shop/checkout?code=FREESHIP', {
      headers: { 'next-router-prefetch': '1' },
    })
    request.cookies.set('kiln_vid', 'visitor')
    expect(proxy(request).cookies.get(COUPON_COOKIE)).toBeUndefined()
  })

  it('leaves other pages alone', () => {
    const response = visit('/shop', { [COUPON_COOKIE]: 'FREESHIP' })
    expect(response.headers.get('location')).toBeNull()
  })
})
