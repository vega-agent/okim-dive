'use server'

import { lockedWaitlist, saveWaitlist } from './trip-waitlist'
import { claimGuestPoints } from './overseas-guest-claims'
import { confirmGuestEmail } from './overseas-guest-identity'
import { queueGuestDocument, queueGuestInvitation, deliverGuestMail } from './overseas-guest-mail'
import { awardExpiry, pointsValidityMonths } from './points-validity'
import { auth } from '@/auth'
import { transactionDb } from '@/db'
import { auditLog, bookings, pointsLedger, trips, inquiries, customers, settings, invoices, overseasGuestClaims, overseasGuestMail } from '@/db/schema'
import { and, eq, isNull, ne, or } from 'drizzle-orm'
import { randomUUID } from 'crypto'
import { recordCompletedCorrection } from './payment-actions'
import { hasPendingDateDecision } from './booking-lifecycle'
import { lockPaymentBooking, readLockedPaymentFacts } from './payment-queries'
import { readIssuedTiomanLots } from './tioman-issued-lots'
import { isScheduledDeparture } from './trip-sales'
import { cashAward, readEarnRmPerPoint, readRedemptionRate, redemptionDiscountMinor, spendablePoints } from './points-accounting'
import { maximumDiscountMinor, parseMoneyMinor } from './payment-schedule'
import { revalidatePath } from 'next/cache'

export async function requireInstructor() {
  const session = await auth()
  if (!session?.user?.id || session.user.role !== 'instructor') throw new Error('Forbidden / 无权访问')
  return session.user.id
}

// Completed-booking corrections retain an explicit source payment and reason.
export async function refundPayment(form: FormData) {
  const result = await recordCompletedCorrection(form)
  if(result.status==='error') throw Error(result.messageKey)
  if(result.status==='stale') throw Error('Booking changed. Review the current payment record.')
}

export async function correctGuestEmail(form: FormData) {
  const actor = await requireInstructor()
  if (!transactionDb) throw Error('Database unavailable')
  const id = String(form.get('bookingId') ?? '')
  const invite = await transactionDb.transaction(async tx => {
    const locked = await lockPaymentBooking(tx,id)
    if (!locked || locked.booking.customerId || !locked.booking.guestEmail ||
        ['cancelled','expired','eligibility_declined'].includes(locked.booking.status)) throw Error('Guest email unavailable')
    const { booking } = locked
    const completed = booking.status === 'completed'
    const [claim] = completed ? await tx.select().from(overseasGuestClaims).where(eq(overseasGuestClaims.bookingId,id)) : []
    const address = await confirmGuestEmail(tx,booking,form,actor,completed ? 'claim' : 'contact')
    const changed = address !== booking.guestEmail
    if (changed && !completed) {
      const waiting = await lockedWaitlist(tx, booking.productId)
      const inquiryId = waiting.active.get(address)
      // Correcting an address can pass on an existing turn but opens no new seats.
      if (inquiryId) await saveWaitlist(tx, waiting, actor, waiting.queue.turns.length,
        { id: inquiryId, status: 'booked', bookingId: booking.id })
    }
    if (!claim) return false
    if (changed && claim.deadline < new Date()) throw Error('Guest email claim window closed')
    if (await claimGuestPoints(tx,address,undefined,id)) {
      if (changed) await tx.update(overseasGuestMail).set({status:'linked'}).where(eq(overseasGuestMail.id,'invitation:'+id))
      return false
    }
    return changed
  })
  if (invite) await deliverGuestMail('invitation:'+id)
  revalidatePath('/portal'); revalidatePath('/myokim'); revalidatePath('/invoice/[bookingId]','page')
}

