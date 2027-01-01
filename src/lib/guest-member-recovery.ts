'use server'

import { createHmac, timingSafeEqual } from 'node:crypto'
import { and, eq, inArray, ne, sql, type SQLWrapper } from 'drizzle-orm'
import { revalidatePath } from 'next/cache'
import { transactionDb } from '@/db'
import { auditLog, bookings, customers, settings, trips, users } from '@/db/schema'
import { hasPendingDateDecision } from './booking-lifecycle'
import { deploymentInstructors, storedInstructors } from './instructor-access'
import type { PaymentTransaction } from './payment-queries'
import { localCalendarDate } from './payment-schedule'
import { requireInstructor } from './portal-actions'
import { validEmail } from './registration-invitations'
import { lockRegistrationEmail } from './registration-verification'
import { bookingDeparture, SLOT_STATUSES, type BookingDeparture } from './trip-display'
import { isScheduledDeparture } from './trip-sales'

type Failure = { status: 'invalid' | 'forbidden' | 'unavailable' | 'stale' | 'no_match' | 'name_required' | 'ineligible' | 'conflict' }
export type GuestMemberPreview = {
  status: 'preview'
  departure: BookingDeparture
  guestEmail: string
  guestName: string
  memberName: string
  previewToken: string
}
type Result = Failure | GuestMemberPreview | { status: 'saved' }

// Recheck the live list after waiting for the trip lock. A revocation or
// account edit must not slip between this check and the booking update.
async function listedInstructor(tx: PaymentTransaction, actor: string) {
  const [user] = await tx.select({ email: users.email, verified: users.emailVerified })
    .from(users).where(eq(users.id, actor)).for('share')
  if (!user?.verified) return false
  const address = user.email.trim().toLowerCase()
  if (deploymentInstructors().includes(address)) return true
  const [row] = await tx.select().from(settings).where(eq(settings.key, 'instructor_emails')).for('share')
  return storedInstructors(row?.value).includes(address)
}

// Include the outer whitespace removed by String.trim() when checking for
// ambiguous legacy records. PostgreSQL's default btrim removes only spaces.
function mailbox(column: SQLWrapper) {
  const whitespace = ' \t\n\r\f\v\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff'
  return sql`lower(btrim(${column}, ${whitespace}))`
}

async function matchedAccount(tx: PaymentTransaction, email: string) {
  // Any second user (even unverified) or customer makes the mapping ambiguous.
  const accounts = await tx.select({ id: users.id, email: users.email, verified: users.emailVerified })
    .from(users).where(sql`${mailbox(users.email)} = ${email}`).limit(2).for('share')
  const user = accounts[0]
  if (accounts.length !== 1 || !user.verified || user.email.trim().toLowerCase() !== email) return null
  const matches = await tx.select({
    id: customers.id, name: customers.name, email: customers.email, userId: customers.userId, merged: customers.mergedInto,
  }).from(customers).where(sql`${mailbox(customers.email)} = ${email} OR ${customers.userId} = ${user.id}`)
    .limit(2).for('update')
  const customer = matches[0]
  if (matches.length !== 1 || customer.merged !== null || customer.userId !== user.id ||
      customer.email.trim().toLowerCase() !== email) return null
  return { user, customer }
}

async function hasHistory(tx: PaymentTransaction, id: string) {
  // Include withdrawn receipts. A zero current cash balance is insufficient.
  const history = await tx.execute(sql`SELECT 1 WHERE
    EXISTS (SELECT FROM payments WHERE booking_id = ${id})
    OR EXISTS (SELECT FROM payment_claims WHERE booking_id = ${id})
    OR EXISTS (SELECT FROM overseas_guest_claims WHERE booking_id = ${id})
    OR EXISTS (SELECT FROM points_ledger WHERE booking_id = ${id})
    OR EXISTS (SELECT FROM invoices WHERE booking_id = ${id} AND points_redemption_id IS NOT NULL)`)
  return history.rows.length > 0
}

