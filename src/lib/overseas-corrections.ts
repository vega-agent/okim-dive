import { randomUUID } from 'node:crypto'
import { and, eq, inArray, sql } from 'drizzle-orm'
import {
  auditLog,
  bookings,
  customers,
  overseasGuestClaims,
  overseasGuestMail,
  paymentAllocations,
  paymentClaims,
  payments,
  pointsLedger,
  trips,
} from '@/db/schema'
import { activeBookingStatuses, calendarDay, hasPendingDateDecision, money } from './booking-lifecycle'
import { queueGuestDocument } from './overseas-guest-mail'
import { cashKey, correctionMatches, evidenceForCash, evidenceKey, findCredit } from './payment-evidence'
import { currentCash, retireCash } from './payment-history'
import { readLockedPaymentFacts, type PaymentTransaction } from './payment-queries'
import {
  localCalendarDate,
  parseMoneyMinor,
  previewPayment,
  summarizeBooking,
  type BookingPaymentSummary,
} from './payment-schedule'
import { isScheduledDeparture } from './trip-sales'

type Booking = typeof bookings.$inferSelect
type Payment = typeof payments.$inferSelect
type Credit = {
  bookingId: string
  customerName: string
  amountMinor: number
  paidOn: string
  recordedAt: string
  rmRate: string
  allocations: { stageId: string; amountMinor: number }[]
  summary: BookingPaymentSummary
}

// The same receipt and claim writer handles a fresh credit and each corrected
// instalment. Only the caller updates booking state, evidence and the outbox.
export async function appendBookingCredit(
  tx: PaymentTransaction,
  actor: string,
  booking: Booking,
  credit: Credit,
  key: string,
  claimId: string,
  originalId?: string,
) {
  const { bookingId, customerName, amountMinor, paidOn, recordedAt, rmRate, allocations, summary } = credit
  const paymentId = 'PAY-' + claimId
  const amount = money(amountMinor)
  const pieces = allocations.map((piece) => {
    const stage = summary.stages.find((s) => s.id === piece.stageId)!
    return { ...piece, position: stage.position, kind: stage.kind }
  })
  const kind = pieces.some((p) => p.kind === 'final')
    ? pieces.some((p) => p.kind === 'deposit')
      ? 'full'
      : 'balance'
    : 'deposit'
  const receiptSnapshot = {
    schemaVersion: 1,
    provenance: 'recorded',
    bookingId,
    customerName,
    currency: booking.currency,
    amountMinor,
    kind: 'received',
    paidOn,
    recordedAt,
    allocations: pieces,
    grossReceivedMinor: summary.grossReceivedMinor,
    refundedMinor: summary.refundedMinor,
    netReceivedMinor: summary.netReceivedMinor,
    outstandingMinor: summary.outstandingMinor,
  }
  if (!(Number(rmRate) > 0)) throw Error('Invalid snapshotted RM conversion')
  // Keep even sub-millisecond ordering for migrated payments.
  const verifiedAt = originalId
    ? sql`(select verified_at from payments where id=${originalId})`
    : new Date(recordedAt)
  await tx.insert(paymentClaims).values({
    id: claimId,
    bookingId,
    amount,
    currency: booking.currency,
    paidOn: new Date(paidOn + 'T00:00:00Z'),
    reference: bookingId,
    recordedBy: actor,
    operationKey: key,
    kind,
    status: 'verified',
    submittedAt: verifiedAt,
  })
  await tx.insert(payments).values({
    id: paymentId,
    bookingId,
    claimId,
    amount,
    currency: booking.currency,
    kind,
    rmRate,
    rmAmount: sql`round(${amount}::numeric * ${rmRate}::numeric,2)`,
    verifiedBy: actor,
    verifiedAt,
    receiptNo: 'RCT-' + claimId,
    operationKey: 'pay-' + key,
    receiptSnapshot,
  })
  await tx
    .insert(paymentAllocations)
    .values(allocations.map((a) => ({ paymentId, stageId: a.stageId, amount: money(a.amountMinor) })))
  return paymentId
}

type Conflict =
  | 'invalid'
  | 'closed'
  | 'stale'
  | 'excess'
  | 'redemption'
  | 'rewards'
  | 'refund'
  | 'claim'
  | 'evidence_required'
  | 'evidence_conflict'
  | 'sending'
export class OverseasConflict extends Error {
  constructor(
    readonly messageKey: Conflict,
    readonly receiptId?: string,
  ) {
    super(messageKey)
  }
}

