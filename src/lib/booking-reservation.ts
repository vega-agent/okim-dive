import { lockedWaitlist, saveWaitlist, turnDuration, validTurn } from './trip-waitlist'
import { getTripRequirements, type TripRequirements } from './trip-requirements'
import { readTransferInstructions, type TransferInstructions } from './payment-instructions'
import { isScheduledDeparture } from './trip-sales'
import { createHash, randomUUID } from 'node:crypto'
import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import type { transactionDb } from '../db'
import { auditLog, bookings, bookingStages, customers, invoices, policyVersions, tripDeposits, trips } from '../db/schema'
import { bookingDeparture, buildTripStages, SLOT_STATUSES, type BookingDeparture } from './trip-display'
import { localCalendarDate, parseMoneyMinor, type StageInput } from './payment-schedule'
import { completeBookingPolicy, validBookingDob, validEmergencyPhone, validPolicyId } from './booking-validation'

type BookingRequest = {
  waitlistToken?: string
  userId: string | null; customerId: string | null; guestEmail?: string; slug: string; operationKey: string; acceptedOffer: string; name: string
  refundVersionId: string; termsVersionId: string; privacyVersionId: string; privacyAccepted: boolean
  declarations: Record<string, unknown>; equipment: Record<string, unknown>
}
export type ReservationResult =
  | { status: 'created'; bookingId: string; departure: BookingDeparture | null; currency: string; stages: StageInput[]; replay: boolean; instructions: TransferInstructions | null }
  | { status: 'unauthenticated' | 'trip_full' | 'waitlist_invalid' | 'already_booked' | 'invalid' | 'trip_unavailable' | 'offer_changed' | 'policy_changed' }

