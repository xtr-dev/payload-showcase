import { describe, expect, it } from 'vitest'

import {
  checkSplit,
  chiSquarePValue,
  compareVariants,
  differenceInterval,
  MIN_VISITORS_PER_VARIANT,
  wilsonInterval,
} from '@/analytics/stats'
import { comparisonSentence, percent, splitSentence } from '@/analytics/wording'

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
    expect(comparisonSentence('a', 'b', { kind: 'insufficient', visitorsNeeded: 58 })).toBe(
      'Not enough data yet to compare b with a. Each variant needs at least 100 visitors, of whom at least 5 converted and 5 did not. The smaller variant is 58 visitors short.',
    )
    expect(comparisonSentence('a', 'b', { kind: 'insufficient', visitorsNeeded: 0 })).not.toContain(
      'short',
    )
    expect(
      comparisonSentence('a', 'b', { kind: 'higher', difference: 0.05, low: 0.021, high: 0.079 }),
    ).toBe(
      'b converts between 2.1 and 7.9 percentage points higher than a (observed: +5.0 points).',
    )
    expect(
      comparisonSentence('a', 'b', { kind: 'lower', difference: -0.04, low: -0.066, high: -0.014 }),
    ).toBe('b converts between 1.4 and 6.6 percentage points lower than a (observed: −4.0 points).')
    expect(
      comparisonSentence('a', 'b', {
        kind: 'inconclusive',
        difference: 0.028,
        low: -0.006,
        high: 0.065,
      }),
    ).toBe(
      'No difference can be shown between b and a. The observed difference is +2.8 points, and the data fits anything from 0.6 points lower to 6.5 points higher.',
    )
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
    expect(mismatch).toContain('does not fit')
    expect(mismatch).toContain('fewer than 1 of 1,000')
    expect(mismatch).not.toMatch(/p\s*[=<]/)
    expect(splitSentence({ kind: 'unchecked' }, '', '')).toContain('too few visitors')
  })
})
