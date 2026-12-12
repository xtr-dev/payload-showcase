import type { ReactNode } from 'react'

import { cn } from '@/components/ui'

/**
 * A closed-by-default panel built on `<details>`, so it opens with the keyboard and without
 * JavaScript, and its `id` works as a link target. The summary is a full-width row with a plus
 * that turns into a minus while the panel is open.
 */
export const Disclosure = ({
  id,
  summary,
  children,
  className,
  tone = 'white',
  ...props
}: {
  id?: string
  summary: ReactNode
  children: ReactNode
  className?: string
  tone?: 'white' | 'paper'
  'data-testid'?: string
}) => (
  <details
    id={id}
    className={cn(
      'group/disclosure rounded-xl border border-line',
      tone === 'white' ? 'bg-white/70' : 'bg-paper',
      className,
    )}
    {...props}
  >
    <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 rounded-xl px-4 py-2.5 font-semibold text-ink hover:bg-ink/5 [&::-webkit-details-marker]:hidden">
      <span className="min-w-0">{summary}</span>
      <span aria-hidden className="font-mono text-lg leading-none text-clay">
        <span className="group-open/disclosure:hidden">+</span>
        <span className="hidden group-open/disclosure:inline">−</span>
      </span>
    </summary>
    <div className="border-t border-line/70 px-4 py-4">{children}</div>
  </details>
)
