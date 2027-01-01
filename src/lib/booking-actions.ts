'use server'

import { auth } from '@/auth'
import { cookies } from 'next/headers'
import { requestDiverSignIn } from './diver-sign-in'
import { db, transactionDb } from '@/db'
import { auditLog, bookings, customers, inquiries, trips, users } from '@/db/schema'
import { and, eq, isNotNull, isNull, ne, sql } from 'drizzle-orm'
import { createHash, randomUUID, timingSafeEqual } from 'crypto'
import { currentQueue, waitlistSnapshot, waitlistToken as tokenForTurn } from './trip-waitlist'
import { parseEquipment } from './diver-equipment'
import { readPublishedTripOffers } from './trip-offer'
import { reserveTripBooking, type ReservationResult } from './booking-reservation'
import { revalidatePath } from 'next/cache'
import { attemptBookingAcknowledgment, type AcknowledgmentStatus } from './booking-notifications'
import { localEmailsDisabled } from './local-email-gate'
import { sendDepositPromptEmail } from './emails'

export type MagicLinkResult = { status: 'sent' | 'error' }
type CreatedReservation = Extract<ReservationResult, { status: 'created' }>
export type BookingResult = Exclude<ReservationResult, CreatedReservation> | (CreatedReservation & { acknowledgment: AcknowledgmentStatus }) | { status: 'error' }

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

// Persist the customer's language choice on app surfaces (MVP-SPEC §11).
export async function setCustomerLocale(locale: 'en' | 'zh'): Promise<void> {
  const session = await auth()
  if (!session?.user?.customerId || !db) return
  await db.update(customers).set({ locale }).where(eq(customers.id, session.user.customerId))
}

export type NameSetupResult = { status: 'saved' | 'taken' | 'invalid' | 'unauthenticated' }

// Customer setup (owner decision 2026-11-21): unique diver name, captured once
// before the first booking. Case-insensitive; the partial unique index is the
// race-safe backstop. '' names are pending and excluded from the index.
export async function setCustomerName(formData: FormData): Promise<NameSetupResult> {
  const session = await auth()
  if (!session?.user?.customerId || !db) return { status: 'unauthenticated' }
  const name = String(formData.get('name') ?? '').trim().slice(0, 200)
  if (name.length < 2) return { status: 'invalid' }
  // Idempotent: re-submitting the already-set name never writes a second audit
  // row (known double-submit flake, logged by the My Okim chat 2026-11-21).
  const [current] = await db.select({ name: customers.name }).from(customers).where(eq(customers.id, session.user.customerId)).limit(1)
  if (current && current.name === name) return { status: 'saved' }
  const clash = await db.select({ id: customers.id }).from(customers)
    .where(and(sql`lower(${customers.name}) = ${name.toLowerCase()}`, ne(customers.id, session.user.customerId))).limit(1)
  if (clash.length) return { status: 'taken' }
  try {
    // Conditional update: a concurrent duplicate submission changes no row and
    // writes no second audit entry (race-safe idempotency).
    const changed = await db.update(customers).set({ name })
      .where(and(eq(customers.id, session.user.customerId), ne(customers.name, name))).returning({ id: customers.id })
    if (!changed.length) return { status: 'saved' }
  } catch {
    return { status: 'taken' } // concurrent setup won the race for this name
  }
  await db.insert(auditLog).values({ id: randomUUID(), actorUserId: session.user.id, action: 'customer_name_set', entity: 'customer', entityId: session.user.customerId })
  return { status: 'saved' }
}

// The cookie carries a digest, never the private link or the email. Make
// it the same way for every sign-in request regardless of account eligibility.
const returnCookie = 'okim-waitlist'
const returnDigest = (token: string, email: string) =>
  createHash('sha256').update(JSON.stringify([token, email])).digest('base64url')

