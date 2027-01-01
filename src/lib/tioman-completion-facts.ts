import { currentCash } from './payment-history'
import { and, eq, sql } from 'drizzle-orm'
import {
  tiomanActivities as activities,
  tiomanParticipants as participants,
  tiomanOutcomes as outcomes,
  tiomanAllocations as allocations,
  tiomanReceipts as receipts,
  tiomanRefunds as refunds,
} from '@/db/schema'
import type { CalendarTransaction } from './instructor-availability'
import { tiomanAccountColumns } from './tioman-finance'

export async function readTiomanCompletion(tx: CalendarTransaction, participantId: string) {
  const [fact] = await tx
    .select({
      participantId: participants.id,
      email: participants.email,
      activityKind: activities.kind,
      completedAt: participants.completedAt,
      completedBy: participants.completedBy,
      deliveryState: participants.deliveryState,
      outstanding: tiomanAccountColumns.outstandingMinor,
      refundDue: tiomanAccountColumns.refundDueMinor,
    })
    .from(participants)
    .innerJoin(activities, eq(activities.id, participants.activityId))
    .innerJoin(
      outcomes,
      and(
        eq(outcomes.participantId, participants.id),
        eq(outcomes.outcome, 'complete'),
        eq(outcomes.recordedAt, participants.completedAt),
        eq(outcomes.actorId, participants.completedBy),
      ),
    )
    .where(and(eq(participants.id, participantId), eq(participants.attendanceState, 'completed')))
  if (
    !fact?.completedAt ||
    fact.refundDue ||
    fact.outstanding ||
    !['active', 'reschedule_required', 'partial_delivered'].includes(fact.deliveryState)
  )
    return null
  const cash = await tx
    .select({
      allocationId: allocations.id,
      transferId: allocations.transferId,
      paidMinor: allocations.amountMinor,
      refundedMinor:
        sql<number>`(SELECT coalesce(sum(${refunds.amountMinor}),0) FROM ${refunds} WHERE ${refunds.allocationId}=${allocations.id})`.mapWith(
          Number,
        ),
      currency: sql<string>`${receipts.snapshot}->>'currency'`,
      rateToMyr: sql<string>`${receipts.snapshot}->>'rateToMyr'`,
    })
    .from(allocations)
    .innerJoin(receipts, eq(receipts.transferId, allocations.transferId))
    .where(and(eq(allocations.participantId, participantId), currentCash('tioman', allocations.transferId)))
    .orderBy(allocations.id)
  return {
    participantId,
    email: fact.email,
    activityKind: fact.activityKind,
    completedAt: fact.completedAt,
    completedBy: fact.completedBy,
    allocations: cash.map((line) => ({ ...line, netMinor: line.paidMinor - line.refundedMinor })),
  }
}
