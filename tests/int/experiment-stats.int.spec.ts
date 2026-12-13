import { describe, expect, it } from 'vitest'

import {
  checkSplit,
  chiSquarePValue,
  compareVariants,
  differenceInterval,
  MIN_VISITORS_PER_VARIANT,
  relativeLift,
  wilsonInterval,
} from '@/analytics/stats'
import { comparisonText, liftText, mismatchText, percent, splitSentence } from '@/analytics/wording'

/**
 * The statistics of the experiment results view (src/analytics/stats.ts) against values that
 * are published or can be checked by hand, and the sentences built from them
 * (src/analytics/wording.ts). No database is involved.
 */

describe('wilsonInterval', () => {
  it('matches published values', () => {
    // Newcombe (1998), "Two-sided confidence intervals for the single proportion", table I,
    // method 3: 81 of 263 gives 0.2553 to 0.3662.
    const newcombe = wilsonInterval(81, 263)!
    expect(newcombe.low).toBeCloseTo(0.2553, 4)
    expect(newcombe.high).toBeCloseTo(0.3662, 4)
    // 10 of 100, a common worked example: 5.52% to 17.44%.
    const tenth = wilsonInterval(10, 100)!
    expect(tenth.low).toBeCloseTo(0.0552, 4)
    expect(tenth.high).toBeCloseTo(0.1744, 4)
  })

  it('stays inside 0..1 and does not collapse at the extremes', () => {
    // With no conversions the upper end is z² / (n + z²): 3.8415 / 13.8415 for n = 10.
    expect(wilsonInterval(0, 10)).toEqual({ low: 0, high: expect.closeTo(0.2775, 4) })
    expect(wilsonInterval(10, 10)).toEqual({ low: expect.closeTo(0.7225, 4), high: 1 })
    expect(wilsonInterval(1, 1)).toEqual({ low: expect.closeTo(0.2065, 4), high: 1 })
  })

  it('has no interval without visitors', () => {
    expect(wilsonInterval(0, 0)).toBeNull()
  })

  it('narrows as the sample grows', () => {
    const width = (n: number) => {
      const interval = wilsonInterval(n / 10, n)!
      return interval.high - interval.low
    }
    expect(width(1000)).toBeLessThan(width(100))
    expect(width(100_000)).toBeLessThan(0.005)
  })
})

describe('differenceInterval', () => {
  it('matches Newcombe’s published example for the hybrid score method', () => {
    // Newcombe (1998), "Interval estimation for the difference between independent
    // proportions", example (a), method 10: 56/70 against 48/80 gives +0.0524 to +0.3339.
    const interval = differenceInterval(
      { conversions: 48, visitors: 80 },
      { conversions: 56, visitors: 70 },
    )!
    expect(interval.difference).toBeCloseTo(0.2, 10)
    expect(interval.low).toBeCloseTo(0.0524, 4)
    expect(interval.high).toBeCloseTo(0.3339, 4)
  })

  it('is mirrored when the variants swap places', () => {
    const a = { conversions: 30, visitors: 400 }
    const b = { conversions: 45, visitors: 380 }
    const forward = differenceInterval(a, b)!
    const backward = differenceInterval(b, a)!
    expect(backward.low).toBeCloseTo(-forward.high, 12)
    expect(backward.high).toBeCloseTo(-forward.low, 12)
  })

  it('has no interval when a side has no visitors', () => {
    expect(
      differenceInterval({ conversions: 0, visitors: 0 }, { conversions: 1, visitors: 5 }),
    ).toBe(null)
  })
})

describe('compareVariants', () => {
  it('says nothing below the visitor threshold, however large the difference looks', () => {
    // 40 visitors with a rate that doubles: the case a "winner" badge gets wrong.
    const result = compareVariants(
      { conversions: 4, visitors: 20 },
      { conversions: 8, visitors: 20 },
    )
    expect(result).toEqual({ kind: 'insufficient', visitorsNeeded: MIN_VISITORS_PER_VARIANT - 20 })
  })

  it('says nothing when an outcome is nearly absent, even with many visitors', () => {
    expect(
      compareVariants({ conversions: 2, visitors: 500 }, { conversions: 30, visitors: 500 }),
    ).toEqual({ kind: 'insufficient', visitorsNeeded: 0 })
    expect(
      compareVariants({ conversions: 498, visitors: 500 }, { conversions: 400, visitors: 500 }),
    ).toEqual({ kind: 'insufficient', visitorsNeeded: 0 })
  })

  it('reports higher, lower or inconclusive from where the interval lies', () => {
    const control = { conversions: 100, visitors: 1000 }
    const higher = compareVariants(control, { conversions: 150, visitors: 1000 })
    expect(higher).toMatchObject({ kind: 'higher', difference: expect.closeTo(0.05, 10) })
    if (higher.kind !== 'higher') throw new Error('expected higher')
    expect(higher.low).toBeGreaterThan(0)

    const lower = compareVariants(control, { conversions: 60, visitors: 1000 })
    expect(lower).toMatchObject({ kind: 'lower' })
    if (lower.kind !== 'lower') throw new Error('expected lower')
    expect(lower.high).toBeLessThan(0)

    const same = compareVariants(control, { conversions: 110, visitors: 1000 })
    expect(same).toMatchObject({ kind: 'inconclusive' })
    if (same.kind !== 'inconclusive') throw new Error('expected inconclusive')
    expect(same.low).toBeLessThan(0)
    expect(same.high).toBeGreaterThan(0)
  })
})