export async function completeBooking(form: FormData) {
  const actor = await requireInstructor()
  if (form.get('participated') !== 'on') throw new Error('Confirm individual participation before completion')
  if (!transactionDb) throw new Error('Database unavailable')
  const guestBookingId = await transactionDb.transaction(async tx => {
    const id = String(form.get('bookingId') ?? '')
    const [lookup] = await tx.select().from(bookings).where(eq(bookings.id, id))
    if (!lookup) throw new Error('Unknown booking')
    const [trip] = await tx.select().from(trips).where(eq(trips.id, lookup.productId)).for('update')
    if (lookup.customerId) await tx.select().from(customers).where(eq(customers.id, lookup.customerId)).for('update')
    const [booking] = await tx.select().from(bookings).where(eq(bookings.id, id)).for('update')
    if (booking.status === 'completed') return booking.guestEmail ? id : null
    if (booking.productType !== 'trip' || booking.status !== 'confirmed' || booking.eligibilityStatus === 'declined' || booking.cancelledAt || booking.cancelReason || !trip?.travelEnd || trip.travelEnd > new Date() || ['draft', 'cancelled'].includes(trip.status)) throw new Error('Completion requires an individual confirmed participant and ended travel')
    const facts=await readLockedPaymentFacts(tx,[booking])
    if(facts.summaries.get(id)?.outstandingMinor!==0) throw Error('Full payment required before confirming participation')
    if(await hasPendingDateDecision(tx,trip.id,[booking.id]))throw Error('Record the diver’s date decision before completion')
    if (booking.guestEmail) booking.guestEmail = await confirmGuestEmail(tx,booking,form,actor,'completion')
    const existing = await tx.select().from(pointsLedger).where(and(eq(pointsLedger.bookingId, id), eq(pointsLedger.type, 'earned')))
    const [rules] = existing.length ? [] : await tx.select({ value: settings.value }).from(settings).where(eq(settings.key, 'points_rules'))
    // Previously awarded payment lots reconcile at the historical RM1 earning rate.
    const earnRmPerPoint = readEarnRmPerPoint(rules?.value)
    const paid = facts.payments
    const allocations = paid.filter(p => p.kind !== 'refund' && p.verifiedAt).map(p => {
      const refundedCents = paid.filter(r => r.kind === 'refund' && r.sourcePaymentId === p.id && r.verifiedAt).reduce((s, r) => s + parseMoneyMinor(r.amount), 0)
      const cashCents = parseMoneyMinor(p.amount) - refundedCents
      if (!p.rmRate || Number(p.rmRate) <= 0 || cashCents < 0) throw new Error('Invalid payment conversion or refund allocation')
      return { paymentId:p.id, cashCents, refundedCents, rateSnapshot:p.rmRate, ...cashAward(cashCents,p.rmRate,earnRmPerPoint) }
    })
    const points = allocations.reduce((s, a) => s + a.points, 0)
    const now = new Date()
    const expiryMonths = pointsValidityMonths(rules?.value?.expiryMonths)
    const expiry = awardExpiry(now, expiryMonths)
    const award = { points, rmAmount: (allocations.reduce((sum, a) => sum + Math.round(Number(a.rmAmount) * 100), 0) / 100).toFixed(2),
      expiresAt: expiry, ruleSnapshot: { awardVersion: 'completion-v1', earnRmPerPoint, expiryMonths, rounding: 'floor_per_payment', allocations } }
    await tx.update(bookings).set({ status: 'completed', completedAt: now, paymentRevision: booking.paymentRevision + 1 }).where(eq(bookings.id, id))
    let credited = points
    let claimPoints = 0
    if (booking.guestEmail) {
      credited = 0
      await queueGuestDocument(tx, booking, facts.summaries.get(id)!)
      if (points > 0) {
        const deadline = awardExpiry(now, 1)
        await tx.insert(overseasGuestClaims).values({ bookingId: id, deadline, ...award })
        if (await claimGuestPoints(tx, booking.guestEmail, undefined, id)) credited = points
        else {
          claimPoints = points
          await queueGuestInvitation(tx, booking, deadline)
        }
      }
    } else if (!booking.customerId) throw Error('Missing member identity')
    else if (!existing.length) {
      await tx.insert(pointsLedger).values({ id: 'EARN-COMPLETE-' + id, operationKey: 'completion:' + id,
        customerId: booking.customerId, bookingId: id, type: 'earned', ...award })
    } else {
      const ledger = await tx.select().from(pointsLedger).where(eq(pointsLedger.customerId, booking.customerId))
      const retained = existing.reduce((s, lot) => s + lot.points + ledger.filter(e => e.sourceLotId === lot.id && e.type === 'reversed' && e.points < 0).reduce((n, e) => n + e.points, 0), 0)
      if (retained !== points) throw new Error(`Legacy points reconciliation required: retained ${retained}, completion calculation ${points}; no financial records changed`)
      await tx.insert(auditLog).values({ id: randomUUID(), actorUserId: actor, action: 'legacy_points_retained', entity: 'booking', entityId: id, meta: { points: retained, lots: existing.map(e => e.id), originalRulesAndExpiryRetained: true } })
    }
    await tx.insert(auditLog).values({ id: randomUUID(), actorUserId: actor, action: 'booking_completed', entity: 'booking', entityId: id,
      meta: { points: credited, claimPoints, legacyAwardRetained: existing.length > 0 } })
    return booking.guestEmail ? id : null
  })
  if (guestBookingId) {
    await deliverGuestMail('invoice:' + guestBookingId)
    await deliverGuestMail('invitation:' + guestBookingId)
  }
  revalidatePath('/portal'); revalidatePath('/myokim'); revalidatePath('/invoice/[bookingId]','page')
}