async function recover(form: FormData, save: boolean): Promise<Result> {
  let actor: string
  try { actor = await requireInstructor() } catch { return { status: 'forbidden' } }
  const secret = process.env.AUTH_SECRET
  if (!transactionDb || !secret) return { status: 'unavailable' }
  const fields = ['bookingId', 'expectedGuestEmail', 'expectedRevision']
  if (save) fields.push('previewToken', 'confirmedDirectly')
  if (!(form instanceof FormData) ||
      Array.from(form.keys()).some(k => !fields.includes(k) && !k.startsWith('$ACTION_')) ||
      fields.some(k => form.getAll(k).length !== 1 || typeof form.get(k) !== 'string')) return { status: 'invalid' }
  const id = String(form.get('bookingId'))
  const supplied = String(form.get('previewToken'))
  if (!id || (save && (form.get('confirmedDirectly') !== 'on' || !/^[a-f0-9]{64}$/.test(supplied)))) return { status: 'invalid' }

  try {
    return await transactionDb.transaction(async (tx): Promise<Result> => {
      // Follow the payment lock order (trip, account, booking). The initial
      // read only locates the trip. Never use a supplied address for lookup.
      const [source] = await tx.select({ tripId: bookings.productId, email: bookings.guestEmail, owner: bookings.customerId })
        .from(bookings).where(and(eq(bookings.id, id), eq(bookings.productType, 'trip')))
      if (!source?.email || source.owner !== null) return { status: 'ineligible' }
      if (source.email !== form.get('expectedGuestEmail')) return { status: 'stale' }
      const email = source.email.trim().toLowerCase()
      if (!validEmail(email) || email.includes(';')) return { status: 'ineligible' }
      const [trip] = await tx.select().from(trips).where(eq(trips.id, source.tripId)).for('update')
      // Auth.js and invitations take this address lock before locking users.
      await lockRegistrationEmail(tx, email)
      if (!(await listedInstructor(tx, actor))) return { status: 'forbidden' }
      if (!trip || !trip.published || trip.status !== 'open' || !isScheduledDeparture(trip)) return { status: 'ineligible' }
      const account = await matchedAccount(tx, email)
      const [booking] = await tx.select().from(bookings).where(eq(bookings.id, id)).for('update')
      if (!booking || booking.productType !== 'trip' || booking.productId !== trip.id || booking.customerId !== null ||
          booking.guestEmail !== source.email || booking.guestEmail !== form.get('expectedGuestEmail') ||
          String(booking.paymentRevision) !== form.get('expectedRevision')) return { status: 'stale' }

      const now = new Date()
      const departure = bookingDeparture(trip)
      const guestName = booking.declarations.name
      if (!departure || departure.start <= localCalendarDate(now, trip.departureTimezone) ||
          booking.status !== 'awaiting_deposit' || booking.eligibilityStatus !== 'approved' ||
          booking.completedAt || booking.cancelledAt || booking.cancelReason || booking.cancellationKind ||
          (booking.holdExpiresAt && booking.holdExpiresAt <= now) || Number(booking.pointsDiscountAmount) !== 0 ||
          typeof guestName !== 'string' || !guestName.trim() ||
          await hasHistory(tx, id) || await hasPendingDateDecision(tx, trip.id, [id])) return { status: 'ineligible' }
      if (!account) return { status: 'no_match' }
      const { user, customer } = account
      const [other] = await tx.select({ id: bookings.id }).from(bookings)
        .leftJoin(customers, eq(customers.id, bookings.customerId))
        .where(and(ne(bookings.id, id), eq(bookings.productType, 'trip'), eq(bookings.productId, trip.id),
          inArray(bookings.status, SLOT_STATUSES.slice()),
          sql`(${bookings.customerId} = ${customer.id} OR ${mailbox(bookings.guestEmail)} = ${email}
            OR ${mailbox(customers.email)} = ${email})`)).limit(1)
      if (other) return { status: 'conflict' }
      if (!customer.name.trim()) return { status: 'name_required' }

      const previewToken = createHmac('sha256', secret).update('okim-guest-member:v1:')
        .update(JSON.stringify([actor, id, trip.id, departure, booking.requestOperationKey, booking.createdAt,
          booking.paymentRevision, booking.guestEmail, guestName, user, customer])).digest('hex')
      if (!save) return { status: 'preview', departure, guestEmail: booking.guestEmail, guestName, memberName: customer.name, previewToken }
      if (!timingSafeEqual(Buffer.from(supplied), Buffer.from(previewToken))) return { status: 'stale' }

      await tx.update(bookings).set({ guestEmail: null, customerId: customer.id, paymentRevision: booking.paymentRevision + 1 })
        .where(eq(bookings.id, id))
      await tx.insert(auditLog).values({
        id: 'guest-member:' + id, action: 'guest_member_linked', actorUserId: actor, entity: 'booking', entityId: id,
        meta: { guestEmail: booking.guestEmail, guestName, userId: user.id, customerId: customer.id,
          memberName: customer.name, confirmedDirectly: true, previousRevision: booking.paymentRevision },
      })
      return { status: 'saved' }
    })
  } catch { return { status: 'unavailable' } }
}

export async function previewGuestMember(form: FormData) {
  return recover(form, false)
}

export async function linkGuestMember(form: FormData) {
  const result = await recover(form, true)
  if (result.status === 'saved') {
    revalidatePath('/portal')
    revalidatePath('/myokim')
    revalidatePath('/invoice/[bookingId]', 'page')
  }
  return result
}