describe('relativeLift', () => {
  it('matches Katz’s log interval worked out by hand', () => {
    // Control 20 of 200 (10%), treatment 30 of 200 (15%): the ratio is 1.5, so the lift is 0.5.
    // The standard error of its logarithm is sqrt(1/30 - 1/200 + 1/20 - 1/200) = 0.270801, and
    // the interval on the ratio is 1.5 * exp(-/+ 1.959964 * 0.270801) = 0.882236 to 2.550338.
    const lift = relativeLift(
      { conversions: 20, visitors: 200 },
      { conversions: 30, visitors: 200 },
    )!
    expect(lift.lift).toBeCloseTo(0.5, 10)
    expect(lift.low).toBeCloseTo(-0.117764, 5)
    expect(lift.high).toBeCloseTo(1.550338, 5)
  })

  it('is the inverse ratio when the variants swap places', () => {
    const a = { conversions: 91, visitors: 1062 }
    const b = { conversions: 97, visitors: 701 }
    const forward = relativeLift(a, b)!
    const backward = relativeLift(b, a)!
    expect((1 + forward.lift) * (1 + backward.lift)).toBeCloseTo(1, 10)
    expect((1 + forward.low) * (1 + backward.high)).toBeCloseTo(1, 10)
  })

  it('has no value without conversions on either side', () => {
    expect(
      relativeLift({ conversions: 0, visitors: 50 }, { conversions: 5, visitors: 50 }),
    ).toBeNull()
    expect(
      relativeLift({ conversions: 5, visitors: 50 }, { conversions: 0, visitors: 50 }),
    ).toBeNull()
  })
})

describe('chiSquarePValue', () => {
  it('matches the critical values of the chi-square table', () => {
    expect(chiSquarePValue(3.841458820694124, 1)).toBeCloseTo(0.05, 10)
    expect(chiSquarePValue(6.634896601021213, 1)).toBeCloseTo(0.01, 10)
    expect(chiSquarePValue(10.827566170662733, 1)).toBeCloseTo(0.001, 10)
    expect(chiSquarePValue(5.991464547107979, 2)).toBeCloseTo(0.05, 10)
    expect(chiSquarePValue(16.918977604620448, 9)).toBeCloseTo(0.05, 10)
    expect(chiSquarePValue(0, 1)).toBe(1)
  })
})

describe('checkSplit', () => {
  it('accepts a split that matches the weights and one that is off by chance', () => {
    expect(checkSplit([600, 400], [60, 40])).toMatchObject({ kind: 'ok', chiSquare: 0, pValue: 1 })
    // 785 / 540 against 60 / 40: chi-square 0.314, far from a mismatch.
    const seeded = checkSplit([785, 540], [60, 40])
    expect(seeded).toMatchObject({ kind: 'ok', degreesOfFreedom: 1 })
    if (seeded.kind !== 'ok') throw new Error('expected ok')
    expect(seeded.chiSquare).toBeCloseTo(0.3145, 3)
    expect(seeded.pValue).toBeCloseTo(0.575, 2)
  })

  it('reports a mismatch only below one in a thousand', () => {
    // (550 - 600)² / 600 + (450 - 400)² / 400 = 10.42, p = 0.00125: suspicious, not flagged.
    expect(checkSplit([550, 450], [60, 40])).toMatchObject({
      kind: 'ok',
      chiSquare: expect.closeTo(10.4167, 3),
    })
    // 540 / 460 gives 15.0, p = 0.0001.
    expect(checkSplit([540, 460], [60, 40])).toMatchObject({ kind: 'mismatch' })
    // Weights in any unit, and more than two variants.
    expect(checkSplit([500, 300, 200], [0.5, 0.3, 0.2])).toMatchObject({ kind: 'ok' })
    expect(checkSplit([400, 400, 200], [0.5, 0.3, 0.2])).toMatchObject({
      kind: 'mismatch',
      degreesOfFreedom: 2,
    })
  })

  it('does not test a split it cannot judge', () => {
    // The 60/40 split predicts 4 visitors for the second variant: below the minimum of 5.
    expect(checkSplit([7, 3], [60, 40])).toEqual({ kind: 'unchecked' })
    expect(checkSplit([100], [100])).toEqual({ kind: 'unchecked' })
    expect(checkSplit([50, 50], [0, 0])).toEqual({ kind: 'unchecked' })
    expect(checkSplit([50, 50], [60])).toEqual({ kind: 'unchecked' })
  })
})

