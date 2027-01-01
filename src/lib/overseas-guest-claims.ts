import { currentCash, paymentOrderId } from './payment-history'
import { and, eq, isNotNull, isNull, sql } from 'drizzle-orm'
import { bookings, customers, overseasGuestClaims as claims, payments, pointsLedger, users } from '@/db/schema'
import type { PaymentTransaction } from './payment-queries'
import { reverseCompletedPoints } from './booking-lifecycle'
import { parseMoneyMinor } from './payment-schedule'
import { confirmedGuestAddress } from './overseas-guest-identity'

// Both the account and its customer record must identify the booking address.
// The immutable first verification survives subsequent magic-link sign-ins.
export async function claimGuestPoints(tx: PaymentTransaction, email: string, userId?: string, bookingId?: string) {
  const pending = await tx.select({ id: bookings.id }).from(bookings)
    .innerJoin(claims, eq(claims.bookingId, bookings.id))
    .where(and(eq(bookings.guestEmail, email), isNull(bookings.customerId), bookingId ? eq(bookings.id, bookingId) : undefined))
    .orderBy(bookings.id)
  if (!pending.length) return false
  const matches = await tx.select({ id: customers.id, verified: users.firstEmailVerifiedAt }).from(customers)
    .innerJoin(users, eq(customers.userId, users.id))
    .where(and(sql`lower(btrim(${customers.email})) = ${email} AND lower(btrim(${users.email})) = ${email}`,
      isNull(customers.mergedInto), isNotNull(users.emailVerified), sql`${users.firstEmailVerifiedAt} <= now()`,
      sql`NOT EXISTS (SELECT 1 FROM users other WHERE other.id <> ${users.id} AND lower(btrim(other.email)) = ${email})`,
      userId ? eq(users.id, userId) : undefined)).limit(2).for('update', { of: customers })
  if (matches.length !== 1 || !matches[0].verified) return false
  const customerId = matches[0].id
  let issued = false
  for (const candidate of pending) {
    const [row] = await tx.select({ booking: bookings, claim: claims }).from(bookings)
      .innerJoin(claims, eq(claims.bookingId, bookings.id))
      .where(and(eq(bookings.id, candidate.id), eq(bookings.guestEmail,email), isNull(bookings.customerId), eq(bookings.status, 'completed'),
        confirmedGuestAddress(sql`${bookings.id}`, sql`${bookings.guestEmail}`),
        sql`${claims.deadline} >= ${matches[0].verified.toISOString()}::timestamptz`)).for('update', { of: bookings })
    if (!row) continue
    const { booking, claim } = row
    await tx.update(bookings).set({ customerId }).where(eq(bookings.id, booking.id))
    await tx.insert(pointsLedger).values({ id: 'EARN-COMPLETE-' + booking.id, operationKey: 'completion:' + booking.id,
      customerId, bookingId: booking.id, type: 'earned', points: claim.points, rmAmount: claim.rmAmount,
      expiresAt: claim.expiresAt, createdAt: booking.completedAt!, ruleSnapshot: claim.ruleSnapshot })
    // Corrections between completion and verification use the same per-source reversal as later refunds.
    const cash = await tx.select().from(payments).where(and(eq(payments.bookingId, booking.id), currentCash('overseas', payments.id)))
      .orderBy(payments.verifiedAt, paymentOrderId, payments.id)
    const refunded = new Map<string, number>()
    for (const refund of cash) {
      if (refund.kind !== 'refund' || !refund.verifiedAt || !refund.sourcePaymentId) continue
      const source = cash.find(payment => payment.id === refund.sourcePaymentId)
      if (!source) throw Error('Missing original guest payment')
      const total = (refunded.get(source.id) ?? 0) + parseMoneyMinor(refund.amount)
      refunded.set(source.id, total)
      await reverseCompletedPoints(tx, { ...booking, customerId }, source, refund.id, total)
    }
    issued = true
  }
  return issued
}
