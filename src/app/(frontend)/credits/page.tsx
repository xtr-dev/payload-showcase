import type { Metadata } from 'next'

import { Container, SectionHeading } from '@/components/ui'
import { PHOTOS } from '@/seed/photos'

export const metadata: Metadata = {
  title: 'Photo credits',
  description: 'The photographers whose pictures are on this site.',
}

const linkClass = 'text-clay underline underline-offset-4 hover:text-clay-deep'

/**
 * Credits for the photographs in the demo data. The list is the seed's own (src/seed/photos.ts),
 * so it names the photos the site starts with; a picture an admin uploads later is not on it.
 */
export default function CreditsPage() {
  return (
    <Container narrow className="py-14 lg:py-20">
      <SectionHeading
        as="h1"
        eyebrow="Thank you"
        title="Photo credits"
        intro={
          <p>
            The photographs on this site come from{' '}
            <a className={linkClass} href="https://unsplash.com">
              Unsplash
            </a>{' '}
            and are used under the{' '}
            <a className={linkClass} href="https://unsplash.com/license">
              Unsplash License
            </a>
            . The studio is made up; the photographers are not, and none of them is connected to it.
          </p>
        }
      />
      <ul className="mt-10 divide-y divide-line border-y border-line">
        {Object.values(PHOTOS).map((photo) => (
          <li
            key={photo.file}
            className="flex flex-col gap-1 py-4 sm:flex-row sm:justify-between sm:gap-6"
          >
            <span className="text-ink">{photo.usedOn}</span>
            <span className="text-ink-soft sm:text-right">
              <a className={linkClass} href={photo.sourceUrl}>
                Photo
              </a>{' '}
              by{' '}
              <a className={linkClass} href={photo.profileUrl}>
                {photo.photographer}
              </a>
            </span>
          </li>
        ))}
      </ul>
    </Container>
  )
}