export async function resumeWaitlistInvite(slug: string) {
  const proof = (await cookies()).get(returnCookie)?.value
  if (!db || !proof || !/^[\w-]{43}$/.test(proof) || typeof slug !== 'string' || !slug) return null
  const user = (await auth())?.user
  const email = user?.email?.trim().toLowerCase()
  if (!user?.customerId || !email) return null
  // Only the verified sign-in address can recover its own active turn.
  const [row] = await db.select({ tripId: trips.id, id: inquiries.id, saved: waitlistSnapshot }).from(trips)
    .innerJoin(inquiries, eq(inquiries.tripId, trips.id))
    .innerJoin(customers, eq(customers.id, user.customerId))
    .where(and(eq(trips.slug, slug), eq(customers.userId, user.id), isNull(customers.mergedInto),
      eq(inquiries.interestDetail, 'waitlist'), eq(inquiries.status, 'new'), isNotNull(inquiries.consentAt),
      sql`lower(trim(${inquiries.email})) = ${email} and lower(trim(${customers.email})) = ${email}`))
    .orderBy(inquiries.createdAt, inquiries.id).limit(1)
  if (!row) return null
  const turn = currentQueue(row.saved, Date.now()).turns.find(t => t.id === row.id)
  if (!turn) return null
  const token = tokenForTurn(row.tripId, turn)
  if (!timingSafeEqual(Buffer.from(proof), Buffer.from(returnDigest(token, email)))) return null
  const [offer] = await readPublishedTripOffers(slug, db, token)
  return offer?.invitation ? { token, ...offer.invitation } : null
}

export async function requestMagicLink(email: string, slug: string, waitlistToken?: string): Promise<MagicLinkResult> {
  const clean = email.trim().toLowerCase()
  if (!EMAIL_RE.test(clean) || !slug || !db) return { status: 'error' }
  const [offer] = await readPublishedTripOffers(slug, db, waitlistToken)
  if (waitlistToken !== undefined) {
    if (!offer?.invitation) return { status: 'error' }
    const jar = await cookies()
    jar.set(returnCookie, returnDigest(waitlistToken, clean), {
      path: '/book/' + encodeURIComponent(slug), maxAge: 15 * 60, httpOnly: true, sameSite: 'lax',
      secure: !(process.env.AUTH_URL ?? process.env.NEXTAUTH_URL)?.startsWith('http://'),
    })
  } else if (offer?.status !== 'open') return { status: 'error' }
  await requestDiverSignIn(clean, slug, waitlistToken !== undefined)
  return { status: 'sent' }
}

