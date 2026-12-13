import { DefaultTemplate } from '@payloadcms/next/templates'
import { Gutter, SetStepNav } from '@payloadcms/ui'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import type { AdminViewServerProps } from 'payload'
import { formatAdminURL } from 'payload/shared'

import {
  DEFAULT_RANGE,
  eventFilterFor,
  getExperimentOverview,
  getExperimentReport,
  isRange,
  type ExperimentReport,
  type ExperimentSummary,
  type Range,
  type VariantReport,
} from '@/analytics/results'
import {
  MIN_VISITORS_PER_OUTCOME,
  MIN_VISITORS_PER_VARIANT,
  SPLIT_MISMATCH_P_VALUE,
} from '@/analytics/stats'
import {
  comparisonText,
  liftText,
  percent,
  splitSentence,
  splitText,
  verdictText,
} from '@/analytics/wording'
import { DEMO_HISTORY_TAG, EVENTS_SLUG, RESULTS_VIEW_PATH } from '@/lib/experiments'

import { dayLabel, Responsive } from './chart'
import { cumulativeAxis, CumulativeChart } from './CumulativeChart'
import { IntervalGlyph, IntervalPlot } from './IntervalPlot'
import { LineChart } from './LineChart'
import { seriesStyle } from './series'

import './results.css'

/**
 * The "Experiment results" page of the admin panel (/admin/experiment-results).
 *
 * At the top is a list of the experiments, each with its state and one line that says what its
 * data supports. Under it stands the selected experiment, and that part leads with the answer: a
 * sentence in plain words, the numbers behind it, and the conversion rate of each variant as it
 * developed day by day with its 95% band. The totals, the traffic per day, the daily numbers
 * and the counting rules follow for whoever wants to check.
 *
 * When the split check fails, the page leads with that warning and compares nothing: rates from
 * broken tracking say nothing about the variants.
 *
 * It renders on the server from `getExperimentOverview` and `getExperimentReport` and shows
 * totals only, no single event. Which events are counted follows the reader's access to the
 * events collection: all for an admin, the seeded demo events for the read-only viewer.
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

const plural = (value: number, noun: string): string =>
  `${count(value)} ${noun}${value === 1 ? '' : 's'}`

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
  summary,
  name,
  short = false,
}: {
  summary: ExperimentSummary
  name: string
  short?: boolean
}) => {
  const position = summary.variants.findIndex((variant) => variant.variant === name)
  const label = summary.variants[position]?.label
  return (
    <span className="xr-variant">
      <Swatch position={position} />
      <strong>{name}</strong>
      {label && !short && <span className="xr-muted">{label}</span>}
    </span>
  )
}

/** "Running for 29 days", "Stopped after 14 days", or what there is to say without events. */
const stateText = (summary: ExperimentSummary): string => {
  if (summary.daysRunning === null) return summary.running ? 'Running' : 'Not running'
  const days = plural(summary.daysRunning, 'day')
  return summary.running ? `Running for ${days}` : `Stopped after ${days}`
}

/** "1,763 visitors so far", or the visitors of a shorter period with the period named. */
const visitorsText = (summary: ExperimentSummary): string => {
  const visitors = plural(summary.totals.visitors, 'visitor')
  if (summary.range !== 'all')
    return `${visitors} in the ${RANGE_LABELS[summary.range].toLowerCase()}`
  return summary.running ? `${visitors} so far` : visitors
}

const isCompared = (summary: ExperimentSummary): boolean =>
  summary.verdict === 'higher' || summary.verdict === 'lower' || summary.verdict === 'inconclusive'

const configuredVariants = (summary: ExperimentSummary): VariantReport[] =>
  summary.variants.filter((variant) => variant.configuredShare !== null)

/**
 * A thin bar divided over the variants by `share`, in each variant's colour. Two of them, one
 * for the configured and one for the recorded split, show a mismatch at a glance.
 */
const SplitBar = ({
  summary,
  share,
}: {
  summary: ExperimentSummary
  share: 'observedShare' | 'configuredShare'
}) => (
  <span className="xr-split" aria-hidden="true">
    {summary.variants.map((variant, position) =>
      variant.configuredShare === null || !variant[share] ? null : (
        <span
          key={variant.variant}
          style={{ flexGrow: variant[share] ?? 0, background: seriesStyle(position).colour }}
        />
      ),
    )}
  </span>
)

/** How far the smaller variant is towards the visitors a comparison needs. */
const VisitorMeter = ({ visitors }: { visitors: number }) => (
  <span className="xr-meter" aria-hidden="true">
    <span style={{ width: `${Math.min(100, (visitors / MIN_VISITORS_PER_VARIANT) * 100)}%` }} />
  </span>
)

