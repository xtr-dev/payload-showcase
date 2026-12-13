import { afterEach, describe, expect, it, vi } from 'vitest'

import { kilnAlertCurlExample } from '@/lib/automation'

/**
 * The curl command that /showcase prints for the kiln alert webhook. A visitor copies it, so it
 * has to call the site it is shown on and not the visitor's own machine.
 * scripts/docker-smoke.sh checks the rendered page of a container that has a site address.
 */

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('the kiln alert example on /showcase', () => {
  it('calls the address the site is configured with', () => {
    vi.stubEnv('PAYLOAD_SERVER_URL', '')
    vi.stubEnv('NEXT_PUBLIC_SERVER_URL', 'https://kiln.example.com/')
    const [first] = kilnAlertCurlExample().split('\n')
    expect(first).toBe(
      'curl -X POST https://kiln.example.com/api/automation/webhooks/kiln-alert \\',
    )
  })

  it('calls the dev server while no address is configured', () => {
    vi.stubEnv('PAYLOAD_SERVER_URL', '')
    vi.stubEnv('NEXT_PUBLIC_SERVER_URL', '')
    expect(kilnAlertCurlExample()).toContain(
      'curl -X POST http://localhost:3000/api/automation/webhooks/kiln-alert ',
    )
  })

  it('names the secret as a shell variable and never prints a value', () => {
    vi.stubEnv('AUTOMATION_WEBHOOK_SECRET', 'a-real-secret')
    const command = kilnAlertCurlExample()
    expect(command).toContain('-H "X-Webhook-Secret: $AUTOMATION_WEBHOOK_SECRET"')
    expect(command).not.toContain('a-real-secret')
  })
})
