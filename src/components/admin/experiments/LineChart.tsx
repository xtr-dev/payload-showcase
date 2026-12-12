import { seriesStyle } from './series'

/**
 * A line chart of counts per day, one line per variant, drawn as plain SVG on the server: the
 * results page needs two of these and no charting library.
 *
 * The y axis starts at zero and has one scale. Each line ends in a dot and the variant's name,
 * and has its own dash pattern, so a line can be identified without its colour. Hovering over a
 * day shows that day's numbers (a native SVG tooltip); the table under the chart has all of them.
 *
 * The last day is the current one and still filling up. Drawing the line down to its count would
 * show a drop at the end of every chart, so the line stops at the last whole day and today's
 * count is an open dot.
 */

const WIDTH = 640
const HEIGHT = 250
const PLOT = { left: 44, right: 596, top: 14, bottom: 202 }

const shortDay = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  day: 'numeric',
  month: 'short',
})

/** `2026-12-15` as `15 Dec`. */
export const dayLabel = (day: string): string => shortDay.format(new Date(`${day}T00:00:00Z`))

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
  /** Names what is counted, for the accessible name: "Exposures per day". */
  title: string
  /** `YYYY-MM-DD` per point, oldest first. The last one is today, which is not over yet. */
  days: string[]
  /** One line per variant, in the experiment's variant order. */
  series: Array<{ name: string; values: number[] }>
}

export const LineChart = ({ title, days, series }: LineChartProps) => {
  const max = Math.max(0, ...series.flatMap((line) => line.values))
  const { top, step } = countAxis(max)
  const x = (i: number) =>
    days.length === 1
      ? (PLOT.left + PLOT.right) / 2
      : PLOT.left + (i * (PLOT.right - PLOT.left)) / (days.length - 1)
  const y = (value: number) => PLOT.bottom - (value / top) * (PLOT.bottom - PLOT.top)

  const ticks: number[] = []
  for (let value = 0; value <= top; value += step) ticks.push(value)

  const today = days.length - 1
  /** The last whole day, where each line ends; today itself when the period is one day long. */
  const lastWhole = Math.max(0, today - 1)

  // About six date labels along the x axis. Today is always labelled, and a date that would
  // touch that label is left out.
  const every = Math.max(1, Math.ceil(days.length / 6))
  const labelled = days.map((_, i) => i).filter((i) => i % every === 0 && today - i >= every / 2)

  // The names at the line ends, moved apart where two lines end close together.
  const ends = series
    .map((line) => ({ name: line.name, at: y(line.values[lastWhole] ?? 0) }))
    .sort((a, b) => a.at - b.at)
  for (let i = 1; i < ends.length; i++) {
    if (ends[i].at - ends[i - 1].at < 15) ends[i].at = ends[i - 1].at + 15
  }
  const overflow = (ends.at(-1)?.at ?? 0) - PLOT.bottom
  if (overflow > 0) for (const end of ends) end.at -= overflow
  const band = days.length > 1 ? (PLOT.right - PLOT.left) / (days.length - 1) : 40

  return (
    <svg
      className="xr-chart"
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      role="img"
      aria-label={`${title}, ${series.map((line) => `variant ${line.name}`).join(' and ')}, from ${dayLabel(days[0])} to today. The table after this chart has the numbers.`}
    >
      {ticks.map((value) => (
        <g key={value}>
          <line
            className={value === 0 ? 'xr-chart__baseline' : 'xr-chart__grid'}
            x1={PLOT.left}
            x2={PLOT.right}
            y1={y(value)}
            y2={y(value)}
          />
          <text className="xr-chart__tick" x={PLOT.left - 8} y={y(value) + 4} textAnchor="end">
            {value}
          </text>
        </g>
      ))}
      {labelled.map((i) => (
        <text
          key={days[i]}
          className="xr-chart__tick"
          x={x(i)}
          y={PLOT.bottom + 18}
          textAnchor="middle"
        >
          {dayLabel(days[i])}
        </text>
      ))}
      <text className="xr-chart__tick" x={x(today)} y={PLOT.bottom + 18} textAnchor="middle">
        Today
      </text>
      <text
        className="xr-chart__axis-title"
        x={(PLOT.left + PLOT.right) / 2}
        y={HEIGHT - 8}
        textAnchor="middle"
      >
        Day (UTC)
      </text>

      {series.map((line, position) => {
        const style = seriesStyle(position)
        return (
          <g key={line.name}>
            {lastWhole > 0 && (
              <polyline
                className="xr-chart__line"
                points={line.values
                  .slice(0, lastWhole + 1)
                  .map((value, i) => `${x(i)},${y(value)}`)
                  .join(' ')}
                stroke={style.colour}
                strokeDasharray={style.dash || undefined}
              />
            )}
            {today > 0 && (
              <circle
                className="xr-chart__end"
                cx={x(lastWhole)}
                cy={y(line.values[lastWhole] ?? 0)}
                r={4}
                fill={style.colour}
              />
            )}
            <circle
              className="xr-chart__today"
              cx={x(today)}
              cy={y(line.values[today] ?? 0)}
              r={4}
              stroke={style.colour}
            />
          </g>
        )
      })}
      {ends.map((end) => (
        <text key={end.name} className="xr-chart__end-label" x={PLOT.right + 10} y={end.at + 4}>
          {end.name}
        </text>
      ))}

      {days.map((day, i) => (
        <rect
          key={day}
          className="xr-chart__day"
          x={x(i) - band / 2}
          y={PLOT.top}
          width={band}
          height={PLOT.bottom - PLOT.top}
        >
          <title>
            {`${dayLabel(day)}: ${series.map((line) => `${line.name} ${line.values[i]}`).join(', ')}`}
          </title>
        </rect>
      ))}
    </svg>
  )
}
