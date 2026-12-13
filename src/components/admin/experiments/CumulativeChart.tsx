import type { CumulativePoint } from '@/analytics/results'
import { MIN_VISITORS_PER_VARIANT } from '@/analytics/stats'
import { percent } from '@/analytics/wording'

import {
  CHART_WIDTH,
  DAY_LABEL_WIDTH,
  dayLabel,
  labelledDays,
  rateAxis,
  spreadLabels,
  type ChartSize,
} from './chart'
import { seriesStyle } from './series'

/**
 * The conversion rate of each variant as it stood at the end of every day, with its 95% interval
 * as a band around the line. It is the picture of why an experiment has to wait: the bands start
 * wide, narrow as visitors come in, and move apart only when the variants really differ.
 *
 * Each line has its own colour and dash pattern and ends in a dot with the variant's name and
 * its rate, which is the rate in the totals. The y axis starts at zero.
 *
 * The first days decide nothing and would decide the scale: one conversion among three visitors
 * has an interval that reaches past 70%. So the axis is fitted to the bands from the day every
 * variant has `SETTLED_VISITORS` visitors, and what is wider than that is cut off at the top of
 * the plot. `cumulativeAxis` reports whether anything was cut, so the page can say so.
 */

const HEIGHT: Record<ChartSize, number> = { wide: 380, narrow: 280 }

/**
 * Visitors a variant needs before its band takes part in fitting the y axis: the number the
 * page asks for before it compares two variants, so the axis shows whole what a comparison
 * rests on.
 */
const SETTLED_VISITORS = MIN_VISITORS_PER_VARIANT

export interface CumulativeLine {
  name: string
  /** One point per day; a variant without visitors yet has points without a rate. */
  points: CumulativePoint[]
}

/**
 * The top of the rate axis and the distance between its gridlines, and whether a band reaches
 * above that top. The top is the highest upper band limit from the first day on which every
 * variant that ends with visitors has `SETTLED_VISITORS` of them; when that day never comes, the
 * last day is used, so a young experiment shows its bands whole at their final width.
 */
export const cumulativeAxis = (
  lines: CumulativeLine[],
): { top: number; step: number; cutOff: boolean } => {
  const withData = lines.filter((line) => (line.points.at(-1)?.visitors ?? 0) > 0)
  const days = withData[0]?.points.length ?? 0
  let from = Math.max(0, days - 1)
  for (let i = 0; i < days; i++) {
    if (withData.every((line) => line.points[i].visitors >= SETTLED_VISITORS)) {
      from = i
      break
    }
  }
  const highs = withData.flatMap((line) =>
    line.points.slice(from).map((point) => point.interval?.high ?? 0),
  )
  const { top, step } = rateAxis(Math.max(0.01, ...highs))
  const cutOff = withData.some((line) =>
    line.points.some((point) => (point.interval?.high ?? 0) > top + 1e-9),
  )
  return { top, step, cutOff }
}

export interface CumulativeChartProps {
  /** `YYYY-MM-DD` per point, oldest first. */
  days: string[]
  /** Whether the last of `days` is the current day. */
  lastDayIsToday: boolean
  /** One line per variant, in the experiment's variant order. */
  lines: CumulativeLine[]
  size: ChartSize
}

