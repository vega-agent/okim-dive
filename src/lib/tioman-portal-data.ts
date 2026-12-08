import { asc, desc, eq, sql } from 'drizzle-orm'
import { transactionDb } from '@/db'
import {
  tiomanEntitlements as entitlement,
  tiomanVisits as visit,
  tiomanAllocations as allocation,
  tiomanTransfers as transfer,
  tiomanReceipts as receipt,
  tiomanRefunds as refund,
  tiomanActivities as a,
  tiomanInstructors as i,
  tiomanParticipants as d,
  tiomanParties as p,
} from '@/db/schema'
import { classAttendanceRecorded, tiomanAccountColumns } from './tioman-finance'
import type { TiomanClaimInvitation } from './tioman-claim-mail'
import { listTiomanDocuments } from './tioman-documents'
import { tiomanDocumentMail as mail } from '@/db/schema'
import { localCalendarDate } from './payment-schedule'

/** Called by the authenticated instructor portal after requirePortalSession. */
export async function readTiomanPortal() {
  if (!transactionDb) throw Error('Database unavailable')
  const [instructors, activities, parties, participants, sources, visits, documents, documentMail] = await transactionDb.transaction(
    async (db) =>
      Promise.all([
        db.select({ id: i.id, name: i.name, isIris: i.isIris }).from(i).orderBy(desc(i.isIris), asc(i.name)),
        db
          .select({
            id: a.id,
            kind: a.kind,
            shop: a.shop,
            instructorId: a.instructorId,
            privateGroup: a.privateGroup,
            courseTiersMinor: a.courseTiersMinor,
            capacity: a.capacity,
            attendanceRecorded: classAttendanceRecorded,
            startDay: a.startDay,
            endDay: a.endDay,
            version: a.version,
          })
          .from(a)
          .orderBy(desc(a.startDay), asc(a.id)),
        db
          .select({
            id: p.id,
            activityId: p.activityId,
            sourceInquiryId: p.sourceInquiryId,
            organiserName: p.organiserName,
            organiserEmail: p.organiserEmail,
            organiserPhone: p.organiserPhone,
            intakeChannel: p.intakeChannel,
            holdStatus: p.holdStatus,
            holdDeadline: p.holdDeadline,
            version: p.version,
          })
          .from(p)
          .orderBy(asc(p.organiserName), asc(p.id)),
        db
          .select({
            partyId: d.partyId,
            id: d.id,
            name: d.name,
            email: d.email,
            priceMinor: d.priceMinor,
            ...tiomanAccountColumns,
            reward: {
              id: entitlement.id,
              points: entitlement.awardPoints,
              deadline: entitlement.claimDeadline,
              issuedTo: entitlement.issuedCustomerId,
              invitationStatus: sql<TiomanClaimInvitation['status'] | null>`${entitlement.claimInvitation}->>'status'`,
              invitationKey: sql<string | null>`${entitlement.claimInvitation}->>'key'`,
              invitationRecipient: sql<string | null>`${entitlement.claimInvitation}->'payload'->>'to'`,
            },
            certificationReview: sql<string | null>`(select log.meta->>'reason' from audit_log log
              where log.entity='tioman_participant' and log.entity_id=${d.id}
                and log.action='tioman_certification_review' order by log.at desc limit 1)`,
            verificationClosed: sql<boolean>`now() > ${entitlement.claimDeadline}`,
            duplicateDiverEmail: sql<boolean>`exists (select 1 from tioman_participants other
              where other.activity_id = ${d.activityId} and other.id <> ${d.id}
                and lower(btrim(other.email)) = ${entitlement.normalizedEmail})`,

          })
          .from(d)
          .leftJoin(entitlement, eq(entitlement.participantId, d.id))
          .orderBy(asc(d.name), asc(d.id)),
        db
          .select({
            id: allocation.id,
            participantId: allocation.participantId,
            receiptId: receipt.id,
            payerName: transfer.payerName,
            bankDate: transfer.bankDate,
            reference: transfer.reference,
            amountMinor: allocation.amountMinor,
            returnedMinor:
              sql<number>`coalesce((select sum(${refund.amountMinor}) from ${refund} where ${refund.allocationId}=${allocation.id}),0)`.mapWith(
                Number,
              ),
          })
          .from(allocation)
          .innerJoin(transfer, eq(transfer.id, allocation.transferId))
          .innerJoin(receipt, eq(receipt.transferId, transfer.id))
          .orderBy(desc(transfer.bankDate), asc(allocation.id)),
        db
          .select({
            id: visit.id,
            participantId: visit.participantId,
            instructorId: visit.instructorId,
            startDay: visit.startDay,
            endDay: visit.endDay,
            shop: visit.shop,
            chargeMinor: visit.chargeMinor,
            deliveredAt: visit.deliveredAt,
            cancelledAt: visit.cancelledAt,
          })
          .from(visit)
          .orderBy(asc(visit.startDay), asc(visit.id)),
        listTiomanDocuments(db, {portal: true}),
        db.select({id: mail.id, status: mail.status, recipient: mail.recipient}).from(mail),
      ]),
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  )
  const byDiver = new Map<string, typeof sources>()
  for (const source of sources) {
    const list = byDiver.get(source.participantId) ?? []
    list.push(source)
    byDiver.set(source.participantId, list)
  }
  const visitsByDiver = new Map<string, typeof visits>()
  for (const visit of visits) {
    const list = visitsByDiver.get(visit.participantId) ?? []
    list.push(visit)
    visitsByDiver.set(visit.participantId, list)
  }
  type Diver = (typeof participants)[number] & { sources: typeof sources; visits: typeof visits }
  const roster = new Map<string, Diver[]>()
  for (const diver of participants) {
    const group = roster.get(diver.partyId) ?? []
    group.push({ ...diver, sources: byDiver.get(diver.id) ?? [], visits: visitsByDiver.get(diver.id) ?? [] })
    roster.set(diver.partyId, group)
  }
  const groups = new Map<string, ((typeof parties)[number] & { participants: Diver[] })[]>()
  for (const party of parties) {
    const group = groups.get(party.activityId) ?? []
    group.push({ ...party, participants: roster.get(party.id) ?? [] })
    groups.set(party.activityId, group)
  }
  const today = localCalendarDate(new Date(), 'Asia/Kuala_Lumpur')
  const overdueCount = parties.filter(
    (p) =>
      p.holdStatus === 'held' &&
      p.holdDeadline &&
      p.holdDeadline < today &&
      roster.get(p.id)?.some((d) => !d.placeSecuredAt),
  ).length
  const activityCards = activities.map((activity) => ({ ...activity, parties: groups.get(activity.id) ?? [] }))
  const pendingDivers = activityCards.reduce(
    (sum, activity) =>
      sum +
      activity.parties.reduce(
        (count, party) =>
          count +
          party.participants.filter((d) => {
            if (d.refundDueMinor > 0) return true
            if (
              party.holdStatus === 'released' ||
              ['withdrawn', 'supplier_cancelled'].includes(d.deliveryState) ||
              ['completed', 'no_show'].includes(d.attendanceState)
            )
              return false
            const visit = d.visits.find((v) => !v.cancelledAt && !v.deliveredAt)
            if (!visit && (d.attendanceState === 'needs_return' || d.deliveryState === 'reschedule_required'))
              return true
            return (
              (d.outstandingMinor > 0 && (visit?.startDay ?? activity.startDay) <= today) ||
              (visit?.endDay ?? activity.endDay) <= today
            )
          }).length,
        0,
      ),
    0,
  )
  return {
    instructors, documents, documentMail,
    pendingDivers,
    overdueCount,
    today,
    activities: activityCards,
  }
}
export type TiomanPortalData = Awaited<ReturnType<typeof readTiomanPortal>>
export type TiomanActivity = TiomanPortalData['activities'][number]
export type TiomanParty = TiomanActivity['parties'][number]
export type PortalInquiry = {
  id: string
  name: string
  email: string
  whatsapp: string | null
  preferredDates: string | null
  groupSize: number | null
  message: string
  status: string
  interest: string
  interestDetail: string | null
  tripTitle: { en: string; zh: string } | null
}
