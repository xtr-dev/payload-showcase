import fs from 'fs'
import path from 'path'
import type { Payload } from 'payload'

import type { Media } from '@/payload-types'

import { PHOTOS, type PhotoKey } from './photos'

/**
 * Where the seed's photo files are, relative to the directory the seed is started from (the
 * project root, as for the media collection's own directory).
 */
export const PHOTO_DIR = path.resolve(process.cwd(), 'src/seed/photos')

/** Uploads one of the photos in `src/seed/photos/` to the media collection, with its alt text. */
export const uploadPhoto = async (payload: Payload, key: PhotoKey): Promise<Media> => {
  const photo = PHOTOS[key]
  const data = fs.readFileSync(path.join(PHOTO_DIR, photo.file))
  return payload.create({
    collection: 'media',
    data: { alt: photo.alt },
    file: { name: photo.file, data, mimetype: 'image/webp', size: data.byteLength },
  })
}

/** Uploads a generated SVG illustration (see ./art) to the media collection. */
export const uploadSvg = (
  payload: Payload,
  name: string,
  alt: string,
  svg: string,
): Promise<Media> => {
  const data = Buffer.from(svg, 'utf8')
  return payload.create({
    collection: 'media',
    data: { alt },
    file: { name, data, mimetype: 'image/svg+xml', size: data.byteLength },
  })
}
