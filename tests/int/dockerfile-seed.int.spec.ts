import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/**
 * The image build seeds a fresh SQLite database in a single process, and a failed seed fails the
 * build. payload-tx's warning that writes are not atomic on SQLite cannot be acted on there, so
 * the seed step silences it. The running container must still print it at start, so the variable
 * is set inline on the seed command and never through ENV.
 */
describe('Dockerfile seed step', () => {
  const dockerfile = readFileSync(new URL('../../Dockerfile', import.meta.url), 'utf8')

  it('silences the payload-tx warning on the seed command', () => {
    const seedRun = dockerfile.split(/\n(?=\S)/).find((step) => step.includes('pnpm seed'))
    expect(seedRun).toBeDefined()
    expect(seedRun).toMatch(/PAYLOAD_TX_SILENCE_NO_TRANSACTIONS_WARNING=true/)
  })

  it('does not set the variable for the runtime container', () => {
    const envSteps = dockerfile.split(/\n(?=\S)/).filter((step) => /^ENV\s/.test(step))
    for (const step of envSteps) {
      expect(step).not.toMatch(/PAYLOAD_TX_SILENCE_NO_TRANSACTIONS_WARNING/)
    }
  })
})
