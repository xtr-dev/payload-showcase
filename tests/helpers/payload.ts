import fs from 'fs/promises'
import path from 'path'
import { getPayload, type Payload } from 'payload'

export interface TestPayload {
  payload: Payload
  /** Shuts Payload down and deletes the temporary database and media folder. */
  cleanup: () => Promise<void>
}

/**
 * The file of the database Payload is connected to, as SQLite itself reports it. This is the
 * file writes go to, whatever the environment says now.
 */
const databaseFile = async (payload: Payload): Promise<string> => {
  const { client } = payload.db as unknown as {
    client: { execute: (query: string) => Promise<{ rows: Array<{ file?: string }> }> }
  }
  return String((await client.execute('PRAGMA database_list')).rows[0]?.file ?? '')
}

/**
 * Boots Payload through the Local API against a fresh SQLite file in a temporary directory.
 *
 * vitest.setup.ts creates that directory and points DATABASE_URL and MEDIA_DIR at it before the
 * test file is loaded, because the config reads both when it is first imported. Vitest runs each
 * test file in its own process (see vitest.config.mts), so every file gets its own database and
 * Payload instance. The schema is pushed automatically because NODE_ENV is `test`.
 *
 * Before handing Payload to the test, this checks that the connected database is the temporary
 * one, and stops the test file otherwise. Tests seed, and the seed deletes what was there.
 */
export const getTestPayload = async (): Promise<TestPayload> => {
  const dir = process.env.KILN_TEST_DIR
  if (!dir) throw new Error('KILN_TEST_DIR is not set: vitest.setup.ts did not run.')

  const { default: config } = await import('@/payload.config')
  const payload = await getPayload({ config })

  // realpath: the temporary directory can be behind a symlink (/tmp on macOS).
  const file = await databaseFile(payload)
  const expected = path.join(await fs.realpath(dir), 'test.db')
  if (!file || (await fs.realpath(file)) !== expected) {
    await payload.destroy()
    throw new Error(
      `The tests are connected to ${file || 'an unknown database'} and not to ${expected}. ` +
        'Something changed DATABASE_URL before the Payload config was imported.',
    )
  }

  return {
    payload,
    cleanup: async () => {
      await payload.destroy()
      await fs.rm(dir, { recursive: true, force: true })
    },
  }
}
