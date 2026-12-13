import { NextRequest } from 'next/server'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { HSTS_HEADER, servedOverHttps } from '@/lib/siteOrigin'
import { proxy } from '@/proxy'

/**
 * The `Secure` attribute of the site's cookies and the Strict-Transport-Security header follow
 * the scheme of the configured site address, so `pnpm dev` and the e2e suite keep working on
 * plain http and a deployment behind https gets both.
 */

const visit = (path: string) => proxy(new NextRequest(`http://localhost:3000${path}`))

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
})

describe('servedOverHttps', () => {
  it('is false without a site address and for an http address', () => {
    vi.stubEnv('NEXT_PUBLIC_SERVER_URL', '')
    vi.stubEnv('PAYLOAD_SERVER_URL', '')
    expect(servedOverHttps()).toBe(false)
    vi.stubEnv('NEXT_PUBLIC_SERVER_URL', 'http://localhost:3000')
    expect(servedOverHttps()).toBe(false)
  })

  it('is true for an https address, in either variable', () => {
    vi.stubEnv('PAYLOAD_SERVER_URL', '')
    vi.stubEnv('NEXT_PUBLIC_SERVER_URL', ' https://kiln.example/ ')
    expect(servedOverHttps()).toBe(true)
    vi.stubEnv('NEXT_PUBLIC_SERVER_URL', '')
    vi.stubEnv('PAYLOAD_SERVER_URL', 'https://kiln.example')
    expect(servedOverHttps()).toBe(true)
  })
})

describe('the visitor cookie and the HSTS header', () => {
  it('sets a Secure visitor cookie and the header on an https site', () => {
    vi.stubEnv('PAYLOAD_SERVER_URL', '')
    vi.stubEnv('NEXT_PUBLIC_SERVER_URL', 'https://kiln.example')
    const response = visit('/workshops')
    const cookie = response.headers.get('set-cookie') ?? ''
    expect(cookie).toMatch(/^kiln_vid=[0-9a-f-]{36};/)
    expect(cookie).toMatch(/; Secure/i)
    expect(cookie).toMatch(/; HttpOnly/i)
    expect(cookie).toMatch(/; SameSite=lax/i)
    // A day, for this host only: the owner's other subdomains are not this site's to bind, and
    // `preload` cannot be taken back quickly.
    expect(HSTS_HEADER).toBe('max-age=86400')
    expect(response.headers.get('strict-transport-security')).toBe(HSTS_HEADER)
  })

  it('sends the header with the admin panel too, without a visitor cookie', () => {
    vi.stubEnv('PAYLOAD_SERVER_URL', '')
    vi.stubEnv('NEXT_PUBLIC_SERVER_URL', 'https://kiln.example')
    const response = visit('/admin/login')
    expect(response.headers.get('strict-transport-security')).toBe(HSTS_HEADER)
    expect(response.headers.get('set-cookie')).toBeNull()
  })

  it('sets neither Secure nor the header on an http site', () => {
    vi.stubEnv('PAYLOAD_SERVER_URL', '')
    vi.stubEnv('NEXT_PUBLIC_SERVER_URL', 'http://localhost:3000')
    for (const path of ['/workshops', '/admin/login']) {
      const response = visit(path)
      expect(response.headers.get('set-cookie') ?? '').not.toMatch(/secure/i)
      expect(response.headers.get('strict-transport-security')).toBeNull()
    }
    expect(visit('/workshops').headers.get('set-cookie')).toMatch(/^kiln_vid=.*HttpOnly/i)
  })
})

describe('the login cookie', () => {
  const loginCookie = async () => (await import('@/collections/Users')).Users.auth

  it('is Secure on an https site', async () => {
    vi.stubEnv('PAYLOAD_SERVER_URL', '')
    vi.stubEnv('NEXT_PUBLIC_SERVER_URL', 'https://kiln.example')
    expect(await loginCookie()).toMatchObject({ cookies: { secure: true } })
  })

  it('is not Secure on an http site', async () => {
    vi.stubEnv('PAYLOAD_SERVER_URL', '')
    vi.stubEnv('NEXT_PUBLIC_SERVER_URL', 'http://localhost:3000')
    expect(await loginCookie()).toMatchObject({ cookies: { secure: false } })
  })
})
