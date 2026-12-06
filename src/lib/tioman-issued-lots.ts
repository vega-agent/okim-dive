import { and, eq, inArray, isNull, isNotNull } from 'drizzle-orm'
import type { db } from '@/db'
import {
  customers,
  users,
  pointsLedger as ledger,
  tiomanEntitlements as entitlements,
  tiomanParticipants as participants,
  tiomanActivities as activities,
} from '@/db/schema'
import type { PaymentTransaction } from './payment-queries'

type Reader = NonNullable<typeof db> | PaymentTransaction
type LedgerOrigin = Pick<typeof ledger.$inferSelect, 'id' | 'tiomanEntitlementId'>

/** Accept only the earned lot linked in both directions to this customer's completed participant. */
export async function readIssuedTiomanLots(reader: Reader, rows: LedgerOrigin[]) {
  const lotIds = rows.filter((row) => row.tiomanEntitlementId).map((row) => row.id)
  const sources = lotIds.length
    ? await reader
        .select({
          entitlementId: entitlements.id,
          ledgerId: ledger.id,
          kind: activities.kind,
        })
        .from(ledger)
        .innerJoin(customers, and(eq(customers.id, ledger.customerId), isNull(customers.mergedInto)))
        .innerJoin(users, and(eq(users.id, customers.userId), isNotNull(users.emailVerified)))
        .innerJoin(
          entitlements,
          and(
            eq(entitlements.id, ledger.tiomanEntitlementId),
            eq(entitlements.issuedLedgerId, ledger.id),
            eq(entitlements.issuedCustomerId, ledger.customerId),
          ),
        )
        .innerJoin(
          participants,
          and(
            eq(participants.id, entitlements.participantId),
            eq(participants.attendanceState, 'completed'),
            eq(participants.completedAt, entitlements.completedAt),
          ),
        )
        .innerJoin(activities, eq(activities.id, participants.activityId))
        .where(and(eq(ledger.type, 'earned'), inArray(ledger.id, lotIds)))
    : []
  return {
    entitlementIds: new Set(sources.map((row) => row.entitlementId)),
    kindByLot: new Map(sources.map((row) => [row.ledgerId, row.kind])),
  }
}
