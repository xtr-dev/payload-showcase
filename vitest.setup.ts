import fs from 'fs'
import os from 'os'
import path from 'path'

// Integration tests never read the developer's .env, and never use the developer's database.
//
// The Payload config reads DATABASE_URL and MEDIA_DIR at the moment it is first imported, and
// falls back to ./kiln.db and ./media in the checkout. A test file can import it long before its
// first test runs: any static import of a module that uses Payload does (a page component, for
// instance). So the temporary database is chosen here, in the setup file, which Vitest runs
// before it loads the test file. A test that seeds therefore cannot reset a local kiln.db.
//
// Vitest gives every test file its own process (see vitest.config.mts), so this is one
// directory per file. tests/helpers/payload.ts boots Payload on it and removes it afterwards;
// the handler below removes the directory of a file that never booted Payload.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiln-int-'))
process.env.KILN_TEST_DIR = dir
process.env.DATABASE_URL = `file:${path.join(dir, 'test.db')}`
process.env.MEDIA_DIR = path.join(dir, 'media')
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }))

process.env.PAYLOAD_SECRET ||= 'test-secret-not-for-production'
process.env.SEED_ON_INIT = 'false'
process.env.DISABLE_JOBS_AUTORUN = 'true'
