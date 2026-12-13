import type { ExperimentSummary } from './results'
import {
  MIN_VISITORS_PER_OUTCOME,
  MIN_VISITORS_PER_VARIANT,
  type Comparison,
  type SplitCheck,
} from './stats'

/**
 * The sentences the results view prints. They are kept apart from the view so they can be
 * tested, and so the verdict at the top of an experiment and its line in the list of experiments
 * say the same thing.
 */

/** `0.1234` as `12.3%`. */
export const percent = (fraction: number): string => `${(fraction * 100).toFixed(1)}%`

/** A difference between two rates as percentage points without a sign: `0.031` is `3.1`. */
const points = (fraction: number): string => Math.abs(fraction * 100).toFixed(1)

/** A signed difference in percentage points: `+3.1 points`. */
const signedPoints = (fraction: number): string =>
  `${fraction > 0 ? '+' : fraction < 0 ? '−' : ''}${points(fraction)} points`

/** The words and the few numbers that state a result. */
export interface VerdictText {
  /** One sentence that can stand alone at the top of the page. */
  headline: string
  /** The range behind the headline, or what is missing. Null when the headline says it all. */
  detail: string | null
  /** The headline cut down to a line of a list. */
  short: string
}

/**
 * What can be said about `treatment` against `control`. It never names a winner: it gives the
 * measured difference and the range the true difference lies in, or says that none can be shown.
 * `running` adds "yet" where more visitors may still change the answer.
 */
export const comparisonText = (
  control: string,
  treatment: string,
  comparison: Comparison,
  running: boolean,
): VerdictText => {
  const yet = running ? ' yet' : ''
  switch (comparison.kind) {
    case 'insufficient': {
      const smallest = MIN_VISITORS_PER_VARIANT - comparison.visitorsNeeded
      const need =
        `The variants are compared once each has ${MIN_VISITORS_PER_VARIANT} visitors, of whom ` +
        `at least ${MIN_VISITORS_PER_OUTCOME} converted and ${MIN_VISITORS_PER_OUTCOME} did not.`
      return comparison.visitorsNeeded > 0
        ? {
            headline: `Not enough data${yet}: ${smallest} of ${MIN_VISITORS_PER_VARIANT} visitors in the smaller variant.`,
            detail: `${need} Until then the rates say little, however far apart they look.`,
            short: `Not enough data${yet}: ${smallest} of ${MIN_VISITORS_PER_VARIANT} visitors`,
          }
        : {
            headline: `Not enough data${yet}: too few visitors in one of the two outcomes.`,
            detail: need,
            short: `Not enough data${yet}: too few conversions`,
          }
    }
    case 'higher':
      return {
        headline: `Variant ${treatment} converts ${points(comparison.difference)} percentage points better than ${control}.`,
        detail: `The data puts the gain between ${points(comparison.low)} and ${points(comparison.high)} points.`,
        short: `${treatment} converts ${points(comparison.difference)} points better than ${control} (${points(comparison.low)} to ${points(comparison.high)})`,
      }
    case 'lower':
      return {
        headline: `Variant ${treatment} converts ${points(comparison.difference)} percentage points worse than ${control}.`,
        detail: `The data puts the loss between ${points(comparison.high)} and ${points(comparison.low)} points.`,
        short: `${treatment} converts ${points(comparison.difference)} points worse than ${control} (${points(comparison.high)} to ${points(comparison.low)})`,
      }
    case 'inconclusive': {
      const measured =
        comparison.difference === 0
          ? `${treatment} and ${control} measured the same rate`
          : `${treatment} measured ${points(comparison.difference)} points ${comparison.difference > 0 ? 'higher' : 'lower'}`
      return {
        headline: `No difference can be shown${yet} between ${treatment} and ${control}.`,
        detail: `${capitalise(measured)}, and the data fits anything from ${points(comparison.low)} points lower to ${points(comparison.high)} points higher.`,
        short: `No difference shown${yet}: ${treatment} ${signedPoints(comparison.difference)} (${signedNumber(comparison.low)} to ${signedNumber(comparison.high)})`,
      }
    }
  }
}

const capitalise = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1)

/** A signed difference in percentage points without the unit: `−0.6`. */
const signedNumber = (fraction: number): string =>
  `${fraction > 0 ? '+' : fraction < 0 ? '−' : ''}${points(fraction)}`

/**
 * A relative change as text: `0.61` is `61% more`, `-0.2` is `20% fewer`. For conversions per
 * visitor, which is what the lift of an experiment counts.
 */
export const liftText = (lift: number): string =>
  `${Math.abs(lift * 100).toFixed(0)}% ${lift < 0 ? 'fewer' : 'more'}`

/**
 * What the split check found when the split is off: the headline the view leads with in place
 * of a comparison. `observed` and `configured` are the two splits as text (`61.0% / 39.0%`).
 */
export const mismatchText = (observed: string, configured: string): VerdictText => ({
  headline: 'The split is off, so these rates cannot be compared.',
  detail:
    `The flag sends ${configured} of the visitors to the variants, and ${observed} were ` +
    'recorded. Chance alone gives a split this uneven in fewer than 1 of 1,000 experiments. ' +
    'Usually one variant fails to record its visitors, or the weights were changed while the ' +
    'experiment ran. Find the cause before reading the conversion rates.',
  short: 'Split mismatch: the rates cannot be compared',
})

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
      return 'There are too few visitors to check the recorded split against the configured one.'
    case 'ok':
      return (
        `The recorded split (${observed}) fits the configured one (${configured}). With ` +
        `working tracking, chance alone gives a split at least this uneven ${chance(split.pValue)}.`
      )
    case 'mismatch':
      return mismatchText(observed, configured).detail ?? ''
  }
}

/** The split of an experiment's configured variants as text: `61.0% / 39.0%`. */
export const splitText = (
  summary: ExperimentSummary,
  share: 'observedShare' | 'configuredShare',
): string =>
  summary.variants
    .filter((variant) => variant.configuredShare !== null)
    .map((variant) => percent(variant[share] ?? 0))
    .join(' / ')

/**
 * What the view leads with for an experiment, following `verdict` of the summary: the split
 * warning before any comparison, the comparison of the first treatment otherwise.
 */
export const verdictText = (summary: ExperimentSummary): VerdictText => {
  switch (summary.verdict) {
    case 'empty':
      return {
        headline:
          summary.range === 'all'
            ? 'No visitors have been recorded for this experiment.'
            : `No new visitors in the last ${summary.range} days.`,
        detail: null,
        short: summary.range === 'all' ? 'No visitors yet' : 'No new visitors in this period',
      }
    case 'single':
      return {
        headline: 'This experiment has fewer than two configured variants.',
        detail: 'There is nothing to compare until the flag has a second variant with a weight.',
        short: 'One variant: nothing to compare',
      }
    case 'mismatch':
      return mismatchText(
        splitText(summary, 'observedShare'),
        splitText(summary, 'configuredShare'),
      )
    default: {
      const { control, treatment, comparison } = summary.comparisons[0]
      return comparisonText(control, treatment, comparison, summary.running)
    }
  }
}
