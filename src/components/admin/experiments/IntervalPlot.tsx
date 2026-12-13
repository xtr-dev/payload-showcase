import type { VariantReport } from '@/analytics/results'
import { percent } from '@/analytics/wording'

import { CHART_WIDTH, rateAxis, type ChartSize } from './chart'
import { seriesStyle } from './series'

/**
 * The conversion rate of each variant as a dot with its 95% interval as a bar, on one axis that
 * starts at zero. Two bars that overlap a lot are the picture of "no difference can be shown";
 * two bars that lie apart are the picture of a difference. Variants without visitors have no
 * row. The numbers stand in the tiles above the plot and in the table of totals.
 */

const ROW = 30

/** The rows of the plot: the variants that have a rate, with their position in the experiment. */
const rowsOf = (variants: VariantReport[]) =>
  variants
    .map((variant, position) => ({ variant, position }))
    .filter(({ variant }) => variant.rate !== null && variant.rateInterval !== null)

export const IntervalPlot = ({
  variants,
  size,
}: {
  variants: VariantReport[]
  size: ChartSize
}) => {
  const rows = rowsOf(variants)
  if (rows.length === 0) return null
  const width = size === 'wide' ? 520 : CHART_WIDTH.narrow
  const plot = { left: 28, right: width - 16, top: 6 }
  const { top: end, step } = rateAxis(
    Math.max(...rows.map(({ variant }) => variant.rateInterval!.high)),
  )
  const x = (rate: number) => plot.left + (rate / end) * (plot.right - plot.left)
  const bottom = plot.top + rows.length * ROW
  const ticks: number[] = []
  for (let rate = 0; rate <= end + 1e-9; rate += step) ticks.push(rate)

  return (
    <svg
      className="xr-chart"
      viewBox={`0 0 ${width} ${bottom + 24}`}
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
            y1={plot.top}
            y2={bottom}
          />
          <text className="xr-chart__tick" x={x(rate)} y={bottom + 16} textAnchor="middle">
            {`${Math.round(rate * 100)}%`}
          </text>
        </g>
      ))}
      {rows.map(({ variant, position }, row) => {
        const style = seriesStyle(position)
        const y = plot.top + row * ROW + ROW / 2
        const interval = variant.rateInterval!
        return (
          <g key={variant.variant}>
            <text className="xr-chart__end-label" x={plot.left - 10} y={y + 4} textAnchor="end">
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

/**
 * The interval plot without axis or text, for a line in the list of experiments: enough to see
 * whether the intervals overlap. It is decoration next to the sentence that says the same, so it
 * is hidden from assistive technology.
 */
export const IntervalGlyph = ({ variants }: { variants: VariantReport[] }) => {
  const rows = rowsOf(variants)
  if (rows.length === 0) return null
  const width = 160
  const { top: end } = rateAxis(Math.max(...rows.map(({ variant }) => variant.rateInterval!.high)))
  const x = (rate: number) => 6 + (rate / end) * (width - 12)
  return (
    <svg className="xr-glyph" viewBox={`0 0 ${width} ${rows.length * 12 + 4}`} aria-hidden="true">
      {rows.map(({ variant, position }, row) => {
        const style = seriesStyle(position)
        const y = 8 + row * 12
        return (
          <g key={variant.variant}>
            <line
              className="xr-chart__interval"
              x1={x(variant.rateInterval!.low)}
              x2={x(variant.rateInterval!.high)}
              y1={y}
              y2={y}
              stroke={style.colour}
            />
            <circle
              className="xr-chart__end"
              cx={x(variant.rate!)}
              cy={y}
              r={4}
              fill={style.colour}
            />
          </g>
        )
      })}
    </svg>
  )
}
