import { receiptReference } from '@/lib/payment-documents'
import { cashKey, evidenceHint, type BankEvidence } from '@/lib/payment-evidence'
import type { CorrectionImpact, SavedCorrection } from '@/lib/payment-correction-actions'
import { tiomanReceipts } from '@/db/schema'
import { guestMailRevision, guestMailStatus } from '@/lib/overseas-guest-mail'
import { currentGuestMail } from '@/lib/payment-history'
import { instructorAccess } from '@/lib/instructor-access'
import { registrationOwner } from '@/lib/registration-owner'
import { requirePortalSession } from '@/lib/portal-session'
import { getTripWaitlists } from '@/lib/trip-waitlist-actions'
import { missingAcknowledgment } from '@/lib/booking-notifications'
import { readPaymentBooks } from '@/lib/payment-queries'
import { readIssuedTiomanLots } from '@/lib/tioman-issued-lots'
import { isScheduledDeparture } from '@/lib/trip-sales'
import { displayRedemptionPointsPerRm, maximumRedeemablePoints, readEarnRmPerPoint, readRedemptionRate, spendablePoints } from '@/lib/points-accounting'
import { localCalendarDate, maximumDiscountMinor } from '@/lib/payment-schedule'
import {readTiomanPortal} from '@/lib/tioman-portal-data'
import {tiomanInquiryKind} from '@/lib/tioman-options'
import { db } from '@/db'
import { auditLog, inquiries, pointsLedger, customers, trips, settings, policyVersions, tripMessages, messageReads } from '@/db/schema'
import { bookingDeparture, messageReach, slotsConsumed } from '@/lib/trip-display'
import DiverUpdates from '@/components/diver-updates'
import { overseasGuestClaims, overseasGuestMail, users } from '@/db/schema'
import { desc, eq, isNull, ne, or } from 'drizzle-orm'
import PortalView from '@/components/portal-view'
import '../../../styles/portal-tabs.css'

