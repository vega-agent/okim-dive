import { randomUUID } from 'node:crypto'
import { and, eq, inArray, isNull, sql } from 'drizzle-orm'
import {
  auditLog,
  customers,
  pointsLedger,
  settings,
  tiomanEntitlements as ent,
  tiomanParticipants as divers,
  users,
} from '@/db/schema'
import { lockInstructorCalendar, type CalendarTransaction } from './instructor-availability'
import { pendingClaimInvitation } from './tioman-claim-mail'
import { readTiomanCompletion } from './tioman-completion-facts'
import { cashAward } from './points-accounting'
import { awardExpiry } from './points-validity'
import { calculateTiomanAward } from './tioman-reward-rule'

/** The enclosing outcome, claim or identity-correction transaction already owns the activity lock. */
export async function issueMatchedTiomanEntitlement(
  tx: CalendarTransaction,
  participantId: string,
  now: Date,
  expected?: { customerId: string; userId: string },
) {
  const [pending] = await tx
    .select()
    .from(ent)
    .where(and(eq(ent.participantId, participantId), isNull(ent.issuedCustomerId)))
  if (
    !pending?.normalizedEmail ||
    !pending.claimDeadline ||
    !pending.expiresAt ||
    !pending.ruleSnapshot ||
    !pending.awardPoints
  )
    return false
  const email = pending.normalizedEmail
  const [account] = await tx
    .select({ customerId: customers.id })
    .from(customers)
    .innerJoin(users, eq(customers.userId, users.id))
    .where(
      and(
        sql`lower(btrim(${customers.email})) = ${email} AND lower(btrim(${users.email})) = ${email}`,
        isNull(customers.mergedInto),
        expected ? and(eq(customers.id, expected.customerId), eq(users.id, expected.userId)) : undefined,
        sql`${users.emailVerified} IS NOT NULL AND ${users.firstEmailVerifiedAt} <= ${pending.claimDeadline}
        AND ${users.firstEmailVerifiedAt} <= ${now}`,
        sql`NOT EXISTS (SELECT 1 FROM users u WHERE u.id <> ${users.id} AND lower(btrim(u.email)) = ${email})`,
        sql`NOT EXISTS (SELECT 1 FROM customers c WHERE c.id <> ${customers.id}
          AND (lower(btrim(c.email)) = ${email} OR c.user_id = ${users.id}))`,
        sql`EXISTS (SELECT 1 FROM tioman_participants d
        WHERE d.id = ${participantId} AND d.completed_at = ${pending.completedAt} AND d.attendance_state = 'completed'
          AND lower(btrim(d.email)) = ${email}
          AND NOT EXISTS (SELECT 1 FROM tioman_participants other WHERE other.activity_id = d.activity_id
            AND other.id <> d.id AND lower(btrim(other.email)) = ${email}))`,
      ),
    )
    .for('update', { of: customers })
  if (!account) return false
  const [locked] = await tx
    .select()
    .from(ent)
    .where(and(eq(ent.id, pending.id), isNull(ent.issuedCustomerId)))
    .for('update')
  if (!locked) return false
  const ledgerId = randomUUID()
  await tx.insert(pointsLedger).values({
    id: ledgerId,
    type: 'earned',
    createdAt: now,
    customerId: account.customerId,
    points: locked.awardPoints,
    expiresAt: locked.expiresAt,
    tiomanEntitlementId: locked.id,
    operationKey: 'tioman:earn:' + locked.id,
    ruleSnapshot: { ...locked.ruleSnapshot, allocations: locked.basis },
  })
  await tx
    .update(ent)
    .set({ issuedCustomerId: account.customerId, issuedLedgerId: ledgerId })
    .where(eq(ent.id, locked.id))
  return true
}

export async function ensureTiomanEntitlement(tx: CalendarTransaction, participantId: string, locale: 'en' | 'zh' = 'en') {
  const [existing] = await tx.select({ id: ent.id }).from(ent).where(eq(ent.participantId, participantId))
  if (existing) return
  const completion = await readTiomanCompletion(tx, participantId)
  if (!completion) return
  const rules = await tx.select().from(settings).where(inArray(settings.key, ['tioman_rewards', 'points_rules']))
  const policy = rules.find((row) => row.key === 'tioman_rewards')?.value ?? {}
  const pointsRules = rules.find((row) => row.key === 'points_rules')?.value
  const award = calculateTiomanAward(policy, completion.activityKind, completion.allocations, pointsRules)
  const { completedAt } = completion
  await tx.insert(ent).values({
    id: randomUUID(),
    participantId,
    completedAt,
    normalizedEmail: completion.email?.trim().toLowerCase() || null,
    ruleSnapshot: award?.ruleSnapshot ?? null,
    awardPoints: award?.awardPoints ?? 0,
    basis: award?.basis ?? [],
    expiresAt: award ? awardExpiry(completedAt, award.ruleSnapshot.expiryMonths) : null,
    claimDeadline: award ? awardExpiry(completedAt, 1) : null,
  })
  if (award && award.awardPoints > 0 && !(await issueMatchedTiomanEntitlement(tx, participantId, new Date()))) {
    await tx.update(ent).set({ claimInvitation: pendingClaimInvitation(locale) })
      .where(eq(ent.participantId, participantId))
  }
}

