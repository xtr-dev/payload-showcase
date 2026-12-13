import {
  CHART_WIDTH,
  DAY_LABEL_WIDTH,
  dayLabel,
  labelledDays,
  spreadLabels,
  type ChartSize,
} from './chart'
import { seriesStyle } from './series'

/**
 * A line chart of counts per day, one line per variant, drawn as plain SVG on the server. The
 * results page uses it for the new visitors per day: a check that traffic arrives and that the
 * variants get the share they should.
 *
 * The y axis starts at zero and has one scale. Each line ends in a dot and the variant's name,
 * and has its own dash pattern, so a line can be identified without its colour. Hovering over a
 * day shows that day's numbers (a native SVG tooltip); the table of daily numbers has all of
 * them.
 *
 * When the last day is the current one it is still filling up. Drawing the line down to its
 * count would show a drop at the end of every chart, so the line stops at the last whole day and
 * today's count is an open dot.
 */

const HEIGHT = 210

/**
 * The top of the y axis and the distance between its gridlines for counts up to `max`: a step of
 * 1, 2 or 5 times a power of ten that gives at most five gridlines, and never less than 1.
 */
export const countAxis = (max: number): { top: number; step: number } => {
  const target = Math.max(max, 1) / 4
  const magnitude = 10 ** Math.floor(Math.log10(target))
  const step = Math.max(
    1,
    [1, 2, 5, 10].map((factor) => factor * magnitude).find((candidate) => candidate >= target) ??
      10 * magnitude,
  )
  return { top: Math.max(step, Math.ceil(max / step) * step), step }
}

export interface LineChartProps {
  /** Names what is counted, for the accessible name: "New visitors per day". */
  title: string
  /** `YYYY-MM-DD` per point, oldest first. */
  days: string[]
  /** Whether the last of `days` is the current day, which is not over yet. */
  lastDayIsToday: boolean
  /** One line per variant, in the experiment's variant order. */
  series: Array<{ name: string; values: number[] }>
  size: ChartSize
}

export const LineChart = ({ title, days, lastDayIsToday, series, size }: LineChartProps) => {
  const width = CHART_WIDTH[size]
  const plot = { left: 40, right: width - 30, top: 14, bottom: HEIGHT - 34 }
  const max = Math.max(0, ...series.flatMap((line) => line.values))
  const { top, step } = countAxis(max)
  const x = (i: number) =>
    days.length === 1
      ? (plot.left + plot.right) / 2
      : plot.left + (i * (plot.right - plot.left)) / (days.length - 1)
  const y = (value: number) => plot.bottom - (value / top) * (plot.bottom - plot.top)

  const ticks: number[] = []
  for (let value = 0; value <= top; value += step) ticks.push(value)

  const last = days.length - 1
  /** Where each line ends: the last whole day, or the only day there is. */
  const lineEnd = lastDayIsToday ? Math.max(0, last - 1) : last
  const ends = spreadLabels(
    series.map((line) => ({ name: line.name, at: y(line.values[lineEnd] ?? 0) })),
    plot.bottom,
  )
  const band = days.length > 1 ? (plot.right - plot.left) / (days.length - 1) : 40

  return (
    <svg
      className="xr-chart"
      viewBox={`0 0 ${width} ${HEIGHT}`}
      role="img"
      aria-label={`${title}, ${series.map((line) => `variant ${line.name}`).join(' and ')}, from ${dayLabel(days[0])} to ${lastDayIsToday ? 'today' : dayLabel(days[last])}. The table of daily numbers has the values.`}
    >
      {ticks.map((value) => (
        <g key={value}>
          <line
            className={value === 0 ? 'xr-chart__baseline' : 'xr-chart__grid'}
            x1={plot.left}
            x2={plot.right}
            y1={y(value)}
            y2={y(value)}
          />
          <text className="xr-chart__tick" x={plot.left - 8} y={y(value) + 4} textAnchor="end">
            {value}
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

      {series.map((line, position) => {
        const style = seriesStyle(position)
        return (
          <g key={line.name}>
            {lineEnd > 0 && (
              <polyline
                className="xr-chart__line"
                points={line.values
                  .slice(0, lineEnd + 1)
                  .map((value, i) => `${x(i)},${y(value)}`)
                  .join(' ')}
                stroke={style.colour}
                strokeDasharray={style.dash || undefined}
              />
            )}
            <circle
              className="xr-chart__end"
              cx={x(lineEnd)}
              cy={y(line.values[lineEnd] ?? 0)}
              r={4}
              fill={style.colour}
            />
            {lastDayIsToday && last > 0 && (
              <circle
                className="xr-chart__today"
                cx={x(last)}
                cy={y(line.values[last] ?? 0)}
                r={4}
                stroke={style.colour}
              />
            )}
          </g>
        )
      })}
      {ends.map((end) => (
        <text key={end.name} className="xr-chart__end-label" x={plot.right + 10} y={end.at + 4}>
          {end.name}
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
            {`${dayLabel(day)}: ${series.map((line) => `${line.name} ${line.values[i]}`).join(', ')}`}
          </title>
        </rect>
      ))}
    </svg>
  )
}
