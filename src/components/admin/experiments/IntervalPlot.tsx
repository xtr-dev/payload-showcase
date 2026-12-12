import type { VariantReport } from '@/analytics/results'
import { percent } from '@/analytics/wording'

import { seriesStyle } from './series'

/**
 * The conversion rate of each variant as a dot with its 95% interval as a bar, on one axis that
 * starts at zero. Two bars that overlap a lot are the picture of "no difference can be shown".
 * Variants without visitors have no row. The numbers are in the summary table above the plot.
 */

const WIDTH = 640
const ROW = 34
const PLOT = { left: 44, right: 596, top: 8 }

/** The end of the axis for rates up to `max` (0..1): the next multiple of 5 points, at least 5. */
const axisEnd = (max: number): number => Math.max(0.05, Math.ceil((max * 100) / 5 - 1e-9) * 0.05)

export const IntervalPlot = ({ variants }: { variants: VariantReport[] }) => {
  const rows = variants
    .map((variant, position) => ({ variant, position }))
    .filter(({ variant }) => variant.rate !== null && variant.rateInterval !== null)
  if (rows.length === 0) return null
  const end = axisEnd(Math.max(...rows.map(({ variant }) => variant.rateInterval!.high)))
  const x = (rate: number) => PLOT.left + (rate / end) * (PLOT.right - PLOT.left)
  const bottom = PLOT.top + rows.length * ROW
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((share) => share * end)

  return (
    <svg
      className="xr-chart"
      viewBox={`0 0 ${WIDTH} ${bottom + 44}`}
      role="img"
      aria-label={`Conversion rate per variant with its 95% interval. ${rows
        .map(
          ({ variant }) =>
            `Variant ${variant.variant}: ${percent(variant.rate!)}, between ${percent(variant.rateInterval!.low)} and ${percent(variant.rateInterval!.high)}.`,
        )
        .join(' ')}`}
    >
      {ticks.map((rate) => (
        <g key={rate}>
          <line
            className={rate === 0 ? 'xr-chart__baseline' : 'xr-chart__grid'}
            x1={x(rate)}
            x2={x(rate)}
            y1={PLOT.top}
            y2={bottom}
          />
          <text className="xr-chart__tick" x={x(rate)} y={bottom + 16} textAnchor="middle">
            {`${Number((rate * 100).toFixed(2))}%`}
          </text>
        </g>
      ))}
      <text
        className="xr-chart__axis-title"
        x={(PLOT.left + PLOT.right) / 2}
        y={bottom + 36}
        textAnchor="middle"
      >
        Conversion rate, with 95% interval
      </text>
      {rows.map(({ variant, position }, row) => {
        const style = seriesStyle(position)
        const y = PLOT.top + row * ROW + ROW / 2
        const interval = variant.rateInterval!
        return (
          <g key={variant.variant}>
            <text className="xr-chart__end-label" x={PLOT.left - 10} y={y + 4} textAnchor="end">
              {variant.variant}
            </text>
            <line
              className="xr-chart__interval"
              x1={x(interval.low)}
              x2={x(interval.high)}
              y1={y}
              y2={y}
              stroke={style.colour}
            />
            <circle
              className="xr-chart__end"
              cx={x(variant.rate!)}
              cy={y}
              r={5}
              fill={style.colour}
            />
            <title>
              {`${variant.variant}: ${percent(variant.rate!)} (${percent(interval.low)} to ${percent(interval.high)})`}
            </title>
          </g>
        )
      })}
    </svg>
  )
}
