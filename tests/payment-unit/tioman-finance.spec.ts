import { test, expect } from '@playwright/test'
import { parseTiomanCash } from '../../src/lib/tioman-finance'

test('a transfer allocates the exact positive MYR total once per participant', () => {
  const allocations = [
    { participantId: 'a', amount: '850.00' },
    { participantId: 'b', amount: '850' },
  ]
  expect(parseTiomanCash('1700', allocations)).toEqual({
    totalMinor: 170000,
    allocations: [
      { participantId: 'a', amountMinor: 85000 },
      { participantId: 'b', amountMinor: 85000 },
    ],
  })
  for (const total of ['0', '-1', '1699.99', '1700.001', '21474836.48'])
    expect(() => parseTiomanCash(total, allocations)).toThrow()
  expect(() => parseTiomanCash('1700', [allocations[0], allocations[0]])).toThrow()
})
