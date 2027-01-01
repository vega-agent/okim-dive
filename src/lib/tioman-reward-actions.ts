'use server'

import { randomUUID } from 'node:crypto'
import { and, eq, sql } from 'drizzle-orm'
import { revalidatePath } from 'next/cache'
import { transactionDb } from '@/db'
import {
  auditLog,
  customers,
  tiomanActivities as activities,
  tiomanEntitlements as ent,
  tiomanParticipants as divers,
  tiomanParties,
} from '@/db/schema'
import { requireInstructor } from './portal-actions'
import { requireLinkedRosterOwner } from './tioman-roster-owner'
import { validEmail } from './registration-invitations'
import { lockInstructorCalendar } from './instructor-availability'
import { deliverTiomanClaimInvitation, pendingClaimInvitation } from './tioman-claim-mail'
import { issueMatchedTiomanEntitlement, reconcilePreviousDiverEmail } from './tioman-rewards'

export async function correctTiomanRewardEmail(form: FormData) {
  const actor = await requireInstructor()
  if (!transactionDb) throw Error('Database unavailable')
  const participantId = String(form.get('participantId') ?? '')
  const activityId = String(form.get('activityId') ?? '')
  const version = Number(form.get('expectedVersion'))
  const email = String(form.get('participantEmail') ?? '')
    .trim()
    .toLowerCase()
  if (!validEmail(email) || email.includes(';') || String(form.get('confirmedParticipantEmail') ?? '').trim().toLowerCase() !== email)
    return { status: 'invalid' as const }
  const result = await transactionDb.transaction(async (tx) => {
    await lockInstructorCalendar(tx)
    const [activity] = await tx
      .select({ version: activities.version })
      .from(activities)
      .where(eq(activities.id, activityId))
      .for('update')
    if (!activity || activity.version !== version) return { status: 'stale' as const }
    const [diver] = await tx
      .select({
        email: divers.email, rosterId:tiomanParties.rosterId, issued: ent.issuedCustomerId, deadline: ent.claimDeadline,
        points: ent.awardPoints, invitation: ent.claimInvitation,
      })
      .from(divers)
      .innerJoin(ent, eq(ent.participantId, divers.id))
      .innerJoin(tiomanParties, eq(tiomanParties.id, divers.partyId))
      .where(and(eq(divers.id, participantId), eq(divers.activityId, activityId)))
      .for('update', { of: divers })
    if (!diver?.deadline) return { status: 'invalid' as const }
    await requireLinkedRosterOwner(tx, Boolean(diver.rosterId), actor)
    if (diver.issued) return { status: 'issued' as const }
    // The reserved worker can still submit its original payload after a pause.
    // This calendar lock also serializes claim reservations and corrections.
    const previousEmail = diver.email?.trim().toLowerCase()
    if (previousEmail !== email && diver.invitation?.status === 'sending') return { status: 'sending' as const }

    // Match the customer-before-entitlement lock order used by redemption and issuance.
    await tx
      .select({ id: customers.id })
      .from(customers)
      .where(sql`lower(btrim(${customers.email})) IN (${email}, ${diver.email?.trim().toLowerCase() ?? ''})`)
      .orderBy(customers.id)
      .for('update')
    if (diver.email !== email) {
      await tx.update(divers).set({ email }).where(eq(divers.id, participantId))
      await tx.update(ent).set({ normalizedEmail: email }).where(eq(ent.participantId, participantId))
      await tx.insert(auditLog).values({
        id: randomUUID(),
        actorUserId: actor,
        action: 'tioman_reward_email_corrected',
        entity: 'tioman_participant',
        entityId: participantId,
        meta: { before: diver.email, after: email },
      })
      await tx
        .update(activities)
        .set({ version: version + 1 })
        .where(eq(activities.id, activityId))
    }
    if (previousEmail && previousEmail !== email) await reconcilePreviousDiverEmail(tx, activityId, previousEmail)
    const now = new Date()
    const issued = await issueMatchedTiomanEntitlement(tx, participantId, now)
    if (diver.invitation && previousEmail !== email && !issued && diver.points > 0 && diver.deadline >= now) {
      await tx.update(ent).set({ claimInvitation: pendingClaimInvitation(diver.invitation.locale) })
        .where(eq(ent.participantId, participantId))
      return { status: 'saved' as const, sendCorrection: true }
    }
    return { status: 'saved' as const, sendCorrection: false }
  })
  if (result.status === 'saved') {
    if (result.sendCorrection) await deliverTiomanClaimInvitation(participantId)
    revalidatePath('/portal')
    return { status: 'saved' as const }
  }
  return result
}

/** A disputed certification needs a human decision about points and redemption. */
export async function flagTiomanCertification(form: FormData) {
  const actor = await requireInstructor()
  if (!transactionDb) throw Error('Database unavailable')
  const reason = String(form.get('reason') ?? '').trim()
  const id = String(form.get('participantId') ?? '')
  const activityId = String(form.get('activityId') ?? '')
  if (!reason || reason.length > 500) return { status: 'invalid' as const }
  const result = await transactionDb.transaction(async (tx) => {
    const [diver] = await tx
      .select({ kind: activities.kind, state: divers.attendanceState })
      .from(divers)
      .innerJoin(activities, eq(divers.activityId, activities.id))
      .where(and(eq(divers.id, id), eq(divers.activityId, activityId)))
      .for('update', { of: divers })
    if (!diver || diver.kind === 'fun_dive' || diver.state !== 'completed') return { status: 'invalid' as const }
    const [existing] = await tx
      .select({ id: auditLog.id })
      .from(auditLog)
      .where(
        and(
          eq(auditLog.entity, 'tioman_participant'),
          eq(auditLog.entityId, id),
          eq(auditLog.action, 'tioman_certification_review'),
        ),
      )
      .limit(1)
    if (!existing)
      await tx.insert(auditLog).values({
        id: randomUUID(),
        actorUserId: actor,
        entity: 'tioman_participant',
        entityId: id,
        action: 'tioman_certification_review',
        meta: { reason },
      })
    return { status: 'flagged' as const }
  })
  if (result.status === 'flagged') revalidatePath('/portal')
  return result
}

export async function resendTiomanClaimInvitation(participantId: string, expectedKey: string) {
  await requireInstructor()
  if (!participantId || !expectedKey) return 'unavailable'
  const result = await deliverTiomanClaimInvitation(participantId, expectedKey)
  revalidatePath('/portal')
  return result
}
