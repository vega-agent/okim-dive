import { currentCash } from './payment-history'
import { randomUUID } from 'node:crypto'
import { and, eq, isNotNull, isNull, sql } from 'drizzle-orm'
import { tiomanVisits as visit, type TiomanKind } from '@/db/schema'
import { confirmTiomanAssignment } from './tioman-bookings'
import type { CalendarTransaction } from './instructor-availability'
import { parseMoneyMinor } from './payment-schedule'

const pending = (id: string) => and(eq(visit.participantId, id), isNull(visit.deliveredAt), isNull(visit.cancelledAt))

export async function pendingTiomanVisit(tx: CalendarTransaction, participantId: string) {
  const [row] = await tx.select().from(visit).where(pending(participantId)).for('update')
  return row
}

export async function markTiomanVisitDelivered(tx: CalendarTransaction, visitId: string) {
  await tx
    .update(visit)
    .set({ deliveredAt: new Date() })
    .where(and(eq(visit.id, visitId), isNull(visit.cancelledAt), isNull(visit.deliveredAt)))
}

export async function cancelPendingTiomanVisit(tx: CalendarTransaction, participantId: string) {
  await tx.update(visit).set({ cancelledAt: new Date() }).where(pending(participantId))
}

export async function scheduleTiomanVisit(
  tx: CalendarTransaction,
  activity: { id: string; kind: TiomanKind; startDay: string; endDay: string },
  participant: { id: string; freeReplacementDue: boolean },
  form: FormData,
  actor: string,
) {
  const value = (key: string) => String(form.get(key) ?? '').trim()
  const invalid = (field: string) => ({ status: 'invalid', field }) as const
  const startDay = value('startDay'),
    endDay = value('endDay')
  if (await pendingTiomanVisit(tx, participant.id)) return invalid('visit')
  const carry = participant.freeReplacementDue
  if (!carry && activity.kind === 'fun_dive') return invalid('outcome')
  if (!carry && startDay <= activity.endDay) return invalid('dates')
  const [prior] = await tx
    .select({ lastDay: sql<string | null>`max(${visit.endDay})` })
    .from(visit)
    .where(and(eq(visit.participantId, participant.id), isNotNull(visit.deliveredAt)))
  if (prior?.lastDay && startDay <= prior.lastDay) return invalid('dates')
  let chargeMinor: number
  try {
    chargeMinor = parseMoneyMinor(value('charge'))
  } catch {
    return invalid('charge')
  }
  if (chargeMinor > 2147483647 || (carry ? chargeMinor !== 0 : chargeMinor === 0)) return invalid('charge')
  const instructorId = value('instructorId'),
    shop = value('shop')
  if (shop.length > 200) return invalid('shop')
  const checked = await confirmTiomanAssignment(
    tx,
    {
      instructorId,
      shop,
      startDay,
      endDay,
      instructorConfirmed: value('instructorConfirmed') === 'on',
      shopConfirmed: value('shopConfirmed') === 'on',
    },
    actor,
  )
  if (checked.status !== 'ready') return checked
  await tx
    .insert(visit)
    .values({
      id: randomUUID(),
      participantId: participant.id,
      activityId: activity.id,
      instructorId,
      shop,
      startDay,
      endDay,
      chargeMinor,
      scheduledBy: actor,
    })
  return { status: 'ready' } as const
}

// A bank date has day precision. Include transfers received on the local start
// day and count only cash actually returned by that day.
export async function verifyTiomanStartPayment(
  tx: CalendarTransaction,
  participantId: string,
  startDay: string,
  requiredMinor: number,
) {
  const { rows } = await tx.execute<{ settled: boolean }>(sql`
    SELECT coalesce(sum(a.amount_minor - coalesce((
      SELECT sum(f.amount_minor) FROM tioman_refunds f WHERE f.allocation_id=a.id AND f.bank_date <= ${startDay}::date
    ),0)),0) >= ${requiredMinor} AS settled
    FROM tioman_allocations a JOIN tioman_transfers t ON t.id=a.transfer_id
    WHERE a.participant_id=${participantId} AND ${currentCash('tioman', sql`t.id`)} AND t.bank_date <= ${startDay}::date`)
  return rows[0].settled
}
