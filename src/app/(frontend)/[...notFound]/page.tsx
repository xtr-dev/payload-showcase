import { notFound } from 'next/navigation'

/**
 * Matches every URL no other route does and answers it with the studio's own not-found page
 * (../not-found.tsx), inside the site's header and footer.
 *
 * Without this route such a URL gets the built-in Next.js 404. The app has two root layouts, one
 * for the site and one for the Payload admin, and no `app/not-found.tsx` above them, so a URL
 * that matches no route belongs to neither layout. A `not-found.tsx` inside a route group only
 * answers `notFound()` calls made by that group's own routes, which is what this route makes.
 * More specific routes (`/admin`, `/api`, every page of the site) still win over a catch-all.
 */
export default function UnknownPage(): never {
  notFound()
}