describe('the sentences', () => {
  it('formats a rate', () => {
    expect(percent(0.12345)).toBe('12.3%')
    expect(percent(0)).toBe('0.0%')
  })

  it('never names a winner and always gives the range', () => {
    expect(comparisonText('a', 'b', { kind: 'insufficient', visitorsNeeded: 58 }, true)).toEqual({
      headline: 'Not enough data yet: 42 of 100 visitors in the smaller variant.',
      detail:
        'The variants are compared once each has 100 visitors, of whom at least 5 converted and 5 did not. Until then the rates say little, however far apart they look.',
      short: 'Not enough data yet: 42 of 100 visitors',
    })
    // Enough visitors, but nearly all of them in one outcome.
    const outcomes = comparisonText('a', 'b', { kind: 'insufficient', visitorsNeeded: 0 }, false)
    expect(outcomes.headline).toBe('Not enough data: too few visitors in one of the two outcomes.')
    expect(outcomes.headline).not.toContain('of 100')

    const higher = { kind: 'higher', difference: 0.05, low: 0.021, high: 0.079 } as const
    expect(comparisonText('a', 'b', higher, true)).toEqual({
      headline: 'Variant b converts 5.0 percentage points better than a.',
      detail: 'The data puts the gain between 2.1 and 7.9 points.',
      short: 'b converts 5.0 points better than a (2.1 to 7.9)',
    })
    const lower = { kind: 'lower', difference: -0.04, low: -0.066, high: -0.014 } as const
    expect(comparisonText('a', 'b', lower, true)).toEqual({
      headline: 'Variant b converts 4.0 percentage points worse than a.',
      detail: 'The data puts the loss between 1.4 and 6.6 points.',
      short: 'b converts 4.0 points worse than a (1.4 to 6.6)',
    })
    const open = { kind: 'inconclusive', difference: 0.028, low: -0.006, high: 0.065 } as const
    expect(comparisonText('a', 'b', open, true)).toEqual({
      headline: 'No difference can be shown yet between b and a.',
      detail:
        'B measured 2.8 points higher, and the data fits anything from 0.6 points lower to 6.5 points higher.',
      short: 'No difference shown yet: b +2.8 points (−0.6 to +6.5)',
    })
    // A stopped experiment gets no more visitors, so nothing is "yet".
    expect(comparisonText('a', 'b', open, false).headline).toBe(
      'No difference can be shown between b and a.',
    )
    for (const comparison of [higher, lower, open]) {
      const text = comparisonText('a', 'b', comparison, true)
      expect(`${text.headline} ${text.detail} ${text.short}`).not.toMatch(/win|significan/i)
    }
  })

  it('words a relative change', () => {
    expect(liftText(0.6149)).toBe('61% more')
    expect(liftText(-0.2)).toBe('20% fewer')
  })

  it('explains the split check instead of printing a p-value', () => {
    const ok = splitSentence(
      { kind: 'ok', chiSquare: 0.31, degreesOfFreedom: 1, pValue: 0.58 },
      '59.2% / 40.8%',
      '60.0% / 40.0%',
    )
    expect(ok).toContain('fits the configured one (60.0% / 40.0%)')
    expect(ok).toContain('in about 58 of 100 experiments')
    expect(
      splitSentence({ kind: 'ok', chiSquare: 9, degreesOfFreedom: 1, pValue: 0.0027 }, 'x', 'y'),
    ).toContain('in about 3 of 1,000 experiments')
    const mismatch = splitSentence(
      { kind: 'mismatch', chiSquare: 15, degreesOfFreedom: 1, pValue: 0.0001 },
      '54.0% / 46.0%',
      '60.0% / 40.0%',
    )
    expect(mismatch).toContain('The flag sends 60.0% / 40.0% of the visitors')
    expect(mismatch).toContain('54.0% / 46.0% were recorded')
    expect(mismatch).toContain('fewer than 1 of 1,000')
    // The view leads with this instead of a comparison.
    expect(mismatchText('54.0% / 46.0%', '60.0% / 40.0%')).toMatchObject({
      headline: 'The split is off, so these rates cannot be compared.',
      detail: mismatch,
    })
    expect(mismatch).not.toMatch(/p\s*[=<]/)
    expect(splitSentence({ kind: 'unchecked' }, '', '')).toContain('too few visitors')
  })
})
