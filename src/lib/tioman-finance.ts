import { currentCash } from './payment-history'
import { eq, sql } from 'drizzle-orm'
import { tiomanParticipants as diver, tiomanAllocations as allocation, tiomanRefunds as refund } from '../db/schema'
import type { CalendarTransaction } from './instructor-availability'
import { parseMoneyMinor } from './payment-schedule'

export class InvalidTiomanCash extends Error {
  constructor(readonly field: string) {
    super(field)
  }
}

function positiveMoney(value: unknown, field: string) {
  if (typeof value === 'string') {
    try {
      const amount = parseMoneyMinor(value)
      if (amount > 0 && amount <= 2147483647) return amount
    } catch {
      /* Report the field to the payment form. */
    }
  }
  throw new InvalidTiomanCash(field)
}

export function parseTiomanCash(total: string, rows: unknown) {
  const totalMinor = positiveMoney(total, 'total')
  if (!Array.isArray(rows) || !rows.length || rows.length > 1000) throw new InvalidTiomanCash('allocations')
  const seen = new Set<string>()
  const allocations = rows
    .map((row) => {
      const participantId = row?.participantId
      if (typeof participantId !== 'string' || !participantId.trim() || seen.has(participantId))
        throw new InvalidTiomanCash('allocations')
      seen.add(participantId)
      return {
        participantId,
        amountMinor: positiveMoney(row.amount, 'allocations'),
      }
    })
    .sort((a, b) => a.participantId.localeCompare(b.participantId))
  if (allocations.reduce((sum, row) => sum + row.amountMinor, 0) !== totalMinor)
    throw new InvalidTiomanCash('allocations')
  return { totalMinor, allocations }
}

const gross = sql`(SELECT coalesce(sum(${allocation.amountMinor}),0) FROM ${allocation} WHERE ${allocation.participantId}=${diver.id} AND ${currentCash('tioman', allocation.transferId)})`
const refunded = sql`(SELECT coalesce(sum(${refund.amountMinor}),0) FROM ${refund} JOIN ${allocation} ON ${allocation.id}=${refund.allocationId} WHERE ${allocation.participantId}=${diver.id} AND ${currentCash('tioman', allocation.transferId)})`
const net = sql`(${gross}-${refunded})`
const visitCharges = sql<number>`(SELECT coalesce(sum(v.charge_minor),0) FROM tioman_visits v
  WHERE v.participant_id=tioman_participants.id)`
const baseFee = sql<number>`coalesce(${diver.revisedValueMinor},${diver.priceMinor})`
const effectiveFee = sql<number>`coalesce(${diver.revisedValueMinor},${diver.priceMinor}+${visitCharges})`
// Keep the outer table qualified inside correlated selects. A bare id in the
// subquery would bind to the inner outcome or decision record.
const deliveredDecision = sql`decision.snapshot->>'cause' IN ('partial_delivery','interrupted_course')`
export const classAttendanceRecorded = sql<boolean>`(
  EXISTS (SELECT 1 FROM tioman_outcomes o WHERE o.activity_id=tioman_activities.id
    AND o.outcome IN ('complete','needs_return','no_show'))
  OR EXISTS (SELECT 1 FROM tioman_decisions decision JOIN tioman_participants d ON d.id=decision.participant_id
    WHERE d.activity_id=tioman_activities.id AND ${deliveredDecision})
)`

export const tiomanAccountColumns = {
  // Releasing a calendar date never silently waives its agreed charge. A
  // delivery decision explicitly changes the amount the participant owes.
  freeReplacementDue: sql<boolean>`${diver.deliveryState} = 'reschedule_required' AND
    coalesce((SELECT max(d.version) FROM tioman_decisions d WHERE d.participant_id=tioman_participants.id),0) >
    coalesce((SELECT max(o.version) FROM tioman_outcomes o WHERE o.participant_id=tioman_participants.id AND o.outcome='needs_return'),0)`,
  hasAttended: sql<boolean>`EXISTS (SELECT 1 FROM tioman_outcomes o WHERE o.participant_id=tioman_participants.id
    AND o.attendance_confirmed AND o.outcome IN ('complete','needs_return')) OR
    EXISTS (SELECT 1 FROM tioman_decisions decision WHERE decision.participant_id=tioman_participants.id AND ${deliveredDecision})`,
  attendanceState: diver.attendanceState,
  completedAt: diver.completedAt,
  completedBy: diver.completedBy,
  deliveryState: diver.deliveryState,
  revisedValueMinor: diver.revisedValueMinor,
  originalDepositMinor: sql<number>`coalesce(${diver.initialDepositMinor},${diver.depositMinor})`.mapWith(Number),
  placeSecuredAt: diver.placeSecuredAt,
  depositQualifiedAt: diver.depositQualifiedAt,
  settledOnce: diver.settledOnce,
  feeMinor: effectiveFee.mapWith(Number),
  baseFeeMinor: baseFee.mapWith(Number),
  visitChargesMinor: visitCharges.mapWith(Number),
  depositMinor: diver.depositMinor,
  grossReceivedMinor: sql<number>`${gross}`.mapWith(Number),
  actualRefundsMinor: sql<number>`${refunded}`.mapWith(Number),
  netReceivedMinor: sql<number>`${net}`.mapWith(Number),
  outstandingMinor: sql<number>`greatest(0,${effectiveFee}-${net})`.mapWith(Number),
  refundDueMinor: sql<number>`greatest(0,${net}-${effectiveFee})`.mapWith(Number),
}

export async function readTiomanAccount(tx: CalendarTransaction, participantId: string) {
  const [account] = await tx.select(tiomanAccountColumns).from(diver).where(eq(diver.id, participantId))
  return account
}