async function lockAccounts(tx: PaymentTransaction, receiptId: string, survivorId: string, bookingId: string) {
  const receipts = await tx
    .select({ id: payments.id, bookingId: payments.bookingId })
    .from(payments)
    .where(and(inArray(payments.id, [receiptId, survivorId]), currentCash('overseas', payments.id)))
  const source = receipts.find((p) => p.id === receiptId)
  const destination = survivorId ? receipts.find((p) => p.id === survivorId)?.bookingId : bookingId
  if (!source || !destination) throw new OverseasConflict('stale')
  const ids = Array.from(new Set([source.bookingId, destination]))
  const [trip] = await tx
    .select()
    .from(trips)
    .where(eq(trips.id, sql`(select product_id from bookings where id=${source.bookingId})`))
    .for('update')
  if (!trip || !isScheduledDeparture(trip) || !['open', 'full'].includes(trip.status) || !trip.travelStart)
    throw new OverseasConflict('closed')
  const scope = and(inArray(bookings.id, ids), eq(bookings.productId, trip.id), eq(bookings.productType, 'trip'))
  const party = await tx
    .select({ id: customers.id, name: customers.name, mergedInto: customers.mergedInto })
    .from(customers)
    .where(inArray(customers.id, tx.select({ id: bookings.customerId }).from(bookings).where(scope)))
    .orderBy(customers.id)
    .for('update')
  const rows = await tx.select().from(bookings).where(scope).orderBy(bookings.id).for('update')
  const today = localCalendarDate(new Date(), trip.departureTimezone)
  if (
    rows.length !== ids.length ||
    today >= localCalendarDate(trip.travelStart, trip.departureTimezone) ||
    (await hasPendingDateDecision(tx, trip.id, ids))
  )
    throw new OverseasConflict('closed')
  const accounts = rows.map((booking) => {
    const customer = party.find((c) => c.id === booking.customerId)
    const name = booking.guestEmail ? booking.declarations.name : customer?.name
    if (
      (booking.customerId && (!customer || customer.mergedInto)) ||
      typeof name !== 'string' ||
      !name.trim() ||
      booking.currency !== trip.currency ||
      booking.cancellationKind ||
      booking.cancelledAt ||
      booking.cancelReason ||
      booking.completedAt ||
      booking.eligibilityStatus === 'declined' ||
      !activeBookingStatuses.some((s) => s === booking.status)
    )
      throw new OverseasConflict('closed')
    return { booking, name }
  })
  return { trip, accounts, ids, destination, rows }
}

async function checkHistory(tx: PaymentTransaction, ids: string[], credits: Payment[]) {
  const claims = await tx
    .select()
    .from(paymentClaims)
    .where(inArray(paymentClaims.bookingId, ids))
    .orderBy(paymentClaims.id)
    .for('update')
  if (claims.some((c) => c.status === 'pending')) throw new OverseasConflict('claim')
  for (const p of credits) {
    if (p.kind === 'refund') throw new OverseasConflict('refund')
    const claim = claims.find((c) => c.id === p.claimId)
    const snapshot = p.receiptSnapshot
    if (
      !p.verifiedAt ||
      !p.receiptNo ||
      !snapshot ||
      snapshot.bookingId !== p.bookingId ||
      snapshot.amountMinor !== parseMoneyMinor(p.amount) ||
      snapshot.currency !== p.currency ||
      typeof snapshot.paidOn !== 'string' ||
      !calendarDay(snapshot.paidOn) ||
      typeof snapshot.recordedAt !== 'string' ||
      !Number.isFinite(Date.parse(snapshot.recordedAt)) ||
      (p.claimId &&
        (!claim ||
          claim.status !== 'verified' ||
          claim.bookingId !== p.bookingId ||
          claim.amount !== p.amount ||
          claim.currency !== p.currency ||
          claim.paidOn.toISOString().slice(0, 10) !== snapshot.paidOn))
    )
      throw new OverseasConflict('claim', p.id)
  }
  const ledger = await tx
    .select({
      id: pointsLedger.id,
      bookingId: pointsLedger.bookingId,
      type: pointsLedger.type,
      // PostgreSQL keeps microseconds that a JavaScript Date would discard.
      // Include both bookings since a correction may move the earlier credit.
      at: sql<string>`${pointsLedger.createdAt}::text`,
      earlierCredits: sql<string[]>`array(select p.id from payments p
        where p.booking_id in (${sql.join(ids.map((id) => sql`${id}`), sql`,`)})
          and p.verified_at < ${pointsLedger.createdAt} order by p.id)`,
    })
    .from(pointsLedger)
    .where(inArray(pointsLedger.bookingId, ids))
    .orderBy(pointsLedger.id)
  const guestClaims = await tx
    .select({ id: overseasGuestClaims.bookingId })
    .from(overseasGuestClaims)
    .where(inArray(overseasGuestClaims.bookingId, ids))
  if (guestClaims.length || ledger.some((l) => l.type !== 'redeemed')) throw new OverseasConflict('rewards')
  return ledger
}

