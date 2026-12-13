/**
 * The statistics behind the experiment results view. Pure functions over counts: nothing here
 * knows about Payload, the database or React, so the module can move to a plugin unchanged.
 *
 * All intervals are 95% intervals. Proportions are fractions (0.12), not percentages; the view
 * multiplies by 100 when it prints them.
 */

/** The standard normal quantile for a two-sided 95% interval. */
const Z_95 = 1.959963984540054

/**
 * Fewest visitors a variant needs before the view compares it with another one. With fewer than
 * 100 visitors on each side, the 95% interval on a difference between two conversion rates is
 * wider than 8 percentage points either way even at a 10% rate (and wider at higher rates), so
 * the comparison could only confirm effects far larger than a change of copy produces.
 */
export const MIN_VISITORS_PER_VARIANT = 100

/**
 * Fewest visitors a variant needs in each outcome (converted, not converted) before it is
 * compared. The score intervals used here keep close to their nominal 95% coverage down to
 * about five expected events; below that the interval mostly reflects the method, not the data.
 */
export const MIN_VISITORS_PER_OUTCOME = 5

/**
 * The split check reports a mismatch when a split at least this far from the configured one
 * would happen by chance less often than once in a thousand experiments. The threshold is far
 * stricter than the usual 5% because the check runs every time the page is opened: at 5% a
 * healthy experiment would raise a false alarm on one visit in twenty.
 */
export const SPLIT_MISMATCH_P_VALUE = 0.001

/** Fewest visitors the configured split must predict for each variant before it is checked. */
export const MIN_EXPECTED_PER_VARIANT = 5

/** A closed interval. For a rate both ends are fractions between 0 and 1. */
export interface Interval {
  low: number
  high: number
}

/**
 * The Wilson score interval for a proportion: the range of true conversion rates that are
 * compatible with seeing `successes` conversions among `total` visitors.
 *
 * Unlike the textbook "rate plus or minus two standard errors" interval it never leaves 0..1 and
 * does not collapse to a point at 0 or `total` successes, which is what small experiments
 * produce. Returns null when there are no visitors.
 */
export const wilsonInterval = (successes: number, total: number, z = Z_95): Interval | null => {
  if (total <= 0) return null
  const p = successes / total
  const z2 = z * z
  const denominator = 1 + z2 / total
  const centre = (p + z2 / (2 * total)) / denominator
  const half = (z * Math.sqrt((p * (1 - p)) / total + z2 / (4 * total * total))) / denominator
  // The exact ends are 0 and 1 at the extremes; rounding can leave them a hair off.
  return {
    low: successes === 0 ? 0 : Math.max(0, centre - half),
    high: successes === total ? 1 : Math.min(1, centre + half),
  }
}

/** Conversions and visitors of one variant. */
export interface Sample {
  conversions: number
  visitors: number
}

/**
 * The interval on the difference between two conversion rates, `treatment` minus `control`, by
 * Newcombe's hybrid score method (Newcombe 1998, method 10). It combines the Wilson intervals
 * of the two rates, so it stays inside -1..1 and behaves at small counts the way they do.
 * Returns null when either side has no visitors.
 */
export const differenceInterval = (
  control: Sample,
  treatment: Sample,
  z = Z_95,
): (Interval & { difference: number }) | null => {
  const a = wilsonInterval(control.conversions, control.visitors, z)
  const b = wilsonInterval(treatment.conversions, treatment.visitors, z)
  if (!a || !b) return null
  const pA = control.conversions / control.visitors
  const pB = treatment.conversions / treatment.visitors
  const difference = pB - pA
  return {
    difference,
    low: difference - Math.sqrt((pB - b.low) ** 2 + (a.high - pA) ** 2),
    high: difference + Math.sqrt((b.high - pB) ** 2 + (pA - a.low) ** 2),
  }
}

/**
 * What can be said about two variants:
 *
 * - `insufficient`: one of them is below `MIN_VISITORS_PER_VARIANT` or
 *   `MIN_VISITORS_PER_OUTCOME`, so nothing is compared. `visitorsNeeded` is how many more
 *   visitors the smallest variant needs to reach the first threshold (0 when only the second
 *   one fails).
 * - `higher` / `lower`: the whole interval on the difference lies above / below zero, so the
 *   treatment converts better / worse than the control by between `low` and `high`.
 * - `inconclusive`: the interval includes zero. The data fits a small advantage either way.
 */
export type Comparison =
  | { kind: 'insufficient'; visitorsNeeded: number }
  | ({ kind: 'higher' | 'lower' | 'inconclusive'; difference: number } & Interval)

export const compareVariants = (control: Sample, treatment: Sample): Comparison => {
  const smallest = Math.min(control.visitors, treatment.visitors)
  const fewestOutcomes = Math.min(
    control.conversions,
    control.visitors - control.conversions,
    treatment.conversions,
    treatment.visitors - treatment.conversions,
  )
  const interval = differenceInterval(control, treatment)
  if (
    !interval ||
    smallest < MIN_VISITORS_PER_VARIANT ||
    fewestOutcomes < MIN_VISITORS_PER_OUTCOME
  ) {
    return {
      kind: 'insufficient',
      visitorsNeeded: Math.max(0, MIN_VISITORS_PER_VARIANT - smallest),
    }
  }
  const kind = interval.low > 0 ? 'higher' : interval.high < 0 ? 'lower' : 'inconclusive'
  return { kind, ...interval }
}

