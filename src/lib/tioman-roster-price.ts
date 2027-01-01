import { randomUUID } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { tiomanActivities, tiomanParticipants, tiomanParties, tiomanPriceChanges } from '@/db/schema'
import type { CalendarTransaction } from './instructor-availability'
import { tiomanAccountColumns } from './tioman-finance'
import { previewTiomanReprice } from './tioman-pricing'

type Activity = Pick<typeof tiomanActivities.$inferSelect, 'id' | 'courseTiersMinor'>
type Change = Parameters<typeof previewTiomanReprice>[2]

/** Caller holds the calendar and activity locks throughout preview and commit. */
export async function readTiomanRosterPrice(tx: CalendarTransaction, activity: Activity, change: Change) {
  const roster = await tx
    .select({
      id: tiomanParticipants.id,
      feeMinor: tiomanParticipants.priceMinor,
      depositMinor: tiomanParticipants.depositMinor,
      visitChargesMinor: tiomanAccountColumns.visitChargesMinor,
      netReceivedMinor: tiomanAccountColumns.netReceivedMinor,
      depositQualified: sql<boolean>`${tiomanParticipants.depositQualifiedAt} IS NOT NULL`,
      settledOnce: tiomanParticipants.settledOnce,
      attendanceState: tiomanParticipants.attendanceState,
      active: sql<boolean>`${tiomanParties.holdStatus} <> 'released' AND ${tiomanParticipants.deliveryState} IN ('active','reschedule_required')`,
    })
    .from(tiomanParticipants)
    .innerJoin(tiomanParties, eq(tiomanParties.id, tiomanParticipants.partyId))
    .where(eq(tiomanParticipants.activityId, activity.id))
    .orderBy(tiomanParticipants.id)
  return previewTiomanReprice(activity.courseTiersMinor, roster, change)
}

export async function applyTiomanRosterPrice(
  tx: CalendarTransaction,
  activity: Activity,
  change: Change,
  actorId: string,
) {
  const preview = await readTiomanRosterPrice(tx, activity, change)
  const reason = change.kind === 'join' ? 'verified_group_deposit' : 'group_withdrawal_' + change.rate
  const changes = preview.filter(
    (row) => row.beforeFeeMinor !== row.afterFeeMinor || row.beforeDepositMinor !== row.afterDepositMinor,
  )
  for (const row of changes) {
    await tx
      .update(tiomanParticipants)
      .set({
        initialDepositMinor: sql`coalesce(${tiomanParticipants.initialDepositMinor},${row.beforeDepositMinor})`,
        priceMinor: row.afterFeeMinor,
        depositMinor: row.afterDepositMinor,
        ...(row.outstandingMinor === 0 ? { settledOnce: true } : {}),
      })
      .where(eq(tiomanParticipants.id, row.participantId))
  }
  if (changes.length)
    await tx.insert(tiomanPriceChanges).values(
      changes.map((row) => ({
        id: randomUUID(),
        participantId: row.participantId,
        oldFeeMinor: row.beforeFeeMinor,
        newFeeMinor: row.afterFeeMinor,
        oldDepositMinor: row.beforeDepositMinor,
        newDepositMinor: row.afterDepositMinor,
        reason,
        actorId,
      })),
    )
  return preview
}
