import { expect, test } from '@playwright/test'
import * as points from '../../src/lib/points-accounting'

test('the points preview floors the same fractional cents as settlement and respects the lower final balance', () => {
  expect(points.redemptionDiscountMinor(4, '0.05', '1.5000')).toBe(13)
  expect(points.maximumRedeemablePoints(500, 13, '0.05', '1.5000')).toBe(4)
  expect(points.maximumRedeemablePoints(2, 13, '0.05', '1.5000')).toBe(2)
  expect(points.maximumRedeemablePoints(1, 0, '0.05', '1.5000')).toBe(0)
  expect(points.maximumRedeemablePoints(1, 200, '0.001', '1.0000')).toBe(0)
})

test('redemption uses the points required for one RM, including nonterminating reciprocals', () => {
  const rate = points.readRedemptionRate({ redeemPointsPerRm: 3 })
  expect(points.redemptionDiscountMinor(3, rate, '1')).toBe(100)
  expect(points.redemptionDiscountMinor(6, rate, '2')).toBe(100)
  expect(points.maximumRedeemablePoints(100, 100, rate, '1')).toBe(3)
  expect(points.redemptionDiscountMinor(100, points.readRedemptionRate({ redeemPointsPerRm: 20 }), '1')).toBe(500)
})

test('saving an unchanged legacy rate preserves exact redemption amounts', () => {
  const old = { redeemValue: 0.03 }
  const displayed = points.displayRedemptionPointsPerRm(points.readRedemptionRate(old))
  const same = points.savedRedemptionRate(String(displayed), old)
  expect(points.redemptionDiscountMinor(100, same, '1')).toBe(300)
  expect(points.savedRedemptionRate('20', old)).toEqual({ redeemPointsPerRm: 20 })
  expect(points.displayRedemptionPointsPerRm(points.readRedemptionRate({ redeemValue: 0.05 }))).toBe(20)
  for (const invalid of ['', '0', '-1', 'NaN', 'Infinity'])
    expect(() => points.savedRedemptionRate(invalid, old)).toThrow()
})
