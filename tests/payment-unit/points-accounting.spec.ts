import { expect, test } from '@playwright/test'
import { cashAward, readEarnRmPerPoint, savedEarnRmPerPoint, spendablePoints } from '../../src/lib/points-accounting'

test('completion uses exact conversion before flooring each individual award', () => {
  expect(cashAward(2500, '4.6000')).toEqual({ points: 115, rmAmount: '115.00' })
  expect(cashAward(100, '1.9999')).toEqual({ points: 1, rmAmount: '2.00' })
})

test('RM per earned point divides the exact converted spend before rounding', () => {
  expect(cashAward(10075, '1', 5)).toEqual({ points: 20, rmAmount: '100.75' })
  expect(cashAward(100, '2.4999', 2.5)).toEqual({ points: 0, rmAmount: '2.50' })
  expect(cashAward(100, '2.5000', 2.5)).toEqual({ points: 1, rmAmount: '2.50' })
  expect(cashAward(3, '1', 0.01)).toEqual({ points: 3, rmAmount: '0.03' })
})

test('only the explicit earning setting changes the historical one-RM rule', () => {
  expect(readEarnRmPerPoint()).toBe(1)
  expect(readEarnRmPerPoint({ earnRate: 2, redeemPointsPerRm: 20 })).toBe(1)
  expect(readEarnRmPerPoint({ earnRmPerPoint: 2.50, earnRate: 1 })).toBe(2.5)
  expect(savedEarnRmPerPoint('1.15')).toBe(1.15)
  for (const invalid of ['', '0', '-1', '0.001', 'Infinity', 'garbage'])
    expect(() => savedEarnRmPerPoint(invalid)).toThrow()
})

test('expired and unfinished positive balances cannot finance an overspent points lot', () => {
  const row = {
    sourceLotId: null,
    bookingId: 'completed',
    type: 'earned',
    points: 100,
    expiresAt: new Date('2027-01-01'),
  }
  const ledger = [
    { ...row, id: 'debt' },
    { ...row, id: 'use', type: 'redeemed', points: -100, sourceLotId: 'debt' },
    { ...row, id: 'undo', type: 'reversed', points: -100, sourceLotId: 'debt' },
    { ...row, id: 'available' },
    { ...row, id: 'expired', expiresAt: new Date('2025-01-01') },
    { ...row, id: 'unfinished', bookingId: 'unfinished' },
  ]
  const state = spendablePoints(ledger, new Set(['completed']), new Date('2026-01-01'))
  expect(state.available).toBe(0)
  expect(state.spendable.map((s) => s.lot.id)).toEqual(['available'])
  expect(state.expired.map((s) => s.lot.id)).toEqual(['expired'])
})

test('only issued Tioman and completed overseas lots fund the same balance in expiry order', () => {
  const now = new Date('2026-01-01')
  const lot = {
    type: 'earned',
    points: 800,
    bookingId: null,
    sourceLotId: null,
    expiresAt: new Date('2027-06-01'),
  }
  const ledger = [
    { ...lot, id: 'legacy', points: 100, bookingId: 'completed', expiresAt: new Date('2027-12-01') },
    { ...lot, id: 'graduate', tiomanEntitlementId: 'course' },
    { ...lot, id: 'reversal', type: 'reversed', points: -10, sourceLotId: 'graduate' },
    { ...lot, id: 'expired', tiomanEntitlementId: 'old-course', expiresAt: now },
    { ...lot, id: 'wrong-customer', tiomanEntitlementId: 'unverified' },
    { ...lot, id: 'unlinked' },
  ]
  const completed = new Set(['completed'])
  const issued = new Set(['course', 'old-course'])
  const mixed = spendablePoints(ledger, completed, now, issued)
  expect(mixed.available).toBe(890)
  expect(mixed.spendable.map(({ lot, amount }) => [lot.id, amount])).toEqual([
    ['graduate', 790],
    ['legacy', 100],
  ])
  expect(mixed.expired.map(({ lot }) => lot.id)).toEqual(['expired'])
  expect(spendablePoints(ledger, completed, now).available).toBe(100)
  expect(spendablePoints(ledger, new Set(), now, issued).available).toBe(790)
})

