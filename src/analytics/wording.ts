import {
  MIN_VISITORS_PER_OUTCOME,
  MIN_VISITORS_PER_VARIANT,
  type Comparison,
  type SplitCheck,
} from './stats'

/**
 * The sentences the results view prints under the numbers. They are kept apart from the view so
 * they can be tested, and so every place that reports a comparison says the same thing.
 */

/** `0.1234` as `12.3%`. */
export const percent = (fraction: number): string => `${(fraction * 100).toFixed(1)}%`

/** A difference between two rates as percentage points without a sign: `0.031` is `3.1`. */
const points = (fraction: number): string => Math.abs(fraction * 100).toFixed(1)

/** A signed difference in percentage points: `+3.1 points`. */
const signedPoints = (fraction: number): string =>
  `${fraction > 0 ? '+' : fraction < 0 ? '−' : ''}${points(fraction)} points`

/**
 * What can be said about `treatment` against `control`, as one or two sentences. It never names
 * a winner: it gives the range the true difference lies in, or says that there is none to show.
 */
export const comparisonSentence = (
  control: string,
  treatment: string,
  comparison: Comparison,
): string => {
  switch (comparison.kind) {
    case 'insufficient':
      return (
        `Not enough data yet to compare ${treatment} with ${control}. ` +
        `Each variant needs at least ${MIN_VISITORS_PER_VARIANT} visitors, of whom at least ` +
        `${MIN_VISITORS_PER_OUTCOME} converted and ${MIN_VISITORS_PER_OUTCOME} did not.` +
        (comparison.visitorsNeeded > 0
          ? ` The smaller variant is ${comparison.visitorsNeeded} visitors short.`
          : '')
      )
    case 'higher':
      return (
        `${treatment} converts between ${points(comparison.low)} and ${points(comparison.high)} ` +
        `percentage points higher than ${control} (observed: ${signedPoints(comparison.difference)}).`
      )
    case 'lower':
      return (
        `${treatment} converts between ${points(comparison.high)} and ${points(comparison.low)} ` +
        `percentage points lower than ${control} (observed: ${signedPoints(comparison.difference)}).`
      )
    case 'inconclusive':
      return (
        `No difference can be shown between ${treatment} and ${control}. The observed difference ` +
        `is ${signedPoints(comparison.difference)}, and the data fits anything from ` +
        `${points(comparison.low)} points lower to ${points(comparison.high)} points higher.`
      )
  }
}

/** How often chance gives a split this uneven, in words a reader can picture. */
const chance = (pValue: number): string => {
  if (pValue >= 0.995) return 'in nearly every experiment'
  if (pValue >= 0.01) return `in about ${Math.round(pValue * 100)} of 100 experiments`
  return `in about ${Math.max(1, Math.round(pValue * 1000))} of 1,000 experiments`
}

/**
 * What the split check found, with the probability explained instead of printed bare. `observed`
 * and `configured` are the two splits as text (`59.8% / 40.2%`).
 */
export const splitSentence = (split: SplitCheck, observed: string, configured: string): string => {
  switch (split.kind) {
    case 'unchecked':
      return 'There are too few visitors to check the observed split against the configured one.'
    case 'ok':
      return (
        `The observed split (${observed}) fits the configured one (${configured}): with ` +
        `working tracking, chance alone gives a split at least this uneven ${chance(split.pValue)}.`
      )
    case 'mismatch':
      return (
        `The observed split (${observed}) does not fit the configured one (${configured}). ` +
        'Chance alone gives a split this uneven in fewer than 1 of 1,000 experiments, so ' +
        'something else is at work: usually one variant fails to record its visitors, or the ' +
        'weights were changed while the experiment ran. Do not read the conversion rates ' +
        'until that is explained.'
      )
  }
}
