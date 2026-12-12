/**
 * How a variant is drawn, wherever it appears on the results page: legend, lines, interval
 * plot and table headers all take its colour and dash pattern from here, by the variant's
 * position in the experiment. A variant keeps its position when the period changes, so it keeps
 * its colour.
 *
 * The colours are CSS variables defined in ./results.css, one set for the light and one for the
 * dark admin theme. The order is fixed: neighbouring colours were checked to stay apart for
 * colour-blind readers, and the dash pattern and the name at the end of each line identify a
 * variant without colour at all. Past the eighth variant everything is drawn in the text
 * colour; such variants are told apart by their labels and in the tables.
 */
const DASHES = ['', '7 4', '2 4', '10 3 2 3', '1 5', '12 4', '4 2', '8 3 2 3 2 3']
const COLOURS = 8

export interface SeriesStyle {
  /** A CSS colour value. */
  colour: string
  /** SVG `stroke-dasharray`; empty for a solid line. */
  dash: string
}

export const seriesStyle = (position: number): SeriesStyle => ({
  colour: position < COLOURS ? `var(--xr-series-${position + 1})` : 'var(--theme-text)',
  dash: DASHES[position % DASHES.length],
})
