import { test, expect } from '@playwright/test'
import { previewTiomanReprice, prospectiveTierMinor } from '../../src/lib/tioman-pricing'

const tiers = { 1: 180000, 2: 170000, 3: 140000, 4: 140000 }
const people = [
  {
    id: 'A',
    feeMinor: 170000,
    depositMinor: 85000,
    netReceivedMinor: 85000,
    depositQualified: true,
    settledOnce: false,
    active: true,
  },
  {
    id: 'B',
    feeMinor: 170000,
    depositMinor: 85000,
    netReceivedMinor: 170000,
    depositQualified: true,
    settledOnce: true,
    active: true,
  },
  {
    id: 'C',
    feeMinor: 140000,
    depositMinor: 70000,
    netReceivedMinor: 70000,
    depositQualified: true,
    settledOnce: false,
    active: true,
  },
]
test('the third verified deposit reprices each qualified diver and leaves actual cash intact', () => {
  const preview = previewTiomanReprice(tiers, people, { kind: 'join' })
  expect(preview.map((p) => [p.afterFeeMinor, p.outstandingMinor, p.refundDueMinor])).toEqual([
    [140000, 55000, 0],
    [140000, 0, 30000],
    [140000, 70000, 0],
  ])
  expect(prospectiveTierMinor(tiers, 4)).toBe(140000)
  expect(prospectiveTierMinor(tiers, 5)).toBeNull()
  expect(prospectiveTierMinor(null, 2)).toBeNull()
})

test('a late third deposit cannot change two completed fees or create new refunds', () => {
  const group = people.map((p,i) => i === 2 ? p : {
    ...p, attendanceState:'completed', settledOnce:true, netReceivedMinor:170000,
  })
  expect(previewTiomanReprice(tiers,group,{kind:'join'}).map(p=>[p.afterFeeMinor,p.refundDueMinor]))
    .toEqual([[170000,0],[170000,0],[140000,0]])
})
test('withdrawal previews both smaller-group choices and preserves a previously settled fee', () => {
  const repriced = people.map((p) => ({ ...p, feeMinor: 140000, depositMinor: 70000 }))
  const released = { kind: 'withdraw' as const, participantId: 'C' }
  expect(previewTiomanReprice(tiers, repriced, { ...released, rate: 'tier' }).map((p) => p.afterFeeMinor)).toEqual([
    170000, 140000,
  ])
  expect(previewTiomanReprice(tiers, repriced, { ...released, rate: 'keep' }).map((p) => p.afterFeeMinor)).toEqual([
    140000, 140000,
  ])
})

test('withdrawing an unpaid diver does not preview a tier change the server will skip', () => {
  const unpaid = { ...people[1], depositQualified: false, netReceivedMinor: 0, settledOnce: false }
  for (const rate of ['tier', 'keep'] as const) {
    expect(previewTiomanReprice(tiers, [people[0], unpaid], { kind: 'withdraw', participantId:'B', rate })).toEqual([])
  }
})

test('the class tier applies only to the course fee when a diver has a charged lesson', () => {
  const diver = { ...people[1], visitChargesMinor: 15000 }
  const preview = previewTiomanReprice(tiers, [people[0], diver, people[2]], { kind: 'join' })
  expect(preview[1].afterFeeMinor).toBe(140000)
  expect(preview[1].refundDueMinor).toBe(15000)
})