/**
 * The relative change in conversion rate, `treatment` over `control` minus one: 0.25 means the
 * treatment converts a quarter more often. The interval is Katz's log interval for a ratio of
 * two proportions (Katz et al. 1978): the logarithm of the ratio is close to normal with
 * variance `1/x1 - 1/n1 + 1/x2 - 1/n2`, where x is conversions and n is visitors.
 *
 * It is a second view of the comparison and not a second test. The view prints it only where
 * `compareVariants` found a difference, and its interval can touch zero when the interval on
 * the difference just clears it, because the two methods approximate differently.
 *
 * Returns null when either side has no conversions, where the ratio or its logarithm does not
 * exist.
 */
export const relativeLift = (
  control: Sample,
  treatment: Sample,
  z = Z_95,
): (Interval & { lift: number }) | null => {
  if (control.conversions <= 0 || treatment.conversions <= 0) return null
  const ratio =
    treatment.conversions / treatment.visitors / (control.conversions / control.visitors)
  const standardError = Math.sqrt(
    1 / treatment.conversions -
      1 / treatment.visitors +
      1 / control.conversions -
      1 / control.visitors,
  )
  return {
    lift: ratio - 1,
    low: ratio * Math.exp(-z * standardError) - 1,
    high: ratio * Math.exp(z * standardError) - 1,
  }
}

/** Natural logarithm of the gamma function (Lanczos approximation, accurate to about 1e-14). */
const logGamma = (x: number): number => {
  const coefficients = [
    76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155,
    0.1208650973866179e-2, -0.5395239384953e-5,
  ]
  let series = 1.000000000190015
  for (let i = 0; i < coefficients.length; i++) series += coefficients[i] / (x + 1 + i)
  const t = x + 5.5
  return -t + (x + 0.5) * Math.log(t) + Math.log((2.5066282746310005 * series) / x)
}

/**
 * The regularised upper incomplete gamma function Q(a, x): a power series below `a + 1`, a
 * continued fraction above it, each where it converges quickly.
 */
const upperGamma = (a: number, x: number): number => {
  if (x <= 0) return 1
  const prefactor = Math.exp(-x + a * Math.log(x) - logGamma(a))
  if (x < a + 1) {
    let term = 1 / a
    let sum = term
    for (let n = 1; n < 500; n++) {
      term *= x / (a + n)
      sum += term
      if (Math.abs(term) < Math.abs(sum) * 1e-15) break
    }
    return 1 - sum * prefactor
  }
  const tiny = 1e-300
  let b = x + 1 - a
  let c = 1 / tiny
  let d = 1 / b
  let h = d
  for (let n = 1; n < 500; n++) {
    const an = -n * (n - a)
    b += 2
    d = an * d + b
    if (Math.abs(d) < tiny) d = tiny
    c = b + an / c
    if (Math.abs(c) < tiny) c = tiny
    d = 1 / d
    const delta = d * c
    h *= delta
    if (Math.abs(delta - 1) < 1e-15) break
  }
  return prefactor * h
}

/**
 * The probability that a chi-square statistic with `degreesOfFreedom` is at least `statistic`
 * when only chance is at work.
 */
export const chiSquarePValue = (statistic: number, degreesOfFreedom: number): number =>
  statistic <= 0 ? 1 : Math.min(1, Math.max(0, upperGamma(degreesOfFreedom / 2, statistic / 2)))

/**
 * The result of comparing the observed split of visitors with the configured weights:
 *
 * - `unchecked`: nothing to compare (fewer than two variants with a weight, or the configured
 *   split predicts fewer than `MIN_EXPECTED_PER_VARIANT` visitors for one of them).
 * - `ok` / `mismatch`: the chi-square goodness-of-fit test ran. `pValue` is how often chance
 *   alone would give a split at least this far from the configured one; `mismatch` means it is
 *   below `SPLIT_MISMATCH_P_VALUE`.
 */
export type SplitCheck =
  | { kind: 'unchecked' }
  | { kind: 'ok' | 'mismatch'; chiSquare: number; degreesOfFreedom: number; pValue: number }

/**
 * Tests for a sample-ratio mismatch: whether the visitors per variant fit the configured
 * weights. `weights` may be in any unit (percent, fractions); only their proportions count. A
 * mismatch almost always means the tracking or the assignment is broken (one variant fails to
 * record, a redirect drops visitors, the weights were changed mid-experiment), and then the
 * conversion rates cannot be trusted either.
 */
export const checkSplit = (observed: number[], weights: number[]): SplitCheck => {
  const total = observed.reduce((sum, count) => sum + count, 0)
  const weightSum = weights.reduce((sum, weight) => sum + weight, 0)
  if (observed.length < 2 || observed.length !== weights.length || weightSum <= 0) {
    return { kind: 'unchecked' }
  }
  const expected = weights.map((weight) => (total * weight) / weightSum)
  if (expected.some((count) => count < MIN_EXPECTED_PER_VARIANT)) return { kind: 'unchecked' }
  const chiSquare = observed.reduce(
    (sum, count, i) => sum + (count - expected[i]) ** 2 / expected[i],
    0,
  )
  const degreesOfFreedom = observed.length - 1
  const pValue = chiSquarePValue(chiSquare, degreesOfFreedom)
  return {
    kind: pValue < SPLIT_MISMATCH_P_VALUE ? 'mismatch' : 'ok',
    chiSquare,
    degreesOfFreedom,
    pValue,
  }
}
