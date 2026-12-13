import type { ReactNode } from 'react'

/**
 * What the charts of the results page share: the two sizes each is drawn in, the labels of a
 * time axis and the placing of names at line ends.
 */

/**
 * A chart is drawn twice, for a wide and for a narrow column, and CSS shows the one that fits
 * (`.xr-responsive` in ./results.css). An SVG that is only scaled down keeps its proportions, so
 * on a phone its 12px labels would shrink to 6px; the narrow drawing has its own geometry with
 * fewer axis labels at full size.
 */
export type ChartSize = 'wide' | 'narrow'

export const CHART_WIDTH: Record<ChartSize, number> = { wide: 720, narrow: 360 }

/** Renders a chart in both sizes. The one that does not fit its column is not displayed. */
export const Responsive = ({ render }: { render: (size: ChartSize) => ReactNode }) => (
  <div className="xr-responsive">
    <div className="xr-responsive__wide">{render('wide')}</div>
    <div className="xr-responsive__narrow">{render('narrow')}</div>
  </div>
)

const shortDay = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  day: 'numeric',
  month: 'short',
})

/** `2026-12-15` as `15 Dec`. */
export const dayLabel = (day: string): string => shortDay.format(new Date(`${day}T00:00:00Z`))

/**
 * Which days get a label along the time axis: about `count` of them at equal distances, and
 * always the last day. A day closer than `minGap` days to the last one is left out, so its label
 * does not run into the last label.
 */
export const labelledDays = (days: number, count: number, minGap: number): number[] => {
  const last = days - 1
  const every = Math.max(1, Math.ceil(days / count))
  const picked: number[] = []
  for (let i = 0; i < last; i += every) if (last - i >= minGap) picked.push(i)
  return last >= 0 ? [...picked, last] : picked
}

/** Width a date label needs along the time axis, in the units of a chart's viewBox. */
export const DAY_LABEL_WIDTH = 52

/**
 * The top of an axis of rates (0..1) and the distance between its gridlines, for rates up to
 * `max`: the smallest round step that needs at most five gridlines above zero.
 */
export const rateAxis = (max: number): { top: number; step: number } => {
  const step =
    [0.01, 0.02, 0.05, 0.1, 0.2, 0.25].find((candidate) => max / candidate <= 5 + 1e-9) ?? 0.5
  return { top: Math.min(1, Math.max(step, Math.ceil(max / step - 1e-9) * step)), step }
}

/**
 * Moves the names at the line ends apart where two lines end close together, keeping their
 * order and keeping them above `bottom`. `at` is the vertical position of each line's end.
 */
export const spreadLabels = <Label extends { at: number }>(
  labels: Label[],
  bottom: number,
  gap = 15,
): Label[] => {
  const placed = labels.map((label) => ({ ...label })).sort((a, b) => a.at - b.at)
  for (let i = 1; i < placed.length; i++) {
    if (placed[i].at - placed[i - 1].at < gap) placed[i].at = placed[i - 1].at + gap
  }
  const overflow = (placed.at(-1)?.at ?? 0) - bottom
  if (overflow > 0) for (const label of placed) label.at -= overflow
  return placed
}