/** The small picture next to an experiment's line in the list: what its verdict rests on. */
const VerdictGlyph = ({ summary }: { summary: ExperimentSummary }) => {
  if (summary.verdict === 'mismatch') {
    return (
      <span className="xr-splits">
        <SplitBar summary={summary} share="configuredShare" />
        <SplitBar summary={summary} share="observedShare" />
      </span>
    )
  }
  if (summary.verdict === 'insufficient') {
    return (
      <VisitorMeter
        visitors={Math.min(...configuredVariants(summary).map((variant) => variant.visitors))}
      />
    )
  }
  return isCompared(summary) ? <IntervalGlyph variants={configuredVariants(summary)} /> : null
}

/** The list of experiments at the top of the page. Each entry selects its experiment. */
const Overview = ({
  overview,
  selected,
  href,
}: {
  overview: ExperimentSummary[]
  selected: string | null
  href: (experiment: string) => string
}) => (
  <nav aria-label="Experiments">
    <ul className="xr-cards">
      {overview.map((summary) => (
        <li key={summary.experiment}>
          <Link
            href={href(summary.experiment)}
            className="xr-card"
            aria-current={summary.experiment === selected ? 'true' : undefined}
            data-testid={`experiment-card-${summary.experiment}`}
            data-kind={summary.verdict}
            prefetch={false}
          >
            <span className="xr-card__name">{summary.experiment}</span>
            <span className="xr-card__state">
              {stateText(summary)} · {plural(summary.totals.visitors, 'visitor')}
            </span>
            <span className="xr-card__glyph">
              <VerdictGlyph summary={summary} />
            </span>
            <span className="xr-card__verdict">
              {summary.verdict === 'mismatch' && <span aria-hidden="true">⚠ </span>}
              {verdictText(summary).short}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  </nav>
)

/**
 * One variant's numbers under the verdict. The large figure is the one the verdict is about: the
 * conversion rate once the variants are compared, the visitors collected while there are too
 * few, and the share of the traffic when the split is off.
 */
const Tile = ({ report, variant }: { report: ExperimentReport; variant: VariantReport }) => {
  const rate =
    variant.rate === null || variant.rateInterval === null
      ? 'no visitors'
      : `${percent(variant.rate)} (${percent(variant.rateInterval.low)} to ${percent(variant.rateInterval.high)})`
  return (
    <div className="xr-tile" data-testid={`tile-${variant.variant}`}>
      <p className="xr-tile__name">
        <VariantName summary={report} name={variant.variant} />
      </p>
      {report.verdict === 'mismatch' ? (
        <>
          <p className="xr-tile__value">{percent(variant.observedShare ?? 0)}</p>
          <p className="xr-tile__sub">
            of the visitors, configured {percent(variant.configuredShare ?? 0)}
          </p>
          <p className="xr-tile__sub">{plural(variant.visitors, 'visitor')} recorded</p>
        </>
      ) : report.verdict === 'insufficient' ? (
        <>
          <p className="xr-tile__value">
            {count(variant.visitors)}
            <span className="xr-tile__unit"> of {MIN_VISITORS_PER_VARIANT} visitors</span>
          </p>
          <VisitorMeter visitors={variant.visitors} />
          <p className="xr-tile__sub">
            {count(variant.conversions)} converted: {rate}
          </p>
        </>
      ) : (
        <>
          <p className="xr-tile__value">
            {variant.rate === null ? 'no visitors' : percent(variant.rate)}
          </p>
          {variant.rateInterval && (
            <p className="xr-tile__sub">
              {percent(variant.rateInterval.low)} to {percent(variant.rateInterval.high)}
            </p>
          )}
          <p className="xr-tile__sub">
            {count(variant.conversions)} of {plural(variant.visitors, 'visitor')} converted
          </p>
        </>
      )}
    </div>
  )
}

/** The answer: one sentence, the range behind it, and each variant's numbers. */
const VerdictBlock = ({ report }: { report: ExperimentReport }) => {
  const text = verdictText(report)
  const mismatch = report.verdict === 'mismatch'
  const [lead, ...others] = report.comparisons
  return (
    <section
      className={mismatch ? 'xr-verdict xr-verdict--warning' : 'xr-verdict'}
      aria-label="Result"
      data-testid="verdict"
      data-kind={report.verdict}
    >
      <p className="xr-eyebrow">{RANGE_LABELS[report.range]}</p>
      {mismatch ? (
        <div role="alert" data-testid="split-check" data-kind="mismatch">
          <p className="xr-headline" data-testid="verdict-headline">
            <span aria-hidden="true">⚠ </span>
            {text.headline}
          </p>
          <p className="xr-detail">{text.detail}</p>
        </div>
      ) : (
        <div
          data-testid={lead ? `comparison-${lead.treatment}` : undefined}
          data-kind={lead?.comparison.kind}
        >
          <p className="xr-headline" data-testid="verdict-headline">
            {text.headline}
          </p>
          {text.detail && <p className="xr-detail">{text.detail}</p>}
          {lead?.lift && (
            <p className="xr-detail" data-testid="lift">
              Measured per visitor, {lead.treatment} has {liftText(lead.lift.lift)} conversions than{' '}
              {lead.control} (between {liftText(lead.lift.low)} and {liftText(lead.lift.high)}).
            </p>
          )}
        </div>
      )}
      {!mismatch &&
        others.map(({ control, treatment, comparison }) => {
          const other = comparisonText(control, treatment, comparison, report.running)
          return (
            <p key={treatment} data-testid={`comparison-${treatment}`} data-kind={comparison.kind}>
              {other.headline} {other.detail}
            </p>
          )
        })}
      <div className="xr-tiles">
        {report.variants.map((variant) => (
          <Tile key={variant.variant} report={report} variant={variant} />
        ))}
      </div>
      {!mismatch && report.verdict !== 'single' && (
        <Responsive
          render={(size) => <IntervalPlot variants={configuredVariants(report)} size={size} />}
        />
      )}
      {report.running && isCompared(report) && (
        <p className="xr-caution" data-testid="peeking-caution">
          This experiment is still running. Stopping it the first time a difference shows finds
          differences that are not there, so fix the end date in advance.
        </p>
      )}
    </section>
  )
}

const lastDayIsToday = (report: ExperimentReport): boolean => report.days.at(-1) === report.today

/** The conversion rate of each variant as it developed, with its 95% band. */
const RatePanel = ({ report }: { report: ExperimentReport }) => {
  const lines = report.cumulative.map((line) => ({ name: line.variant, points: line.points }))
  return (
    <section aria-labelledby="xr-rate" className="xr-panel">
      <h3 id="xr-rate">Conversion rate so far, day by day</h3>
      <Responsive
        render={(size) => (
          <CumulativeChart
            days={report.days}
            lastDayIsToday={lastDayIsToday(report)}
            lines={lines}
            size={size}
          />
        )}
      />
      <p className="xr-muted xr-note">
        {report.verdict === 'mismatch'
          ? 'These are the rates as recorded. With a split mismatch they do not measure the variants.'
          : 'Each band is the 95% interval of the rate up to that day. It narrows as visitors come in.'}
        {cumulativeAxis(lines).cutOff && ' The widest early bands are cut off at the top.'}
      </p>
    </section>
  )
}

/** New visitors per day and variant: whether traffic arrives, and in the configured shares. */
const TrafficPanel = ({ report }: { report: ExperimentReport }) => (
  <section aria-labelledby="xr-traffic" className="xr-panel">
    <h3 id="xr-traffic">New visitors per day</h3>
    <Responsive
      render={(size) => (
        <LineChart
          title="New visitors per day"
          days={report.days}
          lastDayIsToday={lastDayIsToday(report)}
          series={report.series.map((line) => ({ name: line.variant, values: line.visitors }))}
          size={size}
        />
      )}
    />
    {lastDayIsToday(report) && (
      <p className="xr-muted xr-note">
        The open dots are today so far. Each line ends at yesterday, the last whole day.
      </p>
    )}
  </section>
)

/** The configured split next to the recorded one, and what the split check makes of them. */
const SplitPanel = ({ report }: { report: ExperimentReport }) => {
  const observed = splitText(report, 'observedShare')
  const configured = splitText(report, 'configuredShare')
  return (
    <section aria-labelledby="xr-split" className="xr-panel">
      <h3 id="xr-split">Traffic split</h3>
      <dl className="xr-split-rows">
        <div>
          <dt>Configured</dt>
          <dd>
            <SplitBar summary={report} share="configuredShare" />
            {configured}
          </dd>
        </div>
        <div>
          <dt>Recorded</dt>
          <dd>
            <SplitBar summary={report} share="observedShare" />
            {observed}
          </dd>
        </div>
      </dl>
      {report.verdict !== 'mismatch' && report.comparisons.length > 0 && (
        <p data-testid="split-check" data-kind={report.split.kind}>
          {splitSentence(report.split, observed, configured)}
        </p>
      )}
    </section>
  )
}

const TotalsTable = ({ report }: { report: ExperimentReport }) => (
  <div className="xr-scroll">
    <table className="xr-table" data-testid="experiment-summary">
      <caption className="xr-visually-hidden">
        Totals per variant, {RANGE_LABELS[report.range].toLowerCase()}
      </caption>
      <thead>
        <tr>
          <th scope="col">Variant</th>
          <th scope="col">Visitors</th>
          <th scope="col">Conversions</th>
          <th scope="col">Conversion rate</th>
          <th scope="col">95% interval</th>
          <th scope="col">Exposures</th>
          <th scope="col">Recorded split</th>
          <th scope="col">Configured split</th>
        </tr>
      </thead>
      <tbody>
        {report.variants.map((variant) => (
          <tr key={variant.variant} data-variant={variant.variant}>
            <th scope="row">
              <VariantName summary={report} name={variant.variant} />
            </th>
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
            <td data-testid={`exposures-${variant.variant}`}>{count(variant.exposures)}</td>
            <td>
              {variant.observedShare === null ? 'no visitors' : percent(variant.observedShare)}
            </td>
            <td>
              {variant.configuredShare === null
                ? 'not configured'
                : percent(variant.configuredShare)}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  </div>
)

/**
 * The numbers of both charts as one table: a row per day with each variant's new visitors, its
 * conversions and its rate up to that day. All rows are on the page; the table is closed until
 * the reader asks for it.
 */
const DailyNumbers = ({ report }: { report: ExperimentReport }) => (
  <details className="xr-details">
    <summary>Show the daily numbers</summary>
    <div className="xr-scroll">
      <table className="xr-table" data-testid="daily-numbers">
        <caption className="xr-visually-hidden">
          New visitors, conversions and conversion rate so far, per day and variant
        </caption>
        <thead>
          <tr>
            <th scope="col" rowSpan={2}>
              Day (UTC)
            </th>
            {report.series.map((line) => (
              <th key={line.variant} scope="colgroup" colSpan={3} className="xr-table__group">
                <VariantName summary={report} name={line.variant} short />
              </th>
            ))}
          </tr>
          <tr>
            {report.series.flatMap((line) => [
              <th key={`${line.variant}-visitors`} scope="col" className="xr-table__group">
                New visitors
              </th>,
              <th key={`${line.variant}-conversions`} scope="col">
                Conversions
              </th>,
              <th key={`${line.variant}-rate`} scope="col">
                Rate so far (95% interval)
              </th>,
            ])}
          </tr>
        </thead>
        <tbody>
          {report.days.map((day, i) => (
            <tr key={day}>
              <th scope="row">
                {dayLabel(day)}
                {day === report.today && ' (today so far)'}
              </th>
              {report.series.flatMap((line, position) => {
                const point = report.cumulative[position].points[i]
                return [
                  <td key={`${line.variant}-visitors`} className="xr-table__group">
                    {count(line.visitors[i])}
                  </td>,
                  <td key={`${line.variant}-conversions`}>{count(line.conversions[i])}</td>,
                  <td key={`${line.variant}-rate`}>
                    {point.rate === null || point.interval === null
                      ? 'no visitors yet'
                      : `${percent(point.rate)} (${percent(point.interval.low)} to ${percent(point.interval.high)})`}
                  </td>,
                ]
              })}
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row">Total</th>
            {report.series.flatMap((line, position) => {
              const variant = report.variants[position]
              return [
                <td
                  key={`${line.variant}-visitors`}
                  className="xr-table__group"
                  data-testid={`daily-visitors-total-${line.variant}`}
                >
                  {count(line.visitors.reduce((sum, value) => sum + value, 0))}
                </td>,
                <td
                  key={`${line.variant}-conversions`}
                  data-testid={`daily-conversions-total-${line.variant}`}
                >
                  {count(line.conversions.reduce((sum, value) => sum + value, 0))}
                </td>,
                <td key={`${line.variant}-rate`}>
                  {variant.rate === null ? 'no visitors' : percent(variant.rate)}
                </td>,
              ]
            })}
          </tr>
        </tfoot>
      </table>
    </div>
  </details>
)

const ExperimentDetail = ({ report }: { report: ExperimentReport }) => {
  const mismatch = report.verdict === 'mismatch'
  return (
    <section aria-labelledby="xr-experiment" data-testid="experiment-detail">
      <h2 id="xr-experiment">{report.experiment}</h2>
      <p className="xr-state" data-testid="experiment-state">
        <span className="xr-status">{stateText(report)}</span>
        {report.startedOn && <span>since {dayLabel(report.startedOn)}</span>}
        <span>{visitorsText(report)}</span>
        {report.tags.includes(DEMO_HISTORY_TAG) && (
          <span className="xr-status xr-status--demo" data-testid="demo-history">
            Demo history only
          </span>
        )}
      </p>
      {report.description && <p className="xr-muted xr-description">{report.description}</p>}
      {report.verdict === 'empty' ? (
        <p className="xr-empty" data-testid="experiment-empty">
          {verdictText(report).headline}{' '}
          {report.range !== 'all' && 'Choose “All time” to count every visitor. '}
          An exposure is recorded when a visitor opens the page the experiment runs on, unless they
          are previewing a variant.
        </p>
      ) : (
        <>
          <div className="xr-row">
            <VerdictBlock report={report} />
            {mismatch ? <TrafficPanel report={report} /> : <RatePanel report={report} />}
          </div>
          <TotalsTable report={report} />
          <div className="xr-row">
            <SplitPanel report={report} />
            {mismatch ? <RatePanel report={report} /> : <TrafficPanel report={report} />}
          </div>
          <DailyNumbers report={report} />
        </>
      )}
    </section>
  )
}

const HowItIsCounted = () => (
  <details className="xr-details xr-method">
    <summary>How this is counted and what is stored</summary>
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
      <li>
        The conversion rate is conversions divided by visitors. The rate so far on a day counts the
        visitors and conversions from the start of the period up to that day.
      </li>
      <li>
        Days are UTC days, not days in the studio’s time zone: the database stores times in UTC and
        has no time zone data to convert them with.
      </li>
      <li>
        Every interval is a 95% interval: a Wilson interval for a rate, Newcombe’s interval for the
        difference between two rates, Katz’s interval for the relative change. Of 20 experiments
        without any real difference, about one still shows a difference.
      </li>
      <li>
        The intervals hold for numbers that are read once, at an end date chosen in advance. Looking
        every day and stopping at the first difference finds one far more often than 1 time in 20.
      </li>
      <li>
        Two variants are compared once each has {MIN_VISITORS_PER_VARIANT} visitors, of whom at
        least {MIN_VISITORS_PER_OUTCOME} converted and {MIN_VISITORS_PER_OUTCOME} did not. Below
        that the interval on the difference is too wide to say anything.
      </li>
      <li>
        The split is reported as a mismatch when chance would give one that uneven in fewer than{' '}
        {SPLIT_MISMATCH_P_VALUE * 1000} of 1,000 experiments (a chi-square test of the visitors per
        variant against the configured weights). The page then compares nothing.
      </li>
    </ul>
    <p>
      Each event stores the experiment, the variant, whether it is an exposure or a conversion, the
      time, and a visitor id. The visitor id is a random value from a cookie that lasts half a year;
      the event holds no account, name, IP address or browser. This page shows totals only. The
      events themselves are listed under{' '}
      <Link href={`/admin/collections/${EVENTS_SLUG}`}>Experiment events</Link>.
    </p>
  </details>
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
  const overview = await getExperimentOverview(req.payload, { filter, range })
  const requested = first(query.experiment)
  // Without a choice in the URL the page opens on the first entry of the list.
  const selected =
    overview.find((summary) => summary.experiment === requested)?.experiment ??
    overview[0]?.experiment ??
    null
  const report = selected
    ? await getExperimentReport(req.payload, selected, { filter, range })
    : null
  const href = (next: { range?: Range; experiment?: string }) => {
    const search = new URLSearchParams({ range: next.range ?? range })
    const experiment = next.experiment ?? selected
    if (experiment && overview.length > 1) search.set('experiment', experiment)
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
        <div className="xr-page">
          <div className="xr-top">
            <div>
              <h1>Experiment results</h1>
              <p className="xr-muted" data-testid="results-scope">
                {filter.demoDataOnly
                  ? 'You are signed in with the read-only demo account, so this page counts the seeded demo events only. Visits to this site are not in these numbers.'
                  : 'This page counts every stored event: the demo history the seed generated and the visits to this site since.'}
              </p>
            </div>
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
          </div>
          {overview.length > 1 && (
            <Overview
              overview={overview}
              selected={selected}
              href={(experiment) => href({ experiment })}
            />
          )}
          {report ? (
            <ExperimentDetail report={report} />
          ) : (
            <p className="xr-empty" data-testid="experiment-empty">
              There is no experiment yet. A feature flag becomes an experiment when it has variants;
              add them under Feature Flags.
            </p>
          )}
          <HowItIsCounted />
        </div>
      </Gutter>
    </DefaultTemplate>
  )
}
