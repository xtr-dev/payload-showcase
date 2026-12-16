import type { ReactNode } from 'react'

import { Badge, Container } from '@/components/ui'
import { npmVersionUrl, pluginVersion } from '@/lib/pluginVersions'

import { Disclosure } from './Disclosure'
import { configUrl, docsUrl, pluginById, type PluginId, sourceUrl } from './plugins'

const linkClass = 'font-semibold text-clay underline-offset-4 hover:underline'

export interface ShowcaseSectionProps {
  /** Which plugin; also the section's anchor id, e.g. `billing`. */
  id: PluginId
  title: string
  /** Two or three lines on what the section shows. */
  summary: ReactNode
  /** Pages of the site where the plugin can be tried, as [label, href] pairs. */
  tryIt: Array<[label: string, href: string]>
  /** One line on what this visitor sees or needs to sign in for, when that differs by account. */
  audience?: ReactNode
  /** The live demo. */
  children: ReactNode
  /** How the site uses the plugin: notes and code, shown inside a closed disclosure. */
  wiring: ReactNode
  tone?: 'paper' | 'bisque'
}

/**
 * Shared frame for one plugin on the /showcase page, the same for all seven so a reader learns it
 * once: what the section shows, where to try it, the live demo, and "How it is wired" behind a
 * disclosure. Next to the package name it shows the installed version, linked to that version
 * on npm.
 *
 * On a wide screen the text is the left column and the demo the right one. In the document the
 * demo comes before the wiring notes, so on a phone, where everything stacks, a visitor reaches
 * the demo first.
 */
export const ShowcaseSection = ({
  id,
  title,
  summary,
  tryIt,
  audience,
  children,
  wiring,
  tone = 'paper',
}: ShowcaseSectionProps) => {
  const plugin = pluginById(id)
  const { pkg } = plugin
  const version = pluginVersion(pkg)
  return (
    <section
      id={id}
      aria-labelledby={`${id}-heading`}
      className={`border-t border-line py-12 lg:py-16 ${tone === 'bisque' ? 'bg-bisque' : ''}`}
      data-plugin={pkg}
    >
      {/* `min-w-0` on every grid item: an item is otherwise at least as wide as its widest
          unbreakable content, and a code sample's long line would widen the page on a phone
          instead of scrolling inside its own box. The second row takes the height the demo
          needs beyond the heading block, so the disclosure stays right under that block. */}
      <Container className="grid gap-x-10 gap-y-8 lg:grid-cols-[1fr_1.3fr] lg:grid-rows-[auto_1fr]">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <code className="rounded-md bg-ink px-2 py-1 font-mono text-sm text-paper">{pkg}</code>
            {version && (
              <a
                href={npmVersionUrl(pkg, version)}
                className="font-mono text-sm text-ink-soft underline-offset-4 hover:text-clay hover:underline"
                aria-label={`${pkg} version ${version} on npm`}
                data-testid="plugin-version"
              >
                v{version}
              </a>
            )}
            <Badge tone="success">Live</Badge>
          </div>
          <h2 id={`${id}-heading`} className="mt-4 text-3xl text-ink sm:text-4xl">
            {title}
          </h2>
          <p className="mt-3 text-lg text-ink-soft">{summary}</p>
          {audience && (
            <p className="mt-3 text-sm text-ink-soft" data-testid="audience-note">
              {audience}
            </p>
          )}
          <dl className="mt-5 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm text-ink-soft">
            <dt className="font-semibold text-ink">Try it</dt>
            <dd data-testid="try-links">
              {tryIt.map(([label, href], i) => (
                <span key={href}>
                  {i > 0 && ' · '}
                  <a href={href} className={linkClass}>
                    {label}
                  </a>
                </span>
              ))}
            </dd>
            <dt className="font-semibold text-ink">Read</dt>
            <dd data-testid="read-links">
              <a href={docsUrl(plugin)} className={linkClass}>
                Docs
              </a>
              {' · '}
              <a href={sourceUrl(plugin)} className={linkClass}>
                Plugin source
              </a>
              {' · '}
              <a href={configUrl(plugin)} className={linkClass}>
                This site’s config
              </a>
            </dd>
          </dl>
        </div>
        <div
          id={`${id}-demo`}
          data-testid="section-demo"
          className="min-w-0 lg:col-start-2 lg:row-span-2 lg:row-start-1"
        >
          {children}
        </div>
        <Disclosure
          id={`${id}-wiring`}
          summary="How it is wired"
          className="min-w-0 self-start lg:col-start-1 lg:row-start-2"
          data-testid="section-wiring"
        >
          <div className="space-y-4 text-[0.95rem] leading-relaxed text-ink-soft">{wiring}</div>
        </Disclosure>
      </Container>
    </section>
  )
}

/** A list of wiring notes, each a plain sentence or two. */
export const WiringNotes = ({ notes }: { notes: ReactNode[] }) => (
  <ul className="prose-kiln text-[0.95rem] leading-relaxed">
    {notes.map((note, i) => (
      <li key={i}>{note}</li>
    ))}
  </ul>
)

/** The numbered steps of one flow, such as what happens to a booking from seat to refund. */
export const WiringSteps = ({
  title,
  steps,
}: {
  title: string
  steps: ReadonlyArray<readonly [name: string, text: string]>
}) => (
  <div>
    <h3 className="font-sans text-base font-semibold tracking-normal text-ink">{title}</h3>
    <ol className="mt-3 space-y-3">
      {steps.map(([name, text], i) => (
        <li key={name} className="grid grid-cols-[1.75rem_1fr] gap-3">
          <span
            aria-hidden
            className="flex size-7 items-center justify-center rounded-pill bg-clay-soft text-sm font-semibold text-clay-deep"
          >
            {i + 1}
          </span>
          <p>
            <span className="font-semibold text-ink">{name}.</span> {text}
          </p>
        </li>
      ))}
    </ol>
  </div>
)

/** A code sample that scrolls inside its own box when a line is wider than the column. */
export const CodeSample = ({ caption, code }: { caption?: string; code: string }) => (
  <figure>
    {caption && <figcaption className="text-ink">{caption}</figcaption>}
    <pre
      // Focusable so a keyboard user can scroll a sample that is wider than its box.
      tabIndex={0}
      className={`overflow-x-auto rounded-xl bg-ink p-4 font-mono text-xs leading-relaxed text-paper ${caption ? 'mt-2' : ''}`}
    >
      <code>{code}</code>
    </pre>
  </figure>
)