/** A contact correction can also resolve another diver's formerly shared address. */
export async function reconcilePreviousDiverEmail(tx: CalendarTransaction, activityId: string, email: string) {
  const pending = await tx
    .select({ id: divers.id })
    .from(divers)
    .innerJoin(ent, eq(ent.participantId, divers.id))
    .where(and(eq(divers.activityId, activityId), eq(ent.normalizedEmail, email), isNull(ent.issuedCustomerId)))
    .limit(2)
  if (pending.length === 1) await issueMatchedTiomanEntitlement(tx, pending[0].id, new Date())
}

/** An email sign-in may overlap an uncommitted completion. Wait for the outcome
 * transaction before probing pending claims. Routine My Okim reads can use the
 * indexed fast path below because they also serve as recovery. */
export async function claimTiomanAtVerification(
  tx: CalendarTransaction,
  customerId: string,
  verifiedUserId: string,
  now: Date,
) {
  await lockInstructorCalendar(tx)
  return claimEligibleTiomanAwards(tx, customerId, verifiedUserId, now)
}

/** Reconcile from a verified server-side identity. The common case (no pending
 * entitlement for this customer) takes only one indexed read and no locks. */
export async function claimEligibleTiomanAwards(
  tx: CalendarTransaction,
  customerId: string,
  verifiedUserId: string,
  now: Date,
) {
  const candidates = await tx
    .select({ participantId: ent.participantId })
    .from(customers)
    .innerJoin(users, eq(customers.userId, users.id))
    .innerJoin(ent, sql`${ent.normalizedEmail} = lower(btrim(${users.email}))`)
    .where(
      and(
        eq(customers.id, customerId),
        eq(users.id, verifiedUserId),
        isNull(customers.mergedInto),
        isNull(ent.issuedCustomerId),
        sql`${ent.awardPoints} > 0 AND ${ent.claimDeadline} >= ${users.firstEmailVerifiedAt}
        AND ${users.firstEmailVerifiedAt} <= ${now}`,
      ),
    )
    .orderBy(ent.participantId)
  if (!candidates.length) return 0
  await lockInstructorCalendar(tx)
  let issued = 0
  for (const { participantId } of candidates) {
    await tx.select({ id: divers.id }).from(divers).where(eq(divers.id, participantId)).for('update')
    if (await issueMatchedTiomanEntitlement(tx, participantId, now, { customerId, userId: verifiedUserId }))
      issued++
  }
  return issued
}

/** The refund transaction holds the activity and participant locks. Use the
 * original allocation's rate even if policy or other cash sources have changed. */
export async function correctTiomanSpendAward(
  tx: CalendarTransaction,
  participantId: string,
  allocationId: string,
  refundId: string,
  amountMinor: number,
  actorId: string,
) {
  const [original] = await tx.select().from(ent).where(eq(ent.participantId, participantId))
  if (original?.ruleSnapshot?.method !== 'floor_per_allocation') return
  const source = original.basis.find((line) => line.allocationId === allocationId)
  if (!source) return // A later allocation was never part of this award.
  const netMinor = source.netMinor - amountMinor
  const points = cashAward(netMinor, source.rateToMyr, original.ruleSnapshot.earnRmPerPoint).points
  const reduction = source.points - points
  const awardPoints = original.awardPoints - reduction
  if (original.issuedCustomerId)
    await tx
      .select({ id: customers.id })
      .from(customers)
      .where(eq(customers.id, original.issuedCustomerId))
      .for('update')
  const basis = original.basis.map((line) =>
    line.allocationId === allocationId
      ? { ...line, points, netMinor, refundedMinor: line.refundedMinor + amountMinor }
      : line,
  )
  await tx.update(ent).set({ basis, awardPoints }).where(eq(ent.id, original.id))
  if (reduction && original.issuedCustomerId && original.issuedLedgerId) {
    await tx.insert(pointsLedger).values({
      id: randomUUID(),
      customerId: original.issuedCustomerId,
      sourceLotId: original.issuedLedgerId,
      type: 'reversed',
      createdAt: new Date(),
      points: -reduction,
      operationKey: 'tioman:refund:' + refundId,
      expiresAt: original.expiresAt,
      ruleSnapshot: { ...original.ruleSnapshot, refundId, allocationId, rateToMyr: source.rateToMyr, netMinor },
    })
  }
  await tx.insert(auditLog).values({
    id: randomUUID(),
    actorUserId: actorId,
    entity: 'tioman_entitlement',
    entityId: original.id,
    action: 'tioman_award_refund',
    meta: { refundId, allocationId, previousPoints: original.awardPoints, awardPoints, amountMinor, netMinor },
  })
}