async function linkedKey(tx: PaymentTransaction, id: string, optional = false) {
  const evidence = await evidenceForCash(tx, 'overseas', id)
  if (!evidence) {
    if (optional) {
      const [link] = await tx
        .select({ id: auditLog.id })
        .from(auditLog)
        .where(eq(auditLog.id, cashKey('overseas', id)))
      if (!link) return null
    }
    throw new OverseasConflict('evidence_required', id)
  }
  const current = await findCredit(tx, evidence)
  if (current?.id !== id || current.flow !== 'overseas') throw new OverseasConflict('evidence_conflict', id)
  return evidenceKey(evidence)
}

export async function calculateOverseasCorrection(tx: PaymentTransaction, form: FormData, receiptId: string) {
  const survivorId = String(form.get('survivorId') ?? '')
  const bookingId = String(form.get('bookingId') ?? '')
  const paidOn = String(form.get('paidOn') ?? '')
  let amountMinor = 0
  if (survivorId) {
    if (survivorId === receiptId || bookingId || paidOn || form.get('amount'))
      throw new OverseasConflict('invalid')
  } else {
    try {
      amountMinor = parseMoneyMinor(String(form.get('amount') ?? ''))
    } catch {
      throw new OverseasConflict('invalid')
    }
    if (!bookingId || !calendarDay(paidOn) || !amountMinor) throw new OverseasConflict('invalid')
  }
  const { trip, accounts, ids, destination, rows } = await lockAccounts(tx, receiptId, survivorId, bookingId)
  const facts = await readLockedPaymentFacts(tx, rows)
  const credits = facts.payments
  const ledger = await checkHistory(tx, ids, credits)
  const source = credits.find((p) => p.id === receiptId)
  if (!source) throw new OverseasConflict('stale')
  const survivor = credits.find((p) => p.id === survivorId)
  let survivorEvidence: string | null = null
  if (survivorId) {
    if (
      !survivor ||
      source.amount !== survivor.amount ||
      source.receiptSnapshot!.paidOn !== survivor.receiptSnapshot!.paidOn
    )
      throw new OverseasConflict('evidence_conflict')
    survivorEvidence = await linkedKey(tx, survivorId)
    if (await linkedKey(tx, receiptId, true)) throw new OverseasConflict('evidence_conflict', receiptId)
  } else {
    if (
      paidOn > facts.inputs.get(destination)!.today ||
      (source.bookingId === destination &&
        amountMinor === parseMoneyMinor(source.amount) &&
        paidOn === source.receiptSnapshot!.paidOn)
    )
      throw new OverseasConflict('invalid')
  }

  // readLockedPaymentFacts orders across both accounts, including ties. Reuse
  // that order when moving a credit rather than appending it at today's date.
  const changes = new Map<string, Credit | null>()
  if (survivor) changes.set(receiptId, null)
  const balances = accounts.map(({ booking, name }) => {
    const id = booking.id
    const before = facts.summaries.get(id)!
    const input = facts.inputs.get(id)!
    const debits = ledger.filter((l) => l.bookingId === id)
    if (Boolean(debits.length) !== Boolean(before.discountMinor)) throw new OverseasConflict('redemption')
    const affected = id === source.bookingId || !survivor
    const replay = {
      ...input,
      revision: before.revision + Number(affected),
      allocations: [] as typeof input.allocations,
    }
    let after = summarizeBooking(replay)
    for (const p of credits) {
      const selected = p.id === receiptId
      if (selected ? survivor || destination !== id : p.bookingId !== id) continue
      if (debits.some((l) => l.earlierCredits.includes(p.id))) throw new OverseasConflict('redemption')
      const amount = selected ? amountMinor : parseMoneyMinor(p.amount)
      if (amount > after.outstandingMinor) throw new OverseasConflict('excess')
      const { allocations } = previewPayment(after, amount)
      replay.allocations.push(
        ...allocations.map((a) => ({ ...a, paymentId: p.id, direction: 'received' as const })),
      )
      after = summarizeBooking(replay)
      const old = input.allocations.filter((a) => a.paymentId === p.id)
      const snapshot = p.receiptSnapshot!
      if (
        !selected &&
        snapshot.grossReceivedMinor === after.grossReceivedMinor &&
        snapshot.netReceivedMinor === after.netReceivedMinor &&
        snapshot.outstandingMinor === after.outstandingMinor &&
        old.length === allocations.length &&
        old.every((a) => allocations.some((b) => a.stageId === b.stageId && a.amountMinor === b.amountMinor))
      )
        continue
      if (!affected || !(Number(p.rmRate) > 0)) throw new OverseasConflict('claim', p.id)
      changes.set(p.id, {
        bookingId: id,
        customerName: name,
        amountMinor: amount,
        paidOn: selected ? paidOn : String(snapshot.paidOn),
        recordedAt: String(snapshot.recordedAt),
        rmRate: p.rmRate!,
        allocations,
        summary: after,
      })
    }
    const newStatus = affected
      ? after.stages[0].outstandingMinor === 0
        ? ('confirmed' as const)
        : ('awaiting_deposit' as const)
      : booking.status
    return { bookingId: id, name, before, after, oldStatus: booking.status, newStatus }
  })

  const mail = await tx
    .select()
    .from(overseasGuestMail)
    .where(
      inArray(
        overseasGuestMail.id,
        Array.from(changes.keys(), (id) => 'receipt:' + id),
      ),
    )
    .orderBy(overseasGuestMail.id)
    .for('update')
  // Present the chosen credit first regardless of the two booking IDs.
  // Subsequent replacements follow the original credit order.
  const orderedChanges = [
    receiptId,
    ...credits.filter((p) => p.id !== receiptId && changes.has(p.id)).map((p) => p.id),
  ]
  const receipts: {
    receiptId: string
    receiptNo: string
    mailStatus: string | null
    attempt: number
    evidence: string | null
    before: { bookingId: string; rmRate: string | null; amountMinor: number; paidOn: string; allocations: unknown }
    after: Credit | null
  }[] = []
  for (const id of orderedChanges) {
    const after = changes.get(id) ?? null
    const old = credits.find((p) => p.id === id)!
    const prior = mail.find((m) => m.id === 'receipt:' + id)
    if (prior?.status === 'sending') throw new OverseasConflict('sending', id)
    const evidence = after ? await linkedKey(tx, id) : survivorEvidence
    receipts.push({
      receiptId: id,
      receiptNo: old.receiptNo!,
      mailStatus: prior?.status ?? null,
      attempt: prior?.attempt ?? 0,
      evidence,
      before: {
        ...old.receiptSnapshot,
        bookingId: old.bookingId,
        rmRate: old.rmRate,
        amountMinor: parseMoneyMinor(old.amount),
        paidOn: String(old.receiptSnapshot!.paidOn),
        allocations: old.receiptSnapshot!.allocations,
      },
      after,
    })
  }
  const matches = survivor
    ? []
    : await correctionMatches(
        tx,
        { currency: source.currency, amountMinor, day: paidOn, reference: destination },
        { flow: 'overseas', cashId: receiptId },
      )
  const impact = { flow: 'overseas' as const, balances, receipts, survivorId: survivorId || null, matches }
  const versions = {
    tripId: trip.id,
    departure: trip.travelStart,
    zone: trip.departureTimezone,
    ledger,
    identities: rows.map((b) => [
      b.id,
      b.customerId,
      b.guestEmail,
      b.eligibilityStatus,
      b.declarations.locale,
      b.paymentRevision,
    ]),
    credits: credits.map((p) => [p.id, p.claimId, p.verifiedAt]),
    survivorEvidence,
  }

  async function post(actor: string, correctionId: string) {
    const receiptIds: string[] = [],
      forwardIds: string[] = []
    let effectiveSurvivor = survivorId || null
    // The duplicate points to the current survivor before that survivor is
    // itself replaced because its running total or allocation changed.
    for (const { receiptId: cashId, after } of receipts) {
      const base = { actorUserId: actor, flow: 'overseas' as const, cashId, correctionId }
      if (!after) {
        await retireCash(tx, { ...base, replacementId: survivorId, duplicate: true })
        continue
      }
      const booking = rows.find((b) => b.id === after.bookingId)!
      const claimId = randomUUID()
      const replacementId = await appendBookingCredit(
        tx,
        actor,
        booking,
        after,
        'correct-' + claimId,
        claimId,
        cashId,
      )
      await retireCash(tx, { ...base, replacementId })
      if (cashId === survivorId) effectiveSurvivor = replacementId
      receiptIds.push(replacementId)
      if (booking.guestEmail) {
        await queueGuestDocument(tx, booking, after.summary, replacementId)
        forwardIds.push(replacementId)
      }
    }
    for (const { bookingId, before, after, newStatus } of balances) {
      if (after.revision !== before.revision)
        await tx
          .update(bookings)
          .set({ status: newStatus, paymentRevision: after.revision, holdExpiresAt: null })
          .where(eq(bookings.id, bookingId))
    }
    return { receiptIds, forwardIds, survivorId: effectiveSurvivor }
  }
  return { impact, versions, post }
}
