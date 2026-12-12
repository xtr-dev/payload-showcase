import path from 'path'
import type { CollectionConfig } from 'payload'

import { anyone, isAdmin } from '@/access'

export const Media: CollectionConfig = {
  slug: 'media',
  admin: { group: 'Content' },
  access: {
    read: anyone,
    create: isAdmin,
    update: isAdmin,
    delete: isAdmin,
  },
  fields: [
    {
      name: 'alt',
      type: 'text',
      required: true,
    },
  ],
  upload: {
    // MEDIA_DIR lets tests and the e2e server keep uploads away from the dev media folder.
    staticDir: path.resolve(process.cwd(), process.env.MEDIA_DIR || 'media'),
    mimeTypes: ['image/*'],
    // Payload sends uploads without any caching header, so a browser fetches every picture again
    // on each page. An hour is long enough to browse the site on one download per picture, and
    // short enough that a file an admin replaces under the same name shows up the same day.
    modifyResponseHeaders: ({ headers }) => {
      headers.set('Cache-Control', 'public, max-age=3600')
      return headers
    },
    // Smaller copies of every uploaded photo, made once at upload. MediaImage lists them in
    // `srcset`, so a phone downloads the 480 or 800 pixel file instead of the original. They are
    // files on disk, served like the original: nothing is resized while a page is requested.
    // A size is skipped when the upload is not wider than it, and for SVG.
    imageSizes: [
      { name: 'small', width: 480, formatOptions: { format: 'webp', options: { quality: 74 } } },
      { name: 'medium', width: 800, formatOptions: { format: 'webp', options: { quality: 74 } } },
    ],
  },
}
