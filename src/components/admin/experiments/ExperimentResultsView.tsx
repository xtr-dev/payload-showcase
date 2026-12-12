import { DefaultTemplate } from '@payloadcms/next/templates'
import { Gutter, SetStepNav } from '@payloadcms/ui'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import type { AdminViewServerProps } from 'payload'
import { formatAdminURL } from 'payload/shared'

import {
  DEFAULT_RANGE,
  eventFilterFor,
  getExperimentReport,
  isRange,
  listExperiments,
  type ExperimentReport,
  type Range,
} from '@/analytics/results'
import {
  MIN_VISITORS_PER_OUTCOME,
  MIN_VISITORS_PER_VARIANT,
  SPLIT_MISMATCH_P_VALUE,
} from '@/analytics/stats'
import { comparisonSentence, percent, splitSentence } from '@/analytics/wording'
import { EVENTS_SLUG, RESULTS_VIEW_PATH } from '@/lib/experiments'

import { IntervalPlot } from './IntervalPlot'
import { dayLabel, LineChart } from './LineChart'
import { seriesStyle } from './series'

import './results.css'

/**
 * The "Experiment results" page of the admin panel (/admin/experiment-results): for each
 * experiment the visitors, conversions and conversion rate per variant, what the difference
 * between the variants can and cannot support, a check of the traffic split, and the events per
 * day as charts with their tables.
 *
 * It renders on the server from `getExperimentReport` and shows totals only, no single event.
 * Which events are counted follows the reader's access to the events collection: all for an
 * admin, the seeded demo events for the read-only viewer.
 *
 * Payload does not check who opens a custom view: it serves one to members and to visitors who
 * are not signed in, menu included. So this component decides before it renders anything. A
 * visitor without a session goes to the admin login, and an account that may not read the events
 * goes to the panel's "unauthorized" page, as Payload does for its own screens.
 *
 * The period and the experiment are in the URL (`?range=7|30|all&experiment=<name>`), so every
 * state of the page is a link and nothing here needs client-side JavaScript.
 */

const RANGE_LABELS: Record<Range, string> = {
  '7': 'Last 7 days',
  '30': 'Last 30 days',
  all: 'All time',
}

const first = (value: string | string[] | undefined): string | undefined =>
  Array.isArray(value) ? value[0] : value

const count = (value: number): string => value.toLocaleString('en-GB')

/** The marker that identifies a variant next to its name: its line, as the charts draw it. */
const Swatch = ({ position }: { position: number }) => {
  const style = seriesStyle(position)
  return (
    <svg className="xr-swatch" viewBox="0 0 28 10" aria-hidden="true">
      <line
        x1="1"
        x2="27"
        y1="5"
        y2="5"
        stroke={style.colour}
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeDasharray={style.dash || undefined}
      />
    </svg>
  )
}

/** A variant's line marker and name, and its label from the flag unless `short` is set. */
const VariantName = ({
  report,
  name,
  short = false,
}: {
  report: ExperimentReport
  name: string
  short?: boolean
}) => {
  const position = report.variants.findIndex((variant) => variant.variant === name)
  const label = report.variants[position]?.label
  return (
    <span className="xr-variant">
      <Swatch position={position} />
      <strong>{name}</strong>
      {label && !short && <span className="xr-muted">{label}</span>}
    </span>
  )
}

