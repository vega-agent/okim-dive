'use server'

import { createHash, randomUUID } from 'node:crypto'
import { and, eq, isNotNull, ne, sql } from 'drizzle-orm'
import { revalidatePath } from 'next/cache'
import { transactionDb } from '@/db'
import {
  auditLog,
  inquiries,
  tiomanActivities,
  tiomanChannels,
  tiomanInstructors,
  tiomanKinds,
  tiomanMutations,
  tiomanParticipants,
  tiomanParties,
  tiomanRosters,
  tiomanRosterPlaces,
  type TiomanChannel,
  type TiomanKind,
} from '@/db/schema'
import { requireInstructor } from './portal-actions'
import {
  lockInstructorCalendar,
  type CalendarConflict,
  type CalendarTransaction,
} from './instructor-availability'
import { confirmTiomanAssignment, tiomanRosterSize, updateTiomanPartyHold } from './tioman-bookings'
import { checked, email, holdDeadline, invalid, participants, Rejected, text, tiers, value } from './tioman-booking-input'
import { checkTiomanAddition, createRoster, manageRoster } from './tioman-roster-management'
import { requireLinkedRosterOwner } from './tioman-roster-owner'
import { tiomanInquiryKind } from './tioman-options'
import { classAttendanceRecorded } from './tioman-finance'

type Saved = { status: 'saved'; partyId: string; activityId: string; version: number }
export type TiomanResult =
  | Saved
  | { status: 'invalid'; field: string }
  | { status: 'stale' | 'reconfirm' }
  | { status: 'converted'; partyId: string; activityId: string }
  | { status: 'conflict'; conflicts: CalendarConflict[] }

async function mutate(
  operation: string,
  form: FormData,
  write: (tx: CalendarTransaction, actor: string) => Promise<TiomanResult>,
  ownerOnly = false,
): Promise<TiomanResult> {
  const actor = await requireInstructor()
  if (!transactionDb) throw Error('Database unavailable')
  const key = value(form, 'mutationKey')
  if (!key || key.length > 128) return { status: 'invalid', field: 'mutationKey' }
  const fields = Array.from(form.entries()).filter(([k]) => k !== 'mutationKey' && !k.startsWith('$ACTION_'))
  fields.sort(([a], [b]) => a.localeCompare(b))
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([operation, actor, fields]))
    .digest('hex')
  try {
    const result = await transactionDb.transaction(async (tx) => {
      await lockInstructorCalendar(tx)
      await requireLinkedRosterOwner(tx, ownerOnly, actor)
      const [previous] = await tx.select().from(tiomanMutations).where(eq(tiomanMutations.key, key))
      if (previous) {
        if (previous.fingerprint !== fingerprint) invalid('mutationKey')
        return { status: 'saved' as const, partyId: previous.partyId, activityId: previous.activityId, version: previous.version }
      }
      const result = await write(tx, actor)
      // Also roll back a newly entered delegate if any subsequent check fails.
      if (result.status !== 'saved') throw new Rejected(result)
      await tx
        .insert(tiomanMutations)
        .values({ key, fingerprint, partyId: result.partyId, activityId: result.activityId, version: result.version })
      return result
    })
    revalidatePath('/portal')
    return result
  } catch (error) {
    if (error instanceof Rejected) return error.result
    throw error
  }
}

