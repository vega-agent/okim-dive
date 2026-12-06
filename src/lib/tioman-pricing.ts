import type { CourseTiersMinor } from '@/db/schema'

export type PricingParticipant = {
  id: string
  feeMinor: number
  depositMinor: number
  visitChargesMinor?: number
  netReceivedMinor: number
  depositQualified: boolean
  settledOnce: boolean
  active: boolean
}
export type TiomanRosterChange = { kind: 'join' } | { kind: 'withdraw'; participantId: string; rate: 'keep' | 'tier' }

export function prospectiveTierMinor(tiers: CourseTiersMinor | null, size: number) {
  if (!tiers || !Number.isInteger(size) || size < 1 || size > 4) return null
  return tiers[String(size) as keyof CourseTiersMinor]
}

export function previewTiomanReprice(
  tiers: CourseTiersMinor | null,
  participants: PricingParticipant[],
  change: TiomanRosterChange,
) {
  const roster = participants.filter(
    (p) => p.active && p.depositQualified && (change.kind !== 'withdraw' || p.id !== change.participantId),
  )
  const tier = prospectiveTierMinor(tiers, roster.length)
  return roster.map((person) => {
    let afterFeeMinor = person.feeMinor
    if (tier !== null && !(change.kind === 'withdraw' && change.rate === 'keep')) {
      // An arrival can lower an agreed fee. Only an explicit withdrawal
      // decision can raise it, and a previously settled fee is protected.
      afterFeeMinor = change.kind === 'join' || person.settledOnce ? Math.min(tier, person.feeMinor) : tier
    }
    const total = afterFeeMinor + (person.visitChargesMinor ?? 0)
    return {
      participantId: person.id,
      beforeFeeMinor: person.feeMinor,
      afterFeeMinor,
      beforeDepositMinor: person.depositMinor,
      afterDepositMinor: afterFeeMinor === person.feeMinor ? person.depositMinor : Math.ceil(afterFeeMinor / 2),
      netReceivedMinor: person.netReceivedMinor,
      outstandingMinor: Math.max(0, total - person.netReceivedMinor),
      refundDueMinor: Math.max(0, person.netReceivedMinor - total),
    }
  })
}
