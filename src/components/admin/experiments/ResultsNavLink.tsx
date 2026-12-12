'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'

/** Path of the results view; the same value as RESULTS_VIEW_PATH in src/lib/experiments.ts. */
const HREF = '/admin/experiment-results'

/** The id Payload gives the menu link of the `experiment-events` collection. */
const NEIGHBOUR_ID = 'nav-experiment-events'

/**
 * The menu link to the experiment results view.
 *
 * Payload builds the groups of its menu from collections and globals only and has no setting
 * that adds a custom view to a group; the supported place for an extra link is `afterNavLinks`,
 * below all groups. This component is registered there and, once the page has loaded, moves its
 * link to just after "Experiment events" in the Experiments group, which it finds by the id
 * Payload gives that link. If that link is not on the page (the collection is hidden, or Payload
 * changes its ids) the link stays where `afterNavLinks` puts it.
 */
export const ResultsNavLink = () => {
  const pathname = usePathname()
  const [slot, setSlot] = useState<HTMLElement | null>(null)
  const [looked, setLooked] = useState(false)

  useEffect(() => {
    const neighbour = document.getElementById(NEIGHBOUR_ID)
    if (!neighbour) {
      setLooked(true)
      return
    }
    const holder = document.createElement('div')
    holder.style.display = 'contents'
    neighbour.after(holder)
    setSlot(holder)
    setLooked(true)
    return () => {
      holder.remove()
      setSlot(null)
    }
    // Payload replaces the neighbour's element when the route changes to or from its own page,
    // so the place is looked up again after every navigation.
  }, [pathname])

  // Nothing before the first look, so the link does not show below the menu and then jump.
  if (!looked) return null
  const active = pathname === HREF || pathname.startsWith(`${HREF}/`)
  const link = (
    <Link className="nav__link" href={HREF} id="nav-experiment-results" prefetch={false}>
      {active && <div className="nav__link-indicator" />}
      <span className="nav__link-label">Experiment results</span>
    </Link>
  )
  return slot ? createPortal(link, slot) : link
}