function fingerprint(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

type BookingOffer = Pick<typeof trips.$inferSelect, 'id' | 'currency' | 'departureTimezone' | 'travelStart' | 'travelEnd' |
  'titleEn' | 'titleZh' | 'requirementsTextEn' | 'requirementsTextZh'> & TripRequirements

export function offerFingerprint(trip: BookingOffer, stages: StageInput[]): string {
  return fingerprint([trip.id, trip.currency, trip.departureTimezone, bookingDeparture(trip), getTripRequirements(trip),
    trip.requirementsTextEn, trip.requirementsTextZh, stages.map(s => [s.position, s.kind, s.amountMinor, s.dueDate])])
}

// Older acceptances carry no departure. Never substitute today's offer or return arbitrary audit data.
function recordedDeparture(value: unknown): BookingDeparture | null {
  if (!value || typeof value !== 'object') return null
  const { titleEn, titleZh, start, end } = value as Record<string, unknown>
  const day = (date: unknown): date is string => typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    !date.startsWith('0000') && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date
  if (typeof titleEn !== 'string' || typeof titleZh !== 'string' || !day(start) || !day(end) || end < start) return null
  return { titleEn, titleZh, start, end }
}

export async function reserveTripBooking(database: NonNullable<typeof transactionDb>, request: BookingRequest): Promise<ReservationResult> {
  const { customerId, userId, slug, operationKey, acceptedOffer, refundVersionId, termsVersionId, privacyVersionId, privacyAccepted } = request
  const declarations = { ...request.declarations }
  const { locale } = declarations
  if (privacyAccepted !== true || (locale !== 'en' && locale !== 'zh') ||
      ![refundVersionId, termsVersionId, privacyVersionId].every(validPolicyId) ||
      !validBookingDob(declarations.dob) || !validEmergencyPhone(declarations.emergencyPhone)) return { status: 'invalid' }
  const intent = fingerprint([request.guestEmail ?? customerId, slug, acceptedOffer, refundVersionId, termsVersionId,
    privacyVersionId, privacyAccepted, request.name, declarations, request.equipment,
    ...(request.waitlistToken === undefined ? [] : [request.waitlistToken])])
  return database.transaction(async tx => {
    const [trip] = await tx.select().from(trips).where(eq(trips.slug, slug)).for('update')
    if (!trip) return { status: 'trip_unavailable' }
    let email = request.guestEmail
    if (customerId && userId) {
      const [owner] = await tx.select().from(customers).where(and(eq(customers.id, customerId), eq(customers.userId, userId))).for('update')
      if (!owner || owner.mergedInto || email) return { status: 'unauthenticated' }
      email = owner.email.trim().toLowerCase()
    } else if (customerId || userId || !email) return { status: 'unauthenticated' }

    const [existing] = await tx.select().from(bookings).where(eq(bookings.requestOperationKey, operationKey)).for('update')
    if (existing) {
      const sameDiver = request.guestEmail ? existing.guestEmail === request.guestEmail : !existing.guestEmail && existing.customerId === customerId
      if (!sameDiver || existing.productId !== trip.id) return { status: 'invalid' }
      const [accepted] = await tx.select({ meta: auditLog.meta }).from(auditLog)
        .where(and(eq(auditLog.entity, 'booking'), eq(auditLog.entityId, existing.id), eq(auditLog.action, 'booking_policy_accepted')))
      if (accepted?.meta?.fingerprint !== intent) return { status: 'invalid' }
      const stages = await tx.select().from(bookingStages).where(eq(bookingStages.bookingId, existing.id)).orderBy(bookingStages.position)
      return { status: 'created', bookingId: existing.id, currency: existing.currency, replay: true,
        departure: recordedDeparture(accepted.meta.departure),
        instructions: existing.status === 'awaiting_deposit' && existing.eligibilityStatus !== 'declined' && existing.paymentRevision === 0 ? await readTransferInstructions(tx) : null,
        stages: stages.map(s => ({ id: s.id, position: s.position as StageInput['position'], kind: s.kind, dueDate: s.dueDate, amountMinor: parseMoneyMinor(s.amount) })) }
    }

    const departure = bookingDeparture(trip)
    if (!isScheduledDeparture(trip) || !trip.published || trip.status !== 'open' || !departure ||
        localCalendarDate(new Date(), trip.departureTimezone) >= departure.start) {
      return { status: 'trip_unavailable' }
    }
    const [capacity] = await tx.select({ count: sql<number>`count(*)::int`, sameDiver: sql<boolean>`coalesce(bool_or(${bookings.customerId} = ${customerId} OR lower(trim(${bookings.guestEmail})) = ${email} OR lower(trim(${customers.email})) = ${email}),false)` })
      .from(bookings).leftJoin(customers, eq(customers.id, bookings.customerId)).where(and(eq(bookings.productType, 'trip'), eq(bookings.productId, trip.id), inArray(bookings.status, SLOT_STATUSES.slice())))
    const waiting = await lockedWaitlist(tx, trip.id)
    const inquiryId = waiting.active.get(email.trim().toLowerCase())
    const turn = validTurn(trip.id, waiting.queue.turns, request.waitlistToken)
    // A private link must never confirm which addresses already hold a seat.
    // Exact operation replays have already returned above.
    if (request.waitlistToken !== undefined && (!turn || turn.id !== inquiryId || capacity.sameDiver))
      return { status: 'waitlist_invalid' }
    if (capacity.sameDiver) return { status: 'already_booked' }
    if (capacity.count >= trip.capacity) return { status: 'trip_full' }
    if (!turn && capacity.count + waiting.queue.turns.length >= trip.capacity) return { status: 'trip_full' }
    const deposits = await tx.select().from(tripDeposits).where(eq(tripDeposits.tripId, trip.id)).orderBy(tripDeposits.sort)
    const offer = buildTripStages(trip, deposits)
    if (offerFingerprint(trip, offer) !== acceptedOffer) return { status: 'offer_changed' }

    if ((trip.reqInsurance && declarations.insurance !== true) ||
        (trip.reqMedical && declarations.medical !== true)) return { status: 'invalid' }
    if (!trip.reqInsurance) delete declarations.insurance
    if (!trip.reqMedical) delete declarations.medical

    // Numbered bank references are shared across trips. Allocate both IDs under one transaction lock.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('okim-booking-invoice-number'))`)
    // Publication inserts a new row. A lock on the previous version would not
    // prevent that insert between the latest-version read and booking commit.
    await tx.execute(sql`lock table ${policyVersions} in share mode`)
    const policies = await tx.selectDistinctOn([policyVersions.kind], {
      kind: policyVersions.kind, id: policyVersions.id, bodyEn: policyVersions.bodyEn, bodyZh: policyVersions.bodyZh,
    }).from(policyVersions).where(inArray(policyVersions.kind, ['refund', 'terms', 'privacy']))
      .orderBy(policyVersions.kind, desc(policyVersions.version))
    const expected = { refund: refundVersionId, terms: termsVersionId, privacy: privacyVersionId }
    if (policies.length !== 3 || policies.some(p => !completeBookingPolicy(p) || p.id !== expected[p.kind])) {
      return { status: 'policy_changed' }
    }
    const ids = await tx.execute<{ b: string; i: string }>(sql`select
      (select coalesce(max(substring(id from '^BKG-([0-9]+)$')::numeric),0)+1 from bookings) as b,
      (select coalesce(max(substring(id from '^INV-([0-9]+)$')::numeric),0)+1 from invoices) as i`)
    const bookingId = 'BKG-' + String(ids.rows[0].b).padStart(3, '0')
    const invoiceSuffix = String(ids.rows[0].i).padStart(3, '0')
    const stages = offer.map(stage => ({ ...stage, id: bookingId + '-S' + stage.position }))
    const acceptedAt = new Date()
    // The invoice lock may have waited across a turn or departure boundary.
    if (turn && acceptedAt.getTime() >= turn.start + turnDuration) return { status: 'waitlist_invalid' }
    if (localCalendarDate(acceptedAt, trip.departureTimezone) >= departure.start) return { status: 'trip_unavailable' }
    await tx.insert(bookings).values({
      id: bookingId, guestEmail: request.guestEmail, customerId, productId: trip.id, productType: 'trip', status: 'awaiting_deposit', eligibilityStatus: 'approved',
      originalPriceAmount: trip.priceAmount, departureTimezone: trip.departureTimezone, currency: trip.currency,
      requestOperationKey: operationKey, acceptedAt, policyVersionId: refundVersionId,
      declarations: { ...declarations, name: request.name, termsVersionId, privacyVersionId, privacyAccepted }, equipment: request.equipment,
      depositAmount: deposits[0].amount, balanceAmount: ((parseMoneyMinor(trip.priceAmount) - stages[0].amountMinor) / 100).toFixed(2), pointsDiscountAmount: '0',
    })
    await tx.insert(bookingStages).values(stages.map(s => ({ id: s.id, bookingId, position: s.position, kind: s.kind, dueDate: s.dueDate, amount: (s.amountMinor / 100).toFixed(2) })))
    await tx.insert(invoices).values({ id: 'INV-' + invoiceSuffix, bookingId, number: 'INV-' + acceptedAt.getUTCFullYear() + '-' + invoiceSuffix })
    await tx.insert(auditLog).values({ id: randomUUID(), actorUserId: userId, entity: 'booking', entityId: bookingId, action: 'booking_policy_accepted',
      meta: { departure, refundVersionId, termsVersionId, privacyVersionId, privacyAccepted, locale, acceptedAt: acceptedAt.toISOString(),
        depositsNonRefundableAcknowledged: true, tripRequirements: getTripRequirements(trip), fingerprint: intent } })
    if (inquiryId) {
      const remaining = waiting.queue.turns.filter(t => t.id !== inquiryId).length
      await saveWaitlist(tx, waiting, userId, remaining, { id: inquiryId, status: 'booked', bookingId })
    }
    return { status: 'created', bookingId, departure, currency: trip.currency, stages, replay: false, instructions: await readTransferInstructions(tx) }
  })
}
