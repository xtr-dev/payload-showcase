'use client'

import { type CSSProperties, type ReactNode, useEffect, useRef } from 'react'

/**
 * A phrase in a display heading with the ochre hand-drawn line under it. The line draws itself
 * once, from left to right, shortly after the page shows (`.squiggle` in globals.css).
 *
 * The drawing is a CSS animation, so the server-rendered page plays it without JavaScript and
 * ends with the whole line. The script here only helps a line that is below the visible part of
 * the page when the page loads: its animation would be over before anyone scrolls to it, so the
 * line is held back and drawn when it scrolls into view. A line the visitor is already looking
 * at is left alone, and so is every line when the visitor asked for reduced motion.
 *
 * The phrase does not wrap, because the line is placed under it as one piece. Keep it short
 * enough for a phone: three or four words of a heading.
 *
 * @param order Position among the lines of one page, from 0. Each later line starts a quarter of
 *   a second after the one before, so several lines draw one after another.
 */
export const Squiggle = ({ children, order = 0 }: { children: ReactNode; order?: number }) => {
  const ref = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    const el = ref.current
    if (!el || !('IntersectionObserver' in window)) return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return

    // The first report says where the line is when the script starts. The state is kept in a
    // DOM attribute and not in React state, so that a re-render never restarts the animation.
    let first = true
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          if (!first) el.dataset.squiggle = 'drawing'
          observer.disconnect()
        } else if (first) {
          el.dataset.squiggle = 'waiting'
        }
        first = false
      },
      // The whole phrase has to be on screen, so the stroke is not drawn at the very edge.
      { threshold: 1 },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  return (
    <span
      ref={ref}
      className="squiggle"
      style={order ? ({ '--squiggle-order': order } as CSSProperties) : undefined}
    >
      {children}
      <svg viewBox="0 0 120 12" aria-hidden focusable="false">
        <path d="M2 8 C 20 2, 30 11, 48 6 S 80 2, 96 7 S 112 9, 118 4" pathLength={1} />
      </svg>
    </span>
  )
}