export async function redeemPoints(form: FormData) {
  const actor = await requireInstructor()
  if (!transactionDb) throw new Error('Database unavailable')
  const id = String(form.get('bookingId') ?? '')
  const requested = Number(form.get('points'))
  const operationKey = String(form.get('operationKey') ?? '')
  if (!operationKey || !Number.isSafeInteger(requested) || requested <= 0) throw new Error('Invalid points')
  const result = await transactionDb.transaction(async tx => {
    const [lookup] = await tx.select().from(bookings).where(eq(bookings.id, id))
    if (!lookup?.customerId) throw new Error('Unknown booking')
    const [trip] = await tx.select().from(trips).where(eq(trips.id, lookup.productId)).for('update')
    await tx.select().from(customers).where(eq(customers.id, lookup.customerId)).for('update')
    const [booking] = await tx.select().from(bookings).where(eq(bookings.id, id)).for('update')
    if (!booking.customerId) throw Error('Member account required')
    const ledger = await tx.select().from(pointsLedger).where(eq(pointsLedger.customerId, booking.customerId))
    const replay = ledger.find(e => e.operationKey === operationKey)
    if (replay) {
      const allocations = ledger.filter(e => e.bookingId === replay.bookingId && e.type === 'redeemed')
      if (replay.bookingId !== id || allocations.reduce((sum, e) => sum - e.points, 0) !== requested) throw new Error('Operation key reused')
      return {status: 'saved'} as const
    }
    if (String(booking.paymentRevision) !== form.get('expectedRevision')) return {status: 'stale'} as const
    if (!trip || booking.productType !== 'trip' || !isScheduledDeparture(trip) || trip.status !== 'open' || !trip.travelStart || trip.travelStart <= new Date() || booking.status !== 'awaiting_deposit' || booking.cancelledAt || booking.cancellationKind || booking.completedAt || booking.eligibilityStatus === 'declined' || ledger.some(e => e.bookingId === id && e.type === 'redeemed')) throw new Error('Redemption unavailable')
    const facts=await readLockedPaymentFacts(tx,[booking])
    if (facts.payments.length) throw new Error('Apply points before payment')
    const [configured] = await tx.select().from(settings).where(eq(settings.key, 'points_rules'))
    const conversion = readRedemptionRate(configured?.value)
    const rules = { capPct: 20, ...configured?.value, ...conversion, restoration: 'operator_cancelled_or_postponement_declined' }
    const rate = Number(trip.rmRate)
    const cap = Math.min(20, Number(rules.capPct))
    const before=facts.summaries.get(id)!
    const final=before.stages[before.stages.length-1]
    if (!(rate > 0) || !Number.isFinite(cap) || cap<=0 || before.discountMinor!==0) throw Error('Invalid redemption terms')
    const discountCents = redemptionDiscountMinor(requested, conversion, trip.rmRate)
    if (form.get('expectedDiscountMinor') !== String(discountCents)) return {status: 'stale'} as const
    if (!Number.isSafeInteger(discountCents)||discountCents<1||discountCents>maximumDiscountMinor(before.originalPriceMinor,final.amountMinor,cap)) throw Error('Points discount exceeds the final payment or cap')
    const completed = await tx.select({ id: bookings.id }).from(bookings).where(and(eq(bookings.customerId, booking.customerId), eq(bookings.status, 'completed')))
    const now = new Date()
    let remaining = requested
    const issued = await readIssuedTiomanLots(tx, ledger)
    const funds = spendablePoints(ledger, new Set(completed.map(b => b.id)), now, issued.entitlementIds)
    if(funds.available<requested)throw Error('Insufficient completed unexpired points')
    for(const {lot,amount} of funds.expired) {
      await tx.insert(pointsLedger).values({id:randomUUID(),customerId:booking.customerId,sourceLotId:lot.id,type:'expired',createdAt:now,points:-amount,expiresAt:lot.expiresAt,ruleSnapshot:lot.ruleSnapshot})
    }
    for(const {lot,amount:available} of funds.spendable) {
      if(!remaining)break
      const used = Math.min(available, remaining)
      // Attribute whole sen cumulatively so splitting a debit over several lots
      // yields the same RM total as redeeming the requested points in one lot.
      const previouslyUsed = requested - remaining
      const rmMinor = redemptionDiscountMinor(previouslyUsed + used, conversion, '1') -
        redemptionDiscountMinor(previouslyUsed, conversion, '1')
      await tx.insert(pointsLedger).values({ id: randomUUID(), customerId: booking.customerId, bookingId: id, sourceLotId: lot.id, type: 'redeemed', createdAt: now, points: -used, operationKey: remaining === requested ? operationKey : null, expiresAt: lot.expiresAt, ruleSnapshot: rules, rateSnapshot: trip.rmRate, rmAmount: (rmMinor / 100).toFixed(2) })
      remaining -= used
    }
    if (remaining) throw new Error('Insufficient completed unexpired points / 可用积分不足')
    const discount = discountCents / 100
    await tx.update(bookings).set({ pointsDiscountAmount: discount.toFixed(2), balanceAmount: ((before.originalPriceMinor-before.stages[0].amountMinor-discountCents)/100).toFixed(2), paymentRevision:before.revision+1 }).where(eq(bookings.id, id))
    await tx.update(invoices).set({ pointsRedemptionId: operationKey }).where(eq(invoices.bookingId, id))
    await tx.insert(auditLog).values({ id: randomUUID(), actorUserId: actor, action: 'points_redeemed', entity: 'booking', entityId: id, meta: { points: requested, discount: discount.toFixed(2), rules } })
    return {status: 'saved'} as const
  })
  revalidatePath('/portal'); revalidatePath('/myokim'); revalidatePath('/invoice/[bookingId]','page')
  return result
}

export async function handleInquiry(form: FormData) {
  const actor = await requireInstructor()
  if (!transactionDb) throw new Error('Database unavailable')
  await transactionDb.transaction(async tx => {
    const id = String(form.get('inquiryId') ?? '')
    const changed = await tx.update(inquiries).set({ status: 'handled' }).where(and(eq(inquiries.id, id), eq(inquiries.status, 'new'),
      or(isNull(inquiries.interestDetail), ne(inquiries.interestDetail, 'waitlist')))).returning({ id: inquiries.id })
    if (changed.length) await tx.insert(auditLog).values({ id: randomUUID(), actorUserId: actor, action: 'inquiry_handled', entity: 'inquiry', entityId: id })
  })
  revalidatePath('/portal')
}

export async function resendGuestMessage(form: FormData) {
  await requireInstructor()
  await deliverGuestMail(String(form.get('messageId') ?? ''), String(form.get('mailRevision') ?? ''))
  revalidatePath('/portal')
}
