import { awardExpiry } from '../../src/lib/points-validity'
import { expect, test } from '@playwright/test'
import { calculateTiomanAward } from '../../src/lib/tioman-reward-rule'

const policy = { version: 'fixture-v1', expiryMonths: 12, open_water: 800, advanced_open_water: 1200, fun_dive: true }
const sources = [
  {
    allocationId: 'a',
    transferId: 'sponsor',
    currency: 'MYR',
    rateToMyr: '1',
    paidMinor: 10075,
    refundedMinor: 0,
    netMinor: 10075,
  },
  {
    allocationId: 'b',
    transferId: 'return',
    currency: 'MYR',
    rateToMyr: '1',
    paidMinor: 5075,
    refundedMinor: 0,
    netMinor: 5075,
  },
]

test('course fixtures award the individual a fixed quantity independent of sponsor and return charges', () => {
  expect(calculateTiomanAward(policy, 'open_water', sources)?.awardPoints).toBe(800)
  expect(calculateTiomanAward(policy, 'advanced_open_water', sources)?.awardPoints).toBe(1200)
  expect(calculateTiomanAward({ ...policy, open_water: null }, 'open_water', sources)).toBeNull()
  expect(calculateTiomanAward({}, 'open_water', sources)).toBeNull()
})

test('fun dives floor each net source and retain the rate and allocation evidence', () => {
  const award = calculateTiomanAward(policy, 'fun_dive', sources)
  expect(award?.awardPoints).toBe(150)
  expect(award?.basis).toEqual(sources.map((s, i) => ({ ...s, points: [100, 50][i] })))
  const refunded = [{ ...sources[0], refundedMinor: 1000, netMinor: 9075 }, sources[1]]
  expect(calculateTiomanAward(policy, 'fun_dive', refunded)?.awardPoints).toBe(140)
})

test('RM3 per point floors each Tioman payment independently and leaves Welcome Points fixed', () => {
  const pointsRules = { earnRmPerPoint: 3 }
  for (const kind of ['fun_dive', 'refresher', 'other_course'] as const) {
    const award = calculateTiomanAward(policy, kind, sources, pointsRules)
    expect(award?.awardPoints).toBe(49)
    expect(award?.basis.map(s => s.points)).toEqual([33, 16])
    expect(award?.ruleSnapshot).toMatchObject({ method: 'floor_per_allocation', earnRmPerPoint: 3 })
  }
  expect(calculateTiomanAward(policy, 'open_water', sources, pointsRules)?.awardPoints).toBe(800)
  expect(calculateTiomanAward(policy, 'advanced_open_water', sources, pointsRules)?.awardPoints).toBe(1200)
})

for (const kind of ['refresher', 'other_course'] as const) {
  test(`${kind} earns net spending points under the active Tioman spending rule`, () => {
    const award = calculateTiomanAward(policy, kind, sources)
    expect(award?.awardPoints).toBe(150)
    expect(award?.ruleSnapshot).toMatchObject({ method: 'floor_per_allocation', activityKind: kind })
    expect(calculateTiomanAward({ ...policy, fun_dive: false }, kind, sources)).toBeNull()
    expect(calculateTiomanAward({ open_water: 800, advanced_open_water: 1200 }, kind, sources)).toBeNull()
  })
}

test('validity uses the award category and Malaysia calendar month ends', () => {
  const rules = { welcomeExpiryMonths: 18, expiryMonths: 6 }
  for (const kind of ['open_water', 'advanced_open_water', 'fun_dive', 'refresher', 'other_course'] as const) {
    expect(calculateTiomanAward(policy, kind, sources, rules)?.ruleSnapshot.expiryMonths)
      .toBe(['open_water', 'advanced_open_water'].includes(kind) ? 18 : 6)
  }
  expect(awardExpiry(new Date('2028-01-30T16:15:00Z'), 1).toISOString()).toBe('2028-02-28T16:15:00.000Z')
  expect(awardExpiry(new Date('2028-02-28T16:15:00Z'), 12).toISOString()).toBe('2029-02-27T16:15:00.000Z')
})
