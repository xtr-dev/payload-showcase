import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { register } from '@/instrumentation'
import { getPayloadClient } from '@/lib/payload'

/**
 * The job crons start once per process. `register` in src/instrumentation.ts starts Payload
 * with its crons when the server starts, and every page and route asks for Payload with
 * `cron: true` again (src/lib/payload.ts, Payload's own REST route). If any of those calls
 * added crons, each queue would be run by two timers and a scheduled workflow could fire twice.
 *
 * DISABLE_JOBS_AUTORUN (vitest.setup.ts) stays set, so the crons exist and their ticks run no
 * job. The file never seeds: an empty database is enough to count timers.
 */

let payload: Payload

beforeAll(async () => {
  vi.stubEnv('NEXT_RUNTIME', 'nodejs')
  await register()
  payload = await getPayloadClient()
})

afterAll(async () => {
  vi.unstubAllEnvs()
  await payload?.destroy()
})

describe('starting the job crons', () => {
  it('starts one cron per autoRun entry when the server starts', async () => {
    const { autoRun } = payload.config.jobs
    const entries = typeof autoRun === 'function' ? await autoRun(payload) : (autoRun ?? [])
    // Mail (two queues), billing and automation each bring their own.
    expect(entries.length).toBeGreaterThanOrEqual(4)
    expect(payload.crons).toHaveLength(entries.length)
  })

  it('adds none when Payload is asked for again', async () => {
    const before = payload.crons.length
    await register()
    const again = await getPayloadClient()
    expect(again).toBe(payload)
    expect(again.crons).toHaveLength(before)
  })

  it('does nothing in the Edge runtime', async () => {
    vi.stubEnv('NEXT_RUNTIME', 'edge')
    const before = payload.crons.length
    await register()
    expect(payload.crons).toHaveLength(before)
    vi.stubEnv('NEXT_RUNTIME', 'nodejs')
  })
})