export async function createBooking(slug: string, formData: FormData): Promise<BookingResult> {
  // All booking controls are single-valued. Never let a second value, file
  // or truncated suffix silently change a declaration or acknowledgment.
  const fields = new Map<string, string>()
  for (const [key, value] of formData) {
    if (fields.has(key) || typeof value !== 'string' || value.includes('\0')) return { status: 'invalid' }
    fields.set(key, value)
  }
  const raw = (key: string) => fields.get(key) ?? ''
  const text = (key: string) => raw(key).trim()
  const limits = { name: 200, cert_level: 100, cert_agency: 100, agency_other: 100, level_other: 100,
    emergency_name: 200, whatsapp: 40, logged_dives: 10, acceptedOffer: 100 }
  if (Object.entries(limits).some(([key, max]) => raw(key).length > max)) return { status: 'invalid' }
  const session = await auth()
  const userId = session?.user?.id
  const customerId = session?.user?.customerId
  const guest = raw('mode') === 'guest'
  // An open form can outlive the account that supplied its personal details.
  // The expected identity is only a precondition. The session still owns the booking.
  if (guest ? session?.user : !customerId || raw('expectedCustomerId') !== customerId)
    return { status: 'unauthenticated' }
  const guestEmail = guest ? text('guestEmail').toLowerCase() : undefined
  if (guestEmail !== undefined && (!EMAIL_RE.test(guestEmail) || /[<>,;"]/.test(guestEmail) || guestEmail.length > 254)) return { status: 'invalid' }
  if ((!guestEmail && (!userId || !customerId)) || !db || !transactionDb) return { status: 'unauthenticated' }
  let equipment
  try { equipment = parseEquipment(JSON.parse(raw('equipment')), 'booking') } catch { return { status: 'invalid' } }
  if (!equipment) return { status: 'invalid' }
  const name = text('name')
  const certLevel = text('cert_level')
  const divesRaw = text('logged_dives')
  const loggedDives = divesRaw === '' ? NaN : Number(divesRaw)
  const emergencyName = text('emergency_name')
  const emergencyPhone = raw('emergency_phone')
  const dob = raw('dob')
  const insurance = raw('insurance') === 'on'
  const medical = raw('medical') === 'on'
  const privacyAccepted = raw('accept_privacy') === 'on'
  const locale = raw('locale')

  const operationKey = raw('operationKey')
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(operationKey) ||
      raw('accept_deposits') !== 'on' || raw('accept_policy') !== 'on' || !privacyAccepted ||
      (locale !== 'en' && locale !== 'zh') || !name || !certLevel || !Number.isInteger(loggedDives) ||
      loggedDives < 0 || loggedDives > 10000 || !emergencyName) {
    return { status: 'invalid' }
  }
  let result: ReservationResult
  try {
    result = await reserveTripBooking(transactionDb, {
      waitlistToken: fields.get('waitlistToken'),
      customerId: customerId ?? null, userId: userId ?? null, guestEmail, slug, operationKey, acceptedOffer: raw('acceptedOffer'), name,
      refundVersionId: raw('refund_version_id'), termsVersionId: raw('terms_version_id'),
      privacyVersionId: raw('privacy_version_id'), privacyAccepted, equipment,
      declarations: { certLevel, certAgency: text('cert_agency'), agencyOther: text('agency_other'),
        levelOther: text('level_other'), loggedDives, insurance, medical, emergencyName, emergencyPhone, dob,
        whatsapp: text('whatsapp') || null, locale },
    })
  } catch {
    console.error('[booking] Reservation transaction failed')
    return { status: 'error' }
  }
  if (result.status !== 'created') return result
  const database = db
  const mailDatabase = transactionDb
  const acknowledgment = await attemptBookingAcknowledgment(result.bookingId, result, {
    suppressed: localEmailsDisabled(),
    async claimAttempt(id) {
      const rows = await database.update(bookings).set({ acknowledgmentAttemptedAt: new Date() })
        .where(and(eq(bookings.id, id), isNull(bookings.acknowledgmentAttemptedAt))).returning({ id: bookings.id })
      return rows.length === 1
    },
    async previousOutcome(id) {
      const [audit] = await database.select({ meta: auditLog.meta }).from(auditLog)
        .where(and(eq(auditLog.action, 'booking_acknowledgment'), eq(auditLog.entityId, id))).limit(1)
      const meta = audit?.meta as Record<string, unknown> | null
      if (meta?.outcome === 'failed' || meta?.outcome === 'suppressed' || meta?.outcome === 'provider_accepted') return meta.outcome
      return meta?.acceptedByProvider === true ? 'provider_accepted' : 'unconfirmed'
    },
    async send(booking) {
      const { bookingId, currency, stages, departure } = booking
      if (guestEmail) return sendDepositPromptEmail({ to: guestEmail, guest: true, locale, customerName: name,
        bookingId, currency, stages, departure }, mailDatabase)

      // The reservation lock has ended. Recheck the original member and verified
      // mailbox together before releasing any trip or payment details.
      const to = session?.user?.email?.trim().toLowerCase()
      if (!customerId || !userId || !to || !EMAIL_RE.test(to) || /[<>,;"]/.test(to)) return false
      const [member] = await database.select({
        name: customers.name, locale: customers.locale, email: customers.email, accountEmail: users.email,
      }).from(bookings)
        .innerJoin(customers, eq(customers.id, bookings.customerId))
        .innerJoin(users, eq(users.id, customers.userId))
        .innerJoin(auditLog, and(eq(auditLog.entity, 'booking'), eq(auditLog.entityId, bookings.id),
          eq(auditLog.action, 'booking_policy_accepted'), eq(auditLog.actorUserId, users.id)))
        .where(and(eq(bookings.id, bookingId), eq(bookings.requestOperationKey, operationKey), isNull(bookings.guestEmail),
          eq(customers.id, customerId), isNull(customers.mergedInto), eq(users.id, userId), isNotNull(users.emailVerified)))
        .limit(1)
      if (!member || member.email.trim().toLowerCase() !== to || member.accountEmail.trim().toLowerCase() !== to) return false
      return sendDepositPromptEmail({ to, guest: false, locale: member.locale, customerName: member.name,
        bookingId, currency, stages, departure }, mailDatabase)
    },
    async recordOutcome(id, outcome) {
      await database.insert(auditLog).values({ id: randomUUID(), actorUserId: userId, action: 'booking_acknowledgment',
        entity: 'booking', entityId: id, meta: { outcome, acceptedByProvider: outcome === 'provider_accepted', notifyIris: outcome === 'failed' } })
    },
  })
  revalidatePath('/portal')
  revalidatePath('/myokim')
  revalidatePath('/trips/' + slug)
  return { ...result, acknowledgment }
}