test('a later Tioman reversal uses any already-expired points before creating redemption debt', () => {
  const now = new Date('2026-01-01')
  const expired = {
    id: 'fun',
    type: 'earned',
    points: 100,
    sourceLotId: null,
    bookingId: null,
    tiomanEntitlementId: 'fun-entitlement',
    expiresAt: new Date('2025-12-01'),
  }
  const live = {
    ...expired,
    id: 'course',
    tiomanEntitlementId: 'course-entitlement',
    expiresAt: new Date('2027-01-01'),
  }
  const entry = (type: string, points: number) => ({
    ...expired,
    id: type,
    type,
    points,
    sourceLotId: 'fun',
    tiomanEntitlementId: null,
  })
  const adjust = (spent: number, returned: number, postedExpiry: number) =>
    spendablePoints(
      [
        expired,
        live,
        entry('redeemed', -spent),
        entry('reversed', -returned),
        entry('expired', -postedExpiry),
      ],
      new Set(),
      now,
      new Set(['fun-entitlement', 'course-entitlement']),
    )
  // RM10 returned after all 100 points already expired. No usable points were spent.
  const correctionAfterExpiry = adjust(0, 10, 100)
  expect(correctionAfterExpiry.available).toBe(100)
  expect(correctionAfterExpiry.total).toBe(100)
  // The same refund posted before the expiry write-off gives exactly the same balance.
  const correctionBeforeExpiry = adjust(0, 10, 90)
  expect(correctionBeforeExpiry.available).toBe(100)
  expect(correctionBeforeExpiry.total).toBe(100)
  // Of the 20 points reversed, 10 expired unspent and 10 really were over-redeemed.
  const overdrawn = adjust(90, 20, 10)
  expect(overdrawn.available).toBe(90)
  expect(overdrawn.total).toBe(90)
})

test('an overseas refund cannot consume another award merely because expiry posted first', () => {
  const now = new Date('2026-06-01')
  const old = { id: 'old', type: 'earned', bookingId: 'earlier', sourceLotId: null, points: 100, expiresAt: now }
  const live = { ...old, id: 'live', bookingId: 'later', expiresAt: new Date('2027-01-01') }
  const balance = (spent: number, expired: number, reversed: number) => spendablePoints([
    old, live,
    { ...live, id: 'use', type: 'redeemed', sourceLotId: 'live', points: -20 },
    { ...old, id: 'earlier-use', type: 'redeemed', sourceLotId: 'old', points: -spent },
    { ...old, id: 'expiry', type: 'expired', sourceLotId: 'old', points: -expired },
    { ...old, id: 'refund', type: 'reversed', sourceLotId: 'old', points: -reversed },
  ], new Set(['earlier', 'later']), now)
  expect(balance(0, 100, 10)).toMatchObject({available:80, total:80})
  expect(balance(0, 90, 10)).toMatchObject({available:80, total:80})
  expect(balance(90, 10, 20)).toMatchObject({available:70, total:70})
  expect(balance(90, 0, 20)).toMatchObject({available:70, total:70})
})

test('each restored allocation expires at its own cutoff and never credits the original lot twice', () => {
  const expiry = new Date('2027-01-10T00:00:00Z')
  const award = { id: 'award', type: 'earned', points: 100, bookingId: 'completed', sourceLotId: null, expiresAt: expiry }
  const debit = { ...award, id: 'use', type: 'redeemed', points: -80, bookingId: 'cancelled', sourceLotId: award.id }
  const restored = { ...debit, id: 'return', type: 'restored', points: 80, expiresAt: new Date('2027-02-10T00:00:00Z') }
  const ledger = [award, debit, restored]
  const completed = new Set(['completed'])
  expect(spendablePoints(ledger, completed, new Date(+expiry - 1)).available).toBe(100)
  expect(spendablePoints(ledger, completed, expiry).available).toBe(80)
  expect(spendablePoints(ledger, completed, restored.expiresAt).available).toBe(0)
  expect(spendablePoints(ledger, completed, restored.expiresAt).total).toBe(100)
})