async function assignment(tx: CalendarTransaction, form: FormData, actor: string, excludeActivityId?: string) {
  let instructorId = value(form, 'instructorId')
  if (instructorId === 'new') {
    const name = text(value(form, 'delegateName'), 200, 'delegateName')
    if (!name) invalid('delegateName')
    // All writers of delegate identities hold the same calendar lock.
    const [existing] = await tx
      .select({ id: tiomanInstructors.id })
      .from(tiomanInstructors)
      .where(sql`lower(${tiomanInstructors.name})=lower(${name})`)
      .limit(1)
    instructorId = existing?.id ?? randomUUID()
    if (!existing) await tx.insert(tiomanInstructors).values({ id: instructorId, name })
  }
  const fields = {
    instructorId,
    shop: text(value(form, 'shop'), 200, 'shop'),
    startDay: value(form, 'startDay'),
    endDay: value(form, 'endDay'),
  }
  const result = await confirmTiomanAssignment(
    tx,
    {
      ...fields,
      excludeActivityId,
      instructorConfirmed: checked(form, 'instructorConfirmed'),
      shopConfirmed: checked(form, 'shopConfirmed'),
    },
    actor
  )
  if (result.status !== 'ready') throw new Rejected(result)
  return { ...fields, ...result.confirmations }
}
async function activityForEdit(tx: CalendarTransaction, form: FormData) {
  const [activity] = await tx
    .select()
    .from(tiomanActivities)
    .where(eq(tiomanActivities.id, value(form, 'activityId')))
    .for('update')
  if (!activity) invalid('activityId')
  if (activity.version !== Number(value(form, 'expectedVersion'))) throw new Rejected({ status: 'stale' })
  return activity
}
async function reschedule(tx: CalendarTransaction, form: FormData, actor: string): Promise<TiomanResult> {
  const activity = await activityForEdit(tx, form)
  const [party] = await tx
    .select()
    .from(tiomanParties)
    .where(
      and(
        eq(tiomanParties.activityId, activity.id),
        ne(tiomanParties.holdStatus, 'released'),
        eq(tiomanParties.id, value(form, 'partyId'))
      )
    )
    .for('update')
  if (!party) invalid('partyId')
  const [linked] = await tx.select({id:tiomanParties.id}).from(tiomanParties)
    .where(and(eq(tiomanParties.activityId, activity.id), isNotNull(tiomanParties.rosterId))).limit(1)
  await requireLinkedRosterOwner(tx, Boolean(linked), actor)
  const [{attendance}] = await tx.select({attendance:classAttendanceRecorded}).from(tiomanActivities)
    .where(eq(tiomanActivities.id,activity.id))
  const materialFields = ['shop','startDay','endDay','instructorId'] as const
  if (attendance && materialFields.some(key => form.has(key) && value(form,key) !== activity[key]))
    invalid('attendanceHistory')
  // Preserve the original confirmations, including their actors and times, on a historical class.
  const changes = attendance ? {
    shop:activity.shop,startDay:activity.startDay,endDay:activity.endDay,instructorId:activity.instructorId,
  } : await assignment(tx, form, actor, activity.id)
  const capacity = form.has('capacity') ? Number(value(form, 'capacity')) : activity.capacity
  if (!Number.isSafeInteger(capacity) || capacity < 1 || capacity > 1000 || capacity < (await tiomanRosterSize(tx, activity.id)))
    invalid('capacity')
  const version = activity.version + 1
  await tx
    .update(tiomanActivities)
    .set({ ...changes, capacity, version })
    .where(eq(tiomanActivities.id, activity.id))
  const changedSpace =
    changes.shop !== activity.shop || changes.startDay !== activity.startDay || changes.endDay !== activity.endDay
  if (changedSpace) await tx.update(tiomanParticipants).set({placeSecuredAt:null})
    .where(eq(tiomanParticipants.activityId,activity.id))
  if (changedSpace) await tx.update(tiomanRosters).set({linkId:null}).where(eq(tiomanRosters.activityId, activity.id))
  const changedAssignment = changedSpace || activity.instructorId !== changes.instructorId
  const affectedParties = changedAssignment
    ? await tx
        .update(tiomanParties)
        .set({
          ...(changedSpace ? { holdStatus: 'quoted' as const, shopHoldGranted: false, holdDeadline: null } : {}),
          version: sql`${tiomanParties.version}+1`,
        })
        .where(and(eq(tiomanParties.activityId, activity.id), ne(tiomanParties.holdStatus, 'released')))
        .returning({ id: tiomanParties.id })
    : []
  await tx
    .insert(auditLog)
    .values({
      id: randomUUID(),
      actorUserId: actor,
      entity: 'tioman_activity',
      entityId: activity.id,
      action: 'tioman_rescheduled',
      meta: {
        previous: {
          capacity: activity.capacity,
          shop: activity.shop,
          instructorId: activity.instructorId,
          startDay: activity.startDay,
          endDay: activity.endDay,
        },
        current: {
          capacity,
          shop: changes.shop,
          instructorId: changes.instructorId,
          startDay: changes.startDay,
          endDay: changes.endDay,
        },
        affectedPartyIds: affectedParties.map((p) => p.id),
        version,
      },
    })
  return { status: 'saved', activityId: activity.id, partyId: party.id, version }
}