export const dynamic = 'force-dynamic'
export default async function PortalPage() {
  await requirePortalSession()
  if (!db) throw new Error('Database unavailable')
  const isOwner = Boolean(await registrationOwner())
  const [book, queue, ledger, customerRows, tripRows, settingRows, policyRows, messageRows, readRows, auditRows, tioman, guestMail, claims, tiomanIds, peerPrivacyRows, waitlists] = await Promise.all([
    readPaymentBooks({ instructor: true }), db.select({id:inquiries.id,name:inquiries.name,email:inquiries.email,whatsapp:inquiries.whatsapp,certification:inquiries.certification,preferredDates:inquiries.preferredDates,groupSize:inquiries.groupSize,interest:inquiries.interest,interestDetail:inquiries.interestDetail,message:inquiries.message,status:inquiries.status,tripId:inquiries.tripId}).from(inquiries)
      .where(or(isNull(inquiries.interestDetail), ne(inquiries.interestDetail, 'waitlist'))),
    db.select().from(pointsLedger).orderBy(desc(pointsLedger.createdAt), desc(pointsLedger.id)),
    db.select({ id: customers.id, name: customers.name }).from(customers),
    db.select().from(trips),
    db.select().from(settings).where(isOwner ? undefined : eq(settings.key, 'points_rules')),
    isOwner ? db.select({ id: policyVersions.id, kind: policyVersions.kind, version: policyVersions.version, effectiveAt: policyVersions.effectiveAt, createdBy: policyVersions.createdBy }).from(policyVersions) : [],
    db.select({ id: tripMessages.id, tripId: tripMessages.tripId, audience:tripMessages.audience, updatedAt:tripMessages.updatedAt }).from(tripMessages).where(isNull(tripMessages.deletedAt)),
    db.select().from(messageReads),
    db.select().from(auditLog).orderBy(desc(auditLog.at),desc(auditLog.id)),readTiomanPortal(isOwner),
    db.select({ id: overseasGuestMail.id, bookingId: overseasGuestMail.bookingId, kind: overseasGuestMail.kind,
      revision: guestMailRevision, attempt: overseasGuestMail.attempt, status: overseasGuestMail.status, recipient: overseasGuestMail.recipient }).from(overseasGuestMail).where(currentGuestMail),
    db.select({ bookingId: overseasGuestClaims.bookingId, deadline: overseasGuestClaims.deadline }).from(overseasGuestClaims),
    isOwner ? db.select({ id: tiomanReceipts.id, cashId: tiomanReceipts.transferId }).from(tiomanReceipts) : [],
    // Peers can check the accepted privacy version on a booking without receiving editor metadata.
    isOwner ? [] : db.select({ id: policyVersions.id, version: policyVersions.version })
      .from(policyVersions).where(eq(policyVersions.kind, 'privacy')),
    getTripWaitlists(),
  ])
  const { bookings: manifest, summaries, payments: receipts } = book
  const privacyVersions = new Map((isOwner ? policyRows.filter(p => p.kind === 'privacy') : peerPrivacyRows).map(p => [p.id, p.version]))
  const customerNames = Object.fromEntries(customerRows.map(c => [c.id, c.name]))
  const tripTitles = Object.fromEntries(tripRows.map(t => [t.id, { en: t.titleEn, zh: t.titleZh }]))
  const settingValue = (key: string) => settingRows.find(s => s.key === key)?.value as Record<string, unknown> | undefined
  const pointsRules = { welcomeExpiryMonths: 12, expiryMonths: 12, capPct: 20, ...settingValue('points_rules') }
  const redemptionRate = readRedemptionRate(pointsRules)
  const welcomePolicy = settingValue('tioman_rewards')
  function fixedAward(kind: 'open_water' | 'advanced_open_water') {
    const amount = welcomePolicy?.[kind]
    return typeof amount === 'number' && Number.isInteger(amount) && amount > 0 ? amount : null
  }
  const operationalPoints = { earnRmPerPoint: readEarnRmPerPoint(pointsRules), capPct: Number(pointsRules.capPct) }
  const tripSample = Object.fromEntries(tripRows.map(t => [t.id, t.sample]))
  const latestChange = new Map<string,typeof auditRows[number]>()
  const responses = new Set(auditRows.filter(a=>a.action==='postponement_response').map(a=>a.id))
  for(const row of auditRows)if(row.action==='trip_dates_changed'&&!latestChange.has(row.entityId))latestChange.set(row.entityId,row)
  function pendingChange(bookingId:string,tripId:string){
    const change=latestChange.get(tripId),meta=change?.meta
    if(!change||!Array.isArray(meta?.bookingIds)||!meta.bookingIds.includes(bookingId)||responses.has('postponement-'+change.id+'-'+bookingId))return null
    const asDate=(value:unknown,zone:unknown)=>typeof value==='string'&&typeof zone==='string'?localCalendarDate(new Date(value),zone):null
    return {id:change.id,oldStart:asDate(meta.oldStart,meta.oldZone),oldEnd:asDate(meta.oldEnd,meta.oldZone),newStart:asDate(meta.newStart,meta.newZone),newEnd:asDate(meta.newEnd,meta.newZone)}
  }
  const issued = await readIssuedTiomanLots(db, ledger)
  const completedByCustomer = new Map<string, Set<string>>()
  for (const booking of manifest) {
    if (!booking.customerId || booking.status !== 'completed') continue
    const ids = completedByCustomer.get(booking.customerId) ?? new Set<string>()
    ids.add(booking.id)
    completedByCustomer.set(booking.customerId, ids)
  }
  const redeemedIds = new Set(ledger.filter(entry => entry.type === 'redeemed').map(entry => entry.bookingId))
  const paidIds = new Set(receipts.map(receipt => receipt.bookingId))
  const lots = new Map<string, typeof ledger>()
  for (const row of ledger) {
    const group = lots.get(row.customerId) ?? []
    group.push(row)
    lots.set(row.customerId, group)
  }
  const now = new Date()
  const available = new Map(Array.from(lots, ([id, rows]) => [id, spendablePoints(rows, completedByCustomer.get(id) ?? new Set(), now, issued.entitlementIds).available]))
  const tripById = new Map(tripRows.map(trip => [trip.id, trip]))
  function redemptionFor(booking: typeof manifest[number]) {
    const trip = tripById.get(booking.productId)
    const summary = summaries.get(booking.id)
    if (!booking.customerId || !trip?.travelStart || booking.productType !== 'trip' || !isScheduledDeparture(trip) || trip.status !== 'open' || trip.travelStart <= now || !summary || summary.discountMinor ||
        booking.status !== 'awaiting_deposit' || booking.eligibilityStatus === 'declined' || booking.cancelledAt || booking.completedAt ||
        booking.cancellationKind || redeemedIds.has(booking.id) || paidIds.has(booking.id)) return null
    const finalMinor = summary.stages[summary.stages.length - 1].amountMinor
    const capMinor = maximumDiscountMinor(summary.originalPriceMinor, finalMinor, Number(pointsRules.capPct))
    const availablePoints = available.get(booking.customerId) ?? 0
    const maximumPoints = maximumRedeemablePoints(availablePoints, capMinor, redemptionRate, trip.rmRate)
    return maximumPoints ? { revision: summary.revision, availablePoints, maximumPoints, finalMinor, redemptionRate, rmRate: trip.rmRate } : null
  }
  // Show the action from booking facts alone. Only the requested preview checks account identity and history.
  function canLinkMember(b: typeof manifest[number]) {
    const trip = tripById.get(b.productId)
    if (!b.guestEmail || b.customerId || b.status !== 'awaiting_deposit' || b.eligibilityStatus !== 'approved' ||
        !trip?.published || trip.status !== 'open' || !isScheduledDeparture(trip) || b.productType !== 'trip' ||
        paidIds.has(b.id) || redeemedIds.has(b.id) || (b.holdExpiresAt && b.holdExpiresAt <= now)) return false
    const departure = bookingDeparture(trip)
    return !!departure && departure.start > localCalendarDate(now, trip.departureTimezone)
  }
  const deadlines = new Map(claims.map(c => [c.bookingId, c.deadline]))
  const receiptCounts = new Map<string, number>()
  // Only project receipt references and the owner's review notes. Never serialize
  // the audit payload, bank records, fingerprints or signed confirmation tokens.
  function ownerCorrections() {
    if (!isOwner) return null
    const events = new Map(auditRows.map(row => [row.id, row]))
    const linked = [
      ...receipts.map(p => ({ id: p.id, key: cashKey('overseas', p.id) })),
      ...tiomanIds.map(r => ({ id: r.id, key: cashKey('tioman', r.cashId) })),
    ].flatMap(({ id, key }) => {
      const pointer = events.get(key)?.meta?.key
      if (typeof pointer !== 'string') return []
      const bank = events.get(pointer)?.meta?.evidence as BankEvidence | undefined
      if (!bank) return []
      return [{ id, hint: evidenceHint(bank) }]
    })
    const history = auditRows.flatMap(row => {
      if (row.action !== 'payment_corrected') return []
      const { impact, reason, result } = row.meta as { impact: CorrectionImpact; reason: string; result: SavedCorrection }
      return [{
        at: row.at.toISOString(), reason,
        withdrawn: impact.receipts.map(r => ({
          number: receiptReference(r.receiptNo), mail: r.mailStatus,
          name: 'payerName' in r.before ? r.before.payerName :
            ('customerName' in r.before && typeof r.before.customerName === 'string' && r.before.customerName) || r.before.bookingId,
        })),
        currentIds: [...new Set([...result.receiptIds, ...(result.survivorId ? [result.survivorId] : [])])],
      }]
    })
    return { linked: Object.fromEntries(linked.map(r => [r.id, r.hint])), history }
  }
  const data = {
    asOf: now.getTime(),
    corrections: ownerCorrections(),
    operationalPoints,
    manifest: manifest.map(b => ({ ...b,
      canLinkMember: canLinkMember(b),
      acceptedAt: b.acceptedAt?.toISOString() ?? null,
      privacyVersion: typeof b.declarations.privacyVersionId === 'string'
        ? privacyVersions.get(b.declarations.privacyVersionId) ?? null : null,
      guestMail: guestMail.filter(m => m.bookingId === b.id).map(m => ({ ...m, status: guestMailStatus(m) })), claimDeadline: deadlines.get(b.id)?.toISOString(), redemption: redemptionFor(b), pendingChange:pendingChange(b.id,b.productId), customerName: (b.guestEmail ? String(b.declarations.name) : customerNames[b.customerId ?? '']) || b.id, tripTitle: tripTitles[b.productId] ?? null, sample: tripSample[b.productId] ?? false, holdExpiresAt: b.holdExpiresAt?.toISOString() ?? null, summary: summaries.get(b.id) ?? null,
      paymentToday: b.departureTimezone ? localCalendarDate(new Date(), b.departureTimezone) : null })),
    tioman,
    queue: queue.filter(i=>i.status==='new' || tiomanInquiryKind(i.interestDetail)).map(({tripId,...i}) => ({ ...i, tripTitle: tripId ? tripTitles[tripId] ?? null : null })),
    ledger: ledger.map(e => ({
      id: e.id, type: e.type, points: e.points, rmAmount: e.rmAmount, rateSnapshot: e.rateSnapshot,
      customerName: customerNames[e.customerId] || e.customerId,
      tiomanKind: issued.kindByLot.get(e.id) ?? issued.kindByLot.get(e.sourceLotId ?? '') ?? null,
      ...(e.type === 'manual' && {
        awardedAt: e.createdAt.toISOString(), expiresAt: e.expiresAt?.toISOString(),
        ...(isOwner && { reason: e.note }),
      }),
    })),
    receipts: receipts.filter(row => row.verifiedAt && row.receiptNo).map(row => {
      const number = (receiptCounts.get(row.bookingId) ?? 0) + 1
      receiptCounts.set(row.bookingId, number)
      return { id: row.id, reference: receiptReference(row.receiptNo!), bookingId: row.bookingId, amount: row.amount, currency: row.currency, kind: row.kind, number,
        paidOn: typeof row.receiptSnapshot?.paidOn === 'string' ? row.receiptSnapshot.paidOn : null,
        refundableMinor: Array.from(book.sourceBalances.get(row.bookingId)?.get(row.id)?.values() ?? []).reduce((sum, amount) => sum + amount, 0),
      }
    }),
    trips: tripRows.map(t => {
      const tripBookings = manifest.filter(b => b.productId === t.id && b.productType === 'trip')
      const statuses = tripBookings.map(b => b.status)
      const msgs = messageRows.filter(m => m.tripId === t.id)
      const msgIds = new Set(msgs.map(m => m.id))
      const reach = Object.values(messageReach(msgs,tripBookings,readRows.filter(r => msgIds.has(r.messageId))))
      return {
        id: t.id, slug: t.slug, salesMode:t.salesMode, status: t.status, published: t.published, sample: t.sample,
        titleEn: t.titleEn, titleZh: t.titleZh,
        departureTimezone: t.departureTimezone,
        travelStart: t.travelStart?.toISOString() ?? null, travelEnd: t.travelEnd?.toISOString() ?? null,
        capacity: t.capacity, consumed: slotsConsumed(statuses), bookingCount: statuses.length,
        waitlist: waitlists.filter(entry => entry.tripId === t.id).map(({ invitePath: _path, ...entry }) => entry),
        confirmedCount: tripBookings.filter(b => ['deposit_verified', 'confirmed', 'completed'].includes(b.status)).length,
        completedCount: tripBookings.filter(b => b.status === 'completed').length,
        messagesPublished: msgs.length, messagesSeen: reach.reduce((n,m)=>n+m.seen,0),
        messagesSeenTotal: reach.reduce((n,m)=>n+m.total,0),
        messageGuests: new Set(reach.flatMap(m=>m.guestIds)).size,
      }
    }),
    administration: isOwner ? {
      settings: {
        pointsRules: { ...operationalPoints, redeemPointsPerRm: displayRedemptionPointsPerRm(redemptionRate), welcomeExpiryMonths: Number(pointsRules.welcomeExpiryMonths), expiryMonths: Number(pointsRules.expiryMonths) },
        welcomePoints: { openWater: fixedAward('open_water'), advancedOpenWater: fixedAward('advanced_open_water') },
        publicWhatsApp: String(settingValue('public_whatsapp')?.number ?? ''),
        defaultRmRate: Number(settingValue('default_rm_rate')?.value ?? 1),
        instructorAccess: instructorAccess(settingRows.find(row => row.key === 'instructor_emails')),
        paymentInstructions: {
          en: String(settingValue('payment_instructions')?.en ?? ''),
          zh: String(settingValue('payment_instructions')?.zh ?? ''),
          sample: settingValue('payment_instructions')?.sample !== false,
        },
      },
      policies: policyRows.map(p => ({ kind: p.kind, version: p.version, effectiveAt: p.effectiveAt.toISOString(), createdBy: p.createdBy })),
    } : null,
  }
  const alerts = auditRows.filter(a => (a.meta as Record<string, unknown> | null)?.notifyIris === true)
  const actors = new Map((await db.select().from(users)).map(u=>[u.id,u.name || u.email]))
  const bookingContext = Object.fromEntries(manifest.map(b => [b.id, {
    customerName: (b.guestEmail ? String(b.declarations.name) : customerNames[b.customerId ?? '']) || b.id,
    tripTitle: tripTitles[b.productId] ?? null,
    sample: tripSample[b.productId] ?? false,
  }]))
  const alertRows = alerts.map(a => ({
    id: a.id, entityId: a.entityId, action: a.action,
    actorName: actors.get(a.actorUserId ?? '') ?? '',
    at: a.at.toISOString(),
    context: bookingContext[a.entityId] ?? null,
    old: (a.meta as Record<string, unknown>)?.old ?? null,
    new: (a.meta as Record<string, unknown>)?.new ?? null,
  }))
  const acknowledged = new Set(auditRows.filter(a => a.action === 'booking_acknowledgment').map(a => a.entityId))
  for (const b of manifest) {
    const missing = missingAcknowledgment(b, acknowledged.has(b.id), now.getTime())
    if (missing) alertRows.push({ id: 'ack-' + b.id, entityId: b.id, action: missing.action,
      actorName: '', at: missing.at.toISOString(), context: bookingContext[b.id], old: null, new: null })
  }
  alertRows.sort((a,b) => b.at.localeCompare(a.at))
  return <PortalView key={isOwner ? 'owner' : 'shared'} data={JSON.parse(JSON.stringify(data))} updates={<DiverUpdates alerts={alertRows} />} />
}
