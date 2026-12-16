'use client'

import { useAuth } from '@payloadcms/ui'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'

/** Path of the results view; the same value as RESULTS_VIEW_PATH in src/lib/experiments.ts. */
const HREF = '/admin/experiment-results'

/** The id Payload gives the menu link of the `experiment-events` collection. */
const NEIGHBOUR_ID = 'nav-experiment-events'

/** `useSyncExternalStore` needs a subscription; whether the page has loaded never changes. */
const subscribeToNothing = () => () => {}

/**
 * The menu link to the experiment results view.
 *
 * Payload builds the groups of its menu from collections and globals only and has no setting
 * that adds a custom view to a group; the supported place for an extra link is `afterNavLinks`,
 * below all groups. This component is registered there and, once the page has loaded, moves its
 * link to just after "Experiment events" in the Experiments group, which it finds by the id
 * Payload gives that link. If that link is not on the page (the collection is hidden, or Payload
 * changes its ids) the link stays where `afterNavLinks` puts it.
 *
 * The link is rendered through a portal into an element this component owns, and only that
 * element is moved around the page, so React never finds its own nodes in another place.
 *
 * A member of staff gets no link: the view is for the admin and the read-only viewer and refuses
 * everybody else, and the rest of the Experiments group is hidden from staff as well (see
 * src/plugins/permissions.ts).
 */
export const ResultsNavLink = () => {
  const pathname = usePathname()
  const { user } = useAuth<{ role?: string }>()
  // False on the server and while hydrating, so the link is not drawn below the menu first.
  const mounted = useSyncExternalStore(
    subscribeToNothing,
    () => true,
    () => false,
  )
  const [holder] = useState<HTMLElement | null>(() => {
    if (typeof document === 'undefined') return null
    const element = document.createElement('div')
    element.style.display = 'contents'
    return element
  })
  const fallback = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    if (!holder) return
    const neighbour = document.getElementById(NEIGHBOUR_ID)
    if (neighbour) neighbour.after(holder)
    else fallback.current?.append(holder)
    return () => holder.remove()
    // Payload replaces the neighbour's element when the route changes to or from its own page,
    // so the place is looked up again after every navigation.
  }, [holder, pathname])

  const active = pathname === HREF || pathname.startsWith(`${HREF}/`)
  return (
    <>
      <span ref={fallback} style={{ display: 'contents' }} />
      {mounted &&
        holder &&
        user?.role !== 'staff' &&
        createPortal(
          <Link className="nav__link" href={HREF} id="nav-experiment-results" prefetch={false}>
            {active && <div className="nav__link-indicator" />}
            <span className="nav__link-label">Experiment results</span>
          </Link>,
          holder,
        )}
    </>
  )
}
