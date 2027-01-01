import { currentGuestMail } from './payment-history'
import { randomUUID } from 'node:crypto'
import { and, eq, inArray, ne, sql, type SQL } from 'drizzle-orm'
import { auditLog, bookings, customers, overseasGuestMail as mail } from '@/db/schema'
import type { PaymentTransaction } from './payment-queries'
import { validEmail } from './registration-invitations'
import { SLOT_STATUSES } from './trip-display'

// A legacy claim, or a contact edit before departure, is not proof of confirmation at completion.
export function confirmedGuestAddress(bookingId: SQL, address: SQL) {
  return sql`EXISTS (SELECT 1 FROM audit_log a
    WHERE a.entity = 'booking' AND a.entity_id = ${bookingId} AND a.actor_user_id IS NOT NULL
      AND a.action IN ('guest_email_confirmed','guest_email_corrected')
      AND a.meta->>'after' = ${address} AND a.meta->>'stage' IN ('completion','claim'))`
}

// Caller holds the departure and booking locks. The tick must cover the exact address on screen.
export async function confirmGuestEmail(tx: PaymentTransaction, booking: typeof bookings.$inferSelect,
  form: FormData, actor: string, stage: 'contact' | 'completion' | 'claim') {
  const before = booking.guestEmail
  const input = form.get('guestEmail')
  if (!before || booking.customerId || form.get('expectedGuestEmail') !== before ||
      typeof input !== 'string' || form.get('confirmedGuestEmail') !== input) throw Error('Confirm the current guest email')
  const after = input.trim().toLowerCase()
  if (!validEmail(after) || after.includes(';')) throw Error('Invalid guest email')
  const changed = after !== before
  const previousMail: {id: string; status: string; attempt: number}[] = []
  if (changed) {
    const [other] = await tx.select({id:bookings.id}).from(bookings)
      .leftJoin(customers, eq(customers.id,bookings.customerId))
      .where(and(eq(bookings.productType,'trip'), eq(bookings.productId,booking.productId), ne(bookings.id,booking.id),
        inArray(bookings.status,[...SLOT_STATUSES,'completed']),
        sql`(lower(btrim(${bookings.guestEmail})) = ${after} OR lower(btrim(${customers.email})) = ${after})`)).limit(1)
    if (other) throw Error('Guest email already booked on this departure')
    const messages = await tx.select().from(mail).where(and(eq(mail.bookingId,booking.id), currentGuestMail)).for('update')
    for (const item of messages) {
      if (item.status === 'sending') throw Error('Guest email delivery in progress')
      previousMail.push({id:item.id,status:item.status,attempt:item.attempt})
      if (item.kind === 'invitation') {
        // Keep the attempt counter monotonic so the provider key cannot refer to the old recipient.
        await tx.update(mail).set({recipient:after, status:'pending', attemptedAt:null}).where(eq(mail.id,item.id))
      } else {
        // Only the forwarding contact changes. Iris remains the recipient of financial documents.
        const contact = '\n' + before + '\n' + booking.id + '\n'
        if (!item.body.includes(contact)) throw Error('Review guest email on the forwarding document')
        const body = item.body.replace(contact, () => '\n' + after + '\n' + booking.id + '\n')
        await tx.update(mail).set({body}).where(eq(mail.id,item.id))
      }
    }
    await tx.update(bookings).set({guestEmail:after}).where(eq(bookings.id,booking.id))
  }
  await tx.insert(auditLog).values({id:randomUUID(), actorUserId:actor, entity:'booking', entityId:booking.id,
    action:changed ? 'guest_email_corrected' : 'guest_email_confirmed', meta:{before,after,stage,previousMail}})
  return after
}
