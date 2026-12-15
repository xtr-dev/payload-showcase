import { sqliteAdapter } from '@payloadcms/db-sqlite'
import { lexicalEditor } from '@payloadcms/richtext-lexical'
import path from 'path'
import { buildConfig } from 'payload'
import sharp from 'sharp'
import { fileURLToPath } from 'url'
// Gives the billing plugin imports of pdfmake that Next.js can trace, so the standalone build of
// the Docker image ships pdfmake for invoice PDFs. The plugin's own import of pdfmake is hidden
// from the bundler. next.config.ts adds pdfmake's fonts and keeps the package out of the bundle.
import '@xtr-dev/payload-billing/pdfmake'

import { closeForViewer } from './access/viewer'
import { Bookings } from './collections/Bookings'
import { Media } from './collections/Media'
import { MembershipPlans } from './collections/MembershipPlans'
import { Sessions } from './collections/Sessions'
import { Users } from './collections/Users'
import { Workshops } from './collections/Workshops'
import { Home } from './globals/Home'
import { SiteSettings } from './globals/SiteSettings'
import { plugins } from './plugins'

const filename = fileURLToPath(import.meta.url)
const dirname = path.dirname(filename)

// `closeForViewer` works on the finished config, so it also covers what the plugins and Payload
// itself add: see src/access/viewer.ts.
export default buildConfig({
  serverURL: process.env.NEXT_PUBLIC_SERVER_URL || '',
  admin: {
    user: Users.slug,
    importMap: {
      baseDir: path.resolve(dirname),
    },
    meta: {
      titleSuffix: ' · Kiln & Co.',
      // Without this the admin panel's tab shows Payload's own favicon. These are the icon files
      // in src/app, which Next serves at these paths for the storefront as well. /favicon.ico is
      // not listed: Next links src/app/favicon.ico from every page by itself, the admin included.
      icons: [
        { rel: 'icon', type: 'image/svg+xml', url: '/icon.svg' },
        { rel: 'apple-touch-icon', type: 'image/png', sizes: '180x180', url: '/apple-icon.png' },
      ],
    },
    components: {
      beforeLogin: ['@/components/admin/DemoLoginHint#DemoLoginHint'],
      header: ['@/components/admin/ReadOnlyNotice#ReadOnlyNotice'],
    },
  },
  collections: [Users, Media, Workshops, Sessions, Bookings, MembershipPlans],
  globals: [Home, SiteSettings],
  editor: lexicalEditor(),
  secret: process.env.PAYLOAD_SECRET || '',
  typescript: {
    outputFile: path.resolve(dirname, 'payload-types.ts'),
  },
  db: sqliteAdapter({
    client: {
      url: process.env.DATABASE_URL || 'file:./kiln.db',
    },
    // Write-ahead logging. The SQLite client runs every statement synchronously on the server's
    // only thread, so no request is answered while a write waits for the disk. SQLite's default
    // rollback journal syncs to disk several times per write; the write-ahead log does it once.
    // SQLITE_SYNCHRONOUS=NORMAL stops syncing on every write (the log is synced at checkpoints):
    // faster, and a crash cannot corrupt the database, but a power cut can lose the last writes.
    wal: { synchronous: process.env.SQLITE_SYNCHRONOUS === 'NORMAL' ? 'NORMAL' : 'FULL' },
    // How long a write waits, in milliseconds, while another program reads the file (a backup,
    // `sqlite3` on the command line) instead of failing at once. The billing plugin asks for it.
    busyTimeout: 20_000,
  }),
  sharp,
  // The site's own start-up work is the last plugin (`siteOnInit` in src/plugins/index.ts) and
  // not an `onInit` here, which would run before the plugins are ready.
  plugins,
}).then(closeForViewer)
