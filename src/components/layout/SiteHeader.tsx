import { isViewerUser } from '@/access'
import { ButtonLink } from '@/components/ui'
import { getCurrentUser } from '@/lib/auth'
import { getVisitorId, isEnabled } from '@/lib/flags'
import { getPayloadClient } from '@/lib/payload'
import { cartOwnerFor, getCartCount } from '@/lib/shop'

import { Logo } from './Logo'
import { NavLink } from './NavLink'
import { NotificationBell } from './NotificationBell'

export const SiteHeader = async () => {
  const [payload, user, giftCards, shop, visitorId] = await Promise.all([
    getPayloadClient(),
    getCurrentUser(),
    isEnabled('gift-cards'),
    isEnabled('shop'),
    getVisitorId(),
  ])
  const settings = await payload.findGlobal({ slug: 'site-settings', depth: 0 })
  // A member's cart belongs to the account; a guest's to the browser (the visitor cookie).
  const cartOwner = shop ? cartOwnerFor(user, visitorId) : null
  const cartCount = cartOwner ? await getCartCount(payload, cartOwner) : 0
  const cartLink = cartCount > 0 ? { href: '/shop/cart', label: `Cart (${cartCount})` } : null

  // The read-only viewer has no studio account; its button leads to the admin panel instead.
  const accountLink = isViewerUser(user)
    ? { href: '/admin', label: 'Admin panel' }
    : { href: '/account', label: 'My studio' }

  const links = [
    { href: '/workshops', label: 'Workshops' },
    { href: '/membership', label: 'Membership' },
    ...(shop ? [{ href: '/shop', label: 'Shop' }] : []),
    ...(giftCards ? [{ href: '/gift-cards', label: 'Gift cards' }] : []),
    { href: '/showcase', label: 'Showcase' },
  ]

  return (
    <header className="relative z-20">
      {settings.announcement && (
        <div className="bg-ink px-5 py-2 text-center text-sm text-paper">
          <p>{settings.announcement}</p>
        </div>
      )}
      <div className="border-b border-line/70 bg-paper/90 backdrop-blur">
        <div className="mx-auto flex h-18 max-w-6xl items-center justify-between gap-2 px-4 min-[380px]:gap-6 min-[380px]:px-5 sm:px-8">
          <Logo siteName={settings.siteName} />

          {/*
            The full menu needs about 880 px with every link, a cart and the account button, so
            it shows from the `lg` breakpoint (1024 px). Narrower screens get the disclosure menu.
          */}
          <nav aria-label="Main" className="hidden items-center gap-7 lg:flex">
            {links.map((l) => (
              <NavLink key={l.href} href={l.href}>
                {l.label}
              </NavLink>
            ))}
          </nav>

          {/* The tighter spacing below 380 px lets the logo, the bell and the menu button share
              the row of a 320 px screen. */}
          <div className="flex items-center gap-1 min-[380px]:gap-3">
            {cartLink && (
              <span data-testid="cart-link" className="hidden lg:block">
                <NavLink href={cartLink.href}>{cartLink.label}</NavLink>
              </span>
            )}
            {/*
              The bell stays in the header at every width, next to the menu button on a small
              screen: inside the closed menu nobody would see that something is unread.
            */}
            {user && !isViewerUser(user) && <NotificationBell user={user} />}
            {user ? (
              // A wrapper carries the breakpoint: the button's own `inline-flex` would win over
              // a `hidden` class on the button itself.
              <div className="hidden lg:block">
                <ButtonLink href={accountLink.href} variant="outline" size="sm">
                  {accountLink.label}
                </ButtonLink>
              </div>
            ) : (
              <div className="hidden items-center gap-3 lg:flex">
                <NavLink href="/login">Sign in</NavLink>
                <ButtonLink href="/workshops" size="sm">
                  Book a class
                </ButtonLink>
              </div>
            )}

            {/* Small screens: a disclosure menu that works without JavaScript. */}
            <details className="group relative lg:hidden">
              <summary className="flex h-11 cursor-pointer list-none items-center gap-2 rounded-pill border-2 border-ink/80 px-4 text-sm font-semibold [&::-webkit-details-marker]:hidden">
                <span className="group-open:hidden">Menu</span>
                <span className="hidden group-open:inline">Close</span>
              </summary>
              <nav
                aria-label="Main"
                className="absolute right-0 mt-3 w-64 rounded-card border border-line bg-paper p-3 shadow-lift"
              >
                <ul className="flex flex-col">
                  {[
                    ...links,
                    ...(cartLink ? [cartLink] : []),
                    user ? accountLink : { href: '/login', label: 'Sign in' },
                  ].map((l) => (
                    <li key={l.href}>
                      <NavLink href={l.href} className="block px-3 py-2.5 text-base">
                        {l.label}
                      </NavLink>
                    </li>
                  ))}
                </ul>
              </nav>
            </details>
          </div>
        </div>
      </div>
    </header>
  )
}