const SummaryTable = ({ report }: { report: ExperimentReport }) => (
  <div className="xr-scroll">
    <table className="xr-table" data-testid="experiment-summary">
      <caption className="xr-visually-hidden">
        Totals per variant, {RANGE_LABELS[report.range].toLowerCase()}
      </caption>
      <thead>
        <tr>
          <th scope="col">Variant</th>
          <th scope="col">Configured split</th>
          <th scope="col">Observed split</th>
          <th scope="col">Exposures</th>
          <th scope="col">Visitors</th>
          <th scope="col">Conversions</th>
          <th scope="col">Conversion rate</th>
          <th scope="col">95% interval</th>
        </tr>
      </thead>
      <tbody>
        {report.variants.map((variant) => (
          <tr key={variant.variant} data-variant={variant.variant}>
            <th scope="row">
              <VariantName report={report} name={variant.variant} />
            </th>
            <td>
              {variant.configuredShare === null
                ? 'not configured'
                : percent(variant.configuredShare)}
            </td>
            <td>
              {variant.observedShare === null ? 'no visitors' : percent(variant.observedShare)}
            </td>
            <td data-testid={`exposures-${variant.variant}`}>{count(variant.exposures)}</td>
            <td data-testid={`visitors-${variant.variant}`}>{count(variant.visitors)}</td>
            <td data-testid={`conversions-${variant.variant}`}>{count(variant.conversions)}</td>
            <td data-testid={`rate-${variant.variant}`}>
              {variant.rate === null ? 'no visitors' : percent(variant.rate)}
            </td>
            <td>
              {variant.rateInterval === null
                ? 'no visitors'
                : `${percent(variant.rateInterval.low)} to ${percent(variant.rateInterval.high)}`}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  </div>
)

/** The numbers of one chart as a table: a row per day, a column per variant, and the totals. */
const DailyTable = ({
  report,
  measure,
  caption,
}: {
  report: ExperimentReport
  measure: 'exposures' | 'conversions'
  caption: string
}) => (
  <div className="xr-scroll xr-scroll--days" tabIndex={0} role="region" aria-label={caption}>
    <table className="xr-table" data-testid={`daily-${measure}`}>
      <caption className="xr-visually-hidden">{caption}</caption>
      <thead>
        <tr>
          <th scope="col">Day (UTC)</th>
          {report.series.map((line) => (
            <th key={line.variant} scope="col">
              <VariantName report={report} name={line.variant} short />
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {report.days.map((day, i) => (
          <tr key={day}>
            <th scope="row">
              {dayLabel(day)}
              {i === report.days.length - 1 && ' (today so far)'}
            </th>
            {report.series.map((line) => (
              <td key={line.variant}>{count(line[measure][i])}</td>
            ))}
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr>
          <th scope="row">Total</th>
          {report.series.map((line) => (
            <td key={line.variant} data-testid={`daily-${measure}-total-${line.variant}`}>
              {count(line[measure].reduce((sum, value) => sum + value, 0))}
            </td>
          ))}
        </tr>
      </tfoot>
    </table>
  </div>
)

const Findings = ({ report }: { report: ExperimentReport }) => {
  const inSplit = report.variants.filter((variant) => variant.configuredShare !== null)
  const observed = inSplit.map((variant) => percent(variant.observedShare ?? 0)).join(' / ')
  const configured = inSplit.map((variant) => percent(variant.configuredShare ?? 0)).join(' / ')
  return (
    <section aria-labelledby="xr-findings">
      <h3 id="xr-findings">What the numbers support</h3>
      {report.comparisons.length === 0 && (
        <p>
          This experiment has fewer than two configured variants, so there is nothing to compare.
        </p>
      )}
      {report.comparisons.map(({ control, treatment, comparison }) => (
        <p key={treatment} data-testid={`comparison-${treatment}`} data-kind={comparison.kind}>
          {comparisonSentence(control, treatment, comparison)}
        </p>
      ))}
      {report.split.kind === 'mismatch' ? (
        <p className="xr-warning" role="alert" data-testid="split-check" data-kind="mismatch">
          <strong>
            <span aria-hidden="true">⚠ </span>Split mismatch.
          </strong>{' '}
          {splitSentence(report.split, observed, configured)}
        </p>
      ) : (
        report.comparisons.length > 0 && (
          <p data-testid="split-check" data-kind={report.split.kind}>
            {splitSentence(report.split, observed, configured)}
          </p>
        )
      )}
      <p className="xr-muted">
        These are 95% intervals. Of 20 experiments without any real difference, about one still
        shows an interval that excludes zero. The intervals hold for numbers that are read once.
        Looking every day and stopping at the first clear difference finds differences that are not
        there far more often than that.
      </p>
    </section>
  )
}

const Charts = ({ report }: { report: ExperimentReport }) => (
  <div className="xr-charts">
    {(
      [
        ['exposures', 'Exposures per day'],
        ['conversions', 'Conversions per day'],
      ] as const
    ).map(([measure, title]) => (
      <section key={measure} aria-labelledby={`xr-${measure}`} className="xr-panel">
        <h3 id={`xr-${measure}`}>{title}</h3>
        <ul className="xr-legend" aria-label="Variants">
          {report.series.map((line) => (
            <li key={line.variant}>
              <VariantName report={report} name={line.variant} />
            </li>
          ))}
        </ul>
        <div className="xr-scroll">
          <LineChart
            title={title}
            days={report.days}
            series={report.series.map((line) => ({ name: line.variant, values: line[measure] }))}
          />
        </div>
        <p className="xr-muted xr-note">
          The open dots are today so far. Each line ends at yesterday, the last whole day.
        </p>
        <DailyTable report={report} measure={measure} caption={`${title}, per variant`} />
      </section>
    ))}
  </div>
)

const ExperimentDetail = ({ report }: { report: ExperimentReport }) => (
  <section aria-labelledby="xr-experiment" data-testid="experiment-detail">
    <h2 id="xr-experiment">
      <code>{report.experiment}</code>{' '}
      <span className="xr-status">{report.running ? 'running' : 'not running'}</span>
    </h2>
    {report.description && <p className="xr-muted">{report.description}</p>}
    {report.totals.exposures === 0 ? (
      <p className="xr-empty" data-testid="experiment-empty">
        No exposures were recorded for this experiment
        {report.range === 'all' ? '.' : ` in the ${RANGE_LABELS[report.range].toLowerCase()}.`}{' '}
        {report.range !== 'all' && 'Choose “All time” to see older events. '}
        An exposure is recorded when a visitor opens the page the experiment runs on, unless they
        are previewing a variant.
      </p>
    ) : (
      <>
        <SummaryTable report={report} />
        <div className="xr-scroll">
          <IntervalPlot variants={report.variants} />
        </div>
        <Findings report={report} />
        <Charts report={report} />
      </>
    )}
  </section>
)

const HowItIsCounted = ({ demoDataOnly }: { demoDataOnly: boolean }) => (
  <section aria-labelledby="xr-method" className="xr-method">
    <h2 id="xr-method">How this is counted and what is stored</h2>
    <ul>
      <li>
        An exposure is one stored exposure event. The site stores one per visitor and experiment,
        when the visitor first sees a variant, so reloads add nothing.
      </li>
      <li>A visitor is one visitor id, counted in the period in which it first saw the variant.</li>
      <li>
        A conversion is a visitor of the period who clicked the variant’s call to action in that
        period. A visitor converts once, on the day of the first click, however often they click.
      </li>
      <li>The conversion rate is conversions divided by visitors.</li>
      <li>
        Days are UTC days, not days in the studio’s time zone: the database stores times in UTC and
        has no time zone data to convert them with.
      </li>
      <li>
        Two variants are compared once each has {MIN_VISITORS_PER_VARIANT} visitors, of whom at
        least {MIN_VISITORS_PER_OUTCOME} converted and {MIN_VISITORS_PER_OUTCOME} did not. Below
        that the interval on the difference is too wide to say anything.
      </li>
      <li>
        The split is reported as a mismatch when chance would give one that uneven in fewer than{' '}
        {SPLIT_MISMATCH_P_VALUE * 1000} of 1,000 experiments (a chi-square test of the visitors per
        variant against the configured weights).
      </li>
    </ul>
    <p>
      Each event stores the experiment, the variant, whether it is an exposure or a conversion, the
      time, and a visitor id. The visitor id is a random value from a cookie that lasts half a year;
      the event holds no account, name, IP address or browser. This page shows totals only. The
      events themselves are listed under{' '}
      <Link href={`/admin/collections/${EVENTS_SLUG}`}>Experiment events</Link>.
    </p>
    <p data-testid="results-scope">
      {demoDataOnly
        ? 'You are signed in with the read-only demo account, so this page counts the seeded demo events only. Visits to this site are not in these numbers.'
        : 'This page counts every stored event: the demo history the seed generated and the visits to this site since.'}
    </p>
  </section>
)

export const ExperimentResultsView = async ({
  initPageResult,
  params,
  searchParams,
}: AdminViewServerProps) => {
  const { req, permissions, visibleEntities, locale } = initPageResult
  const {
    routes: { admin: adminRoute },
    admin: { routes: adminRoutes },
  } = req.payload.config
  if (!req.user) {
    const login = formatAdminURL({ adminRoute, path: adminRoutes.login })
    redirect(`${login}?redirect=${encodeURIComponent(`${adminRoute}${RESULTS_VIEW_PATH}`)}`)
  }
  const filter = await eventFilterFor(req)
  if (!filter) redirect(formatAdminURL({ adminRoute, path: adminRoutes.unauthorized }))
  const query = (await searchParams) ?? {}
  const range = isRange(first(query.range)) ? (first(query.range) as Range) : DEFAULT_RANGE
  const experiments = await listExperiments(req.payload, { filter })
  const requested = first(query.experiment)
  const selected =
    requested && experiments.includes(requested) ? requested : (experiments[0] ?? null)
  const report = selected
    ? await getExperimentReport(req.payload, selected, { filter, range })
    : null
  const href = (next: { range?: Range; experiment?: string }) => {
    const search = new URLSearchParams({ range: next.range ?? range })
    const experiment = next.experiment ?? selected
    if (experiment && experiments.length > 1) search.set('experiment', experiment)
    return `${adminRoute}${RESULTS_VIEW_PATH}?${search.toString()}`
  }

  return (
    <DefaultTemplate
      i18n={req.i18n}
      locale={locale}
      params={params}
      payload={req.payload}
      permissions={permissions}
      req={req}
      searchParams={query}
      user={req.user || undefined}
      visibleEntities={visibleEntities}
    >
      {/* The breadcrumb in the panel's header; without it the previous page's stays there. */}
      <SetStepNav nav={[{ label: 'Experiment results' }]} />
      <Gutter className="xr">
        <h1>Experiment results</h1>
        <p className="xr-lead">
          Visitors, conversions and conversion rate per variant of each A/B test, with what the
          difference between the variants does and does not show.
        </p>
        <nav className="xr-controls" aria-label="Period">
          {(Object.keys(RANGE_LABELS) as Range[]).map((option) => (
            <Link
              key={option}
              href={href({ range: option })}
              className="xr-pill"
              aria-current={option === range ? 'true' : undefined}
              prefetch={false}
            >
              {RANGE_LABELS[option]}
            </Link>
          ))}
        </nav>
        {experiments.length > 1 && (
          <nav className="xr-controls" aria-label="Experiment">
            {experiments.map((name) => (
              <Link
                key={name}
                href={href({ experiment: name })}
                className="xr-pill"
                aria-current={name === selected ? 'true' : undefined}
                prefetch={false}
              >
                {name}
              </Link>
            ))}
          </nav>
        )}
        {report ? (
          <ExperimentDetail report={report} />
        ) : (
          <p className="xr-empty" data-testid="experiment-empty">
            There is no experiment yet. A feature flag becomes an experiment when it has variants;
            add them under Feature Flags.
          </p>
        )}
        <HowItIsCounted demoDataOnly={filter.demoDataOnly} />
      </Gutter>
    </DefaultTemplate>
  )
}
