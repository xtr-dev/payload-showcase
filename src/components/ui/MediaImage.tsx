import { cn } from './cn'

interface ImageFile {
  url?: string | null
  width?: number | null
  height?: number | null
}

/**
 * The `srcset` for a media document: the smaller copies the media collection made at upload, then
 * the original. Undefined when there is only the original (an SVG, a small upload, or a picture a
 * cart line copied without its sizes), which the browser then loads from `src`.
 */
const srcSetOf = (media: ImageFile & { sizes?: Record<string, ImageFile | undefined> | null }) => {
  const files = [...Object.values(media.sizes ?? {}), media].filter(
    (file): file is { url: string; width: number } => Boolean(file?.url && file.width),
  )
  if (files.length < 2) return undefined
  return files
    .sort((a, b) => a.width - b.width)
    .map((file) => `${file.url} ${file.width}w`)
    .join(', ')
}

/**
 * Renders an uploaded media document, or the picture fields the shop plugin copies from one into
 * a cart line. Uses a plain <img> with the pre-generated sizes instead of next/image: the files
 * are served as they are stored, so the server never resizes an image while answering a request
 * (and the Docker image needs no image optimiser at runtime).
 *
 * The parent sets the frame (an aspect ratio or a fixed size) and the image fills it, so the
 * page does not shift when the file arrives. Pass `sizes` whenever the image is narrower than the
 * viewport, or the browser picks a larger file than it needs.
 */
export const MediaImage = ({
  media,
  className,
  sizes,
  priority,
  decorative,
}: {
  media:
    | (ImageFile & {
        alt?: string | null
        sizes?: Record<string, ImageFile | undefined> | null
      })
    | null
    | undefined
  className?: string
  /** The width the image is shown at, as in <img sizes>. Only used when there is a `srcset`. */
  sizes?: string
  /** Load at once and with high priority: for the one image at the top of a page. */
  priority?: boolean
  /** The image adds nothing to the text next to it: hide it from screen readers. */
  decorative?: boolean
}) => {
  if (!media?.url) return <div aria-hidden className={cn('bg-sand', className)} />
  const srcSet = srcSetOf(media)
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={media.url}
      srcSet={srcSet}
      sizes={srcSet ? (sizes ?? '100vw') : undefined}
      alt={decorative ? '' : (media.alt ?? '')}
      width={media.width ?? undefined}
      height={media.height ?? undefined}
      loading={priority ? 'eager' : 'lazy'}
      fetchPriority={priority ? 'high' : undefined}
      decoding="async"
      className={cn('h-full w-full object-cover', className)}
    />
  )
}
