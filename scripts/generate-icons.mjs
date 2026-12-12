// Renders the raster favicons from src/app/icon.svg, the one hand-drawn source:
//   src/app/favicon.ico     16, 32 and 48 px, for browsers that ask for /favicon.ico
//   src/app/apple-icon.png  180 px, for the iOS home screen
// Run `node scripts/generate-icons.mjs` after changing icon.svg and commit the results.
import { readFile, writeFile } from 'node:fs/promises'

import sharp from 'sharp'

const appDir = new URL('../src/app/', import.meta.url)
const svg = await readFile(new URL('icon.svg', appDir), 'utf8')

/**
 * Rasterises the SVG at `size` pixels. The density makes sharp draw the vector at that size
 * instead of scaling a small bitmap up.
 */
const render = (source, size) =>
  sharp(Buffer.from(source), { density: (72 * size) / 32 })
    .resize(size, size)
    .png({ compressionLevel: 9 })
    .toBuffer()

/**
 * Packs PNG images into one .ico file: a 6-byte header, a 16-byte directory entry per image, then
 * the PNG data. Every browser that reads .ico files accepts PNG entries.
 */
const ico = (images) => {
  const header = Buffer.alloc(6)
  header.writeUInt16LE(1, 2) // type 1: icon
  header.writeUInt16LE(images.length, 4)
  let offset = 6 + 16 * images.length
  const entries = images.map(({ size, png }) => {
    const entry = Buffer.alloc(16)
    entry.writeUInt8(size, 0) // width
    entry.writeUInt8(size, 1) // height
    entry.writeUInt16LE(1, 4) // colour planes
    entry.writeUInt16LE(32, 6) // bits per pixel
    entry.writeUInt32LE(png.length, 8)
    entry.writeUInt32LE(offset, 12)
    offset += png.length
    return entry
  })
  return Buffer.concat([header, ...entries, ...images.map((image) => image.png)])
}

const sizes = [16, 32, 48]
const pngs = await Promise.all(sizes.map((size) => render(svg, size)))
await writeFile(
  new URL('favicon.ico', appDir),
  ico(sizes.map((size, i) => ({ size, png: pngs[i] }))),
)

// iOS rounds the corners itself and paints transparent pixels black, so the touch icon is the
// same mark on a square tile without the rounded corners.
const square = svg.replace(/ rx="[^"]*"/, '')
if (square === svg) throw new Error('icon.svg: expected a background <rect> with an rx attribute')
await writeFile(new URL('apple-icon.png', appDir), await render(square, 180))

console.log('Wrote src/app/favicon.ico and src/app/apple-icon.png')