export const CumulativeChart = ({ days, lastDayIsToday, lines, size }: CumulativeChartProps) => {
  const width = CHART_WIDTH[size]
  const height = HEIGHT[size]
  const plot = { left: 44, right: width - 72, top: 12, bottom: height - 34 }
  const { top, step } = cumulativeAxis(lines)
  const x = (i: number) =>
    days.length === 1
      ? (plot.left + plot.right) / 2
      : plot.left + (i * (plot.right - plot.left)) / (days.length - 1)
  const y = (rate: number) => plot.bottom - (rate / top) * (plot.bottom - plot.top)

  const ticks: number[] = []
  for (let rate = 0; rate <= top + 1e-9; rate += step) ticks.push(rate)

  const last = days.length - 1
  const drawn = lines.map((line, position) => {
    const known = line.points
      .map((point, i) => ({ point, i }))
      .filter(({ point }) => point.rate !== null && point.interval !== null)
    return { line, position, known, end: known.at(-1) }
  })
  const ends = spreadLabels(
    drawn.flatMap(({ line, end }) =>
      end ? [{ name: line.name, rate: end.point.rate!, at: y(end.point.rate!) }] : [],
    ),
    plot.bottom,
  )
  const band = days.length > 1 ? (plot.right - plot.left) / (days.length - 1) : 40
  const clip = `xr-cumulative-clip-${size}`

  return (
    <svg
      className="xr-chart"
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label={`Conversion rate so far per variant with its 95% band, from ${dayLabel(days[0])} to ${lastDayIsToday ? 'today' : dayLabel(days[last])}. ${drawn
        .flatMap(({ line, end }) =>
          end
            ? [
                `Variant ${line.name} ends at ${percent(end.point.rate!)}, between ${percent(end.point.interval!.low)} and ${percent(end.point.interval!.high)}.`,
              ]
            : [],
        )
        .join(' ')} The table of daily numbers has the values.`}
    >
      <defs>
        <clipPath id={clip}>
          <rect
            x={plot.left}
            y={plot.top}
            width={plot.right - plot.left + 6}
            height={plot.bottom - plot.top}
          />
        </clipPath>
      </defs>
      {ticks.map((rate) => (
        <g key={rate}>
          <line
            className={rate === 0 ? 'xr-chart__baseline' : 'xr-chart__grid'}
            x1={plot.left}
            x2={plot.right}
            y1={y(rate)}
            y2={y(rate)}
          />
          <text className="xr-chart__tick" x={plot.left - 8} y={y(rate) + 4} textAnchor="end">
            {`${Math.round(rate * 100)}%`}
          </text>
        </g>
      ))}
      {labelledDays(days.length, size === 'wide' ? 7 : 4, Math.ceil(DAY_LABEL_WIDTH / band)).map(
        (i) => (
          <text
            key={days[i]}
            className="xr-chart__tick"
            x={x(i)}
            y={plot.bottom + 18}
            textAnchor="middle"
          >
            {i === last && lastDayIsToday ? 'Today' : dayLabel(days[i])}
          </text>
        ),
      )}

      <g clipPath={`url(#${clip})`}>
        {drawn.map(({ line, position, known }) => {
          if (known.length === 0) return null
          const style = seriesStyle(position)
          // A single day has no width to span, so its band is drawn as a short bar.
          const reach = known.length === 1 ? 10 : 0
          const upper = known.flatMap(({ point, i }) =>
            reach
              ? [
                  `${x(i) - reach},${y(point.interval!.high)}`,
                  `${x(i) + reach},${y(point.interval!.high)}`,
                ]
              : [`${x(i)},${y(point.interval!.high)}`],
          )
          const lower = known
            .flatMap(({ point, i }) =>
              reach
                ? [
                    `${x(i) - reach},${y(point.interval!.low)}`,
                    `${x(i) + reach},${y(point.interval!.low)}`,
                  ]
                : [`${x(i)},${y(point.interval!.low)}`],
            )
            .reverse()
          return (
            <g key={line.name}>
              <polygon
                className="xr-chart__band"
                points={[...upper, ...lower].join(' ')}
                fill={style.colour}
              />
              {known.length > 1 && (
                <polyline
                  className="xr-chart__line"
                  points={known.map(({ point, i }) => `${x(i)},${y(point.rate!)}`).join(' ')}
                  stroke={style.colour}
                  strokeDasharray={style.dash || undefined}
                />
              )}
            </g>
          )
        })}
      </g>
      {drawn.map(({ line, position, end }) =>
        end ? (
          <circle
            key={line.name}
            className="xr-chart__end"
            cx={x(end.i)}
            cy={y(Math.min(end.point.rate!, top))}
            r={4}
            fill={seriesStyle(position).colour}
          />
        ) : null,
      )}
      {ends.map((end) => (
        <text key={end.name} className="xr-chart__end-label" x={plot.right + 10} y={end.at + 4}>
          {end.name}
          <tspan className="xr-chart__end-value" dx="5">
            {percent(end.rate)}
          </tspan>
        </text>
      ))}

      {days.map((day, i) => (
        <rect
          key={day}
          className="xr-chart__day"
          x={x(i) - band / 2}
          y={plot.top}
          width={band}
          height={plot.bottom - plot.top}
        >
          <title>
            {`${dayLabel(day)}: ${lines
              .map(({ name, points }) => {
                const point = points[i]
                return point.rate === null || point.interval === null
                  ? `${name} no visitors yet`
                  : `${name} ${percent(point.rate)} (${percent(point.interval.low)} to ${percent(point.interval.high)}) of ${point.visitors} visitors`
              })
              .join('; ')}`}
          </title>
        </rect>
      ))}
    </svg>
  )
}