export async function saveTiomanBooking(form: FormData): Promise<TiomanResult> {
  return mutate('booking', form, async (tx, actor) => {
    const mode = value(form, 'mode')
    if (mode === 'reschedule') return reschedule(tx, form, actor)
    if (mode !== 'create' && mode !== 'join') invalid('mode')
    const sourceInquiryId = value(form, 'sourceInquiryId') || null
    const intakeChannel = value(form, 'intakeChannel') as TiomanChannel
    if (!tiomanChannels.includes(intakeChannel) || Boolean(sourceInquiryId) !== (intakeChannel === 'website'))
      invalid('intakeChannel')
    if (sourceInquiryId) {
      const [source] = await tx
        .select({ detail: inquiries.interestDetail })
        .from(inquiries)
        .where(eq(inquiries.id, sourceInquiryId))
        .for('update')
      if (!source || !tiomanInquiryKind(source.detail)) invalid('sourceInquiryId')
      const [converted] = await tx
        .select({ partyId: tiomanParties.id, activityId: tiomanParties.activityId })
        .from(tiomanParties)
        .where(eq(tiomanParties.sourceInquiryId, sourceInquiryId))
      if (converted) return { status: 'converted', ...converted }
    }
    const organiserName = text(value(form, 'organiserName'), 200, 'organiserName')
    const organiserEmail = email(value(form, 'organiserEmail'), 'organiserEmail')
    const organiserPhone = text(value(form, 'organiserPhone'), 60, 'organiserPhone')
    if (!organiserName) invalid('organiserName')
    if (!/^\+[1-9]\d{6,14}$/.test(organiserPhone.replace(/[ ()-]/g, ''))) invalid('organiserPhone')
    const deadline = holdDeadline(form)
    const existing = mode === 'join' ? await activityForEdit(tx, form) : null
    const kind = existing?.kind ?? (value(form, 'kind') as TiomanKind)
    if (!tiomanKinds.includes(kind)) invalid('kind')
    const organiserEntry = value(form, 'entryMode') === 'organiser'
    if (organiserEntry && !checked(form, 'shopHoldGranted')) invalid('shopHoldConfirmed')
    const divers = participants(form, kind, organiserEntry)
    const activityId = existing?.id ?? randomUUID()
    const version = existing ? existing.version + 1 : 1
    if (existing) {
      if (!checked(form, 'extraSpace')) invalid('extraSpace')
      if (existing.privateGroup && !checked(form, 'privateConsent')) invalid('privateConsent')
      await checkTiomanAddition(tx, existing, divers, organiserEntry)
      await tx.update(tiomanActivities).set({ version }).where(eq(tiomanActivities.id, activityId))
    } else {
      const capacity = Number(value(form, 'capacity'))
      if (!Number.isSafeInteger(capacity) || capacity < divers.length || capacity > 1000) invalid('capacity')
      const agreed = await assignment(tx, form, actor)
      await tx
        .insert(tiomanActivities)
        .values({
          id: activityId,
          kind,
          capacity,
          privateGroup: checked(form, 'privateGroup'),
          courseTiersMinor: tiers(form, kind),
          ...agreed,
        })
    }
    const partyId = randomUUID(),
      shopHoldGranted = checked(form, 'shopHoldGranted')
    const rosterId = organiserEntry ? await createRoster(tx, activityId) : null
    await tx
      .insert(tiomanParties)
      .values({
        id: partyId,
        activityId,
        intakeChannel,
        rosterId,
        sourceInquiryId,
        organiserName,
        organiserEmail,
        organiserPhone,
        holdStatus: shopHoldGranted ? 'held' : 'quoted',
        shopHoldGranted,
        holdDeadline: deadline,
      })
    if (organiserEntry) {
      await tx.insert(tiomanRosterPlaces).values(divers.map(d => ({ ...d, name: d.name || null, partyId })))
    } else {
      await tx.insert(tiomanParticipants).values(divers.map(d => ({ ...d, activityId, partyId })))
    }
    if (sourceInquiryId) await tx.update(inquiries).set({ status: 'handled' }).where(eq(inquiries.id, sourceInquiryId))
    await tx
      .insert(auditLog)
      .values({
        id: randomUUID(),
        actorUserId: actor,
        entity: 'tioman_party',
        entityId: partyId,
        action: existing ? 'tioman_party_joined' : 'tioman_party_created',
        meta: {
          activityId,
          sourceInquiryId,
          participantCount: divers.length,
          extraSpace: !!existing,
          privateConsent: !!existing?.privateGroup,
          version,
        },
      })
    return { status: 'saved', partyId, activityId, version }
  }, value(form, 'entryMode') === 'organiser')
}

export async function manageTiomanRoster(form: FormData): Promise<TiomanResult> {
  return mutate('organiser-roster', form, async (tx, actor) => {
    const activity = await activityForEdit(tx, form)
    return manageRoster(tx, actor, activity, form)
  }, true)
}

export async function changeTiomanHold(form: FormData): Promise<TiomanResult> {
  return mutate('hold', form, async (tx, actor) => {
    const action = value(form, 'action')
    if (action !== 'extend' && action !== 'release') invalid('action')
    return updateTiomanPartyHold(
      tx,
      {
        action,
        partyId: value(form, 'partyId'),
        expectedVersion: Number(value(form, 'expectedVersion')),
        expectedActivityVersion: Number(value(form, 'expectedActivityVersion')),
        deadline: value(form, 'deadline'),
        shopHoldConfirmed: checked(form, 'shopHoldConfirmed'),
      },
      actor
    )
  })
}
