import { createHash, randomUUID } from 'node:crypto'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { auditLog, tiomanActivities, tiomanParticipants, tiomanParties, type TiomanKind } from '@/db/schema'
import { lockInstructorCalendar, type CalendarTransaction } from './instructor-availability'
import { validEmail } from './registration-invitations'

type DiverDetails = { name: string; email: string }
type Entry = DiverDetails & { id: string }
type QuotedPlace = Entry & { priceMinor: number; depositMinor: number }
type PendingPlace = QuotedPlace & { partyId: string; holdOpen: boolean }
type Context = {
  rosterId: string
  activityId: string
  kind: TiomanKind
  startDay: string
  endDay: string
  confirmed: boolean
}

export type PublicRoster =
  | { status: 'unavailable' | 'paused' | 'submitted' }
  | {
      status: 'open'
      kind: TiomanKind
      startDay: string
      endDay: string
      places: QuotedPlace[]
      locked: DiverDetails[]
    }

export type RosterResponse = PublicRoster | { status: 'invalid' | 'review' | 'retry' | 'alreadySubmitted' }

async function rosterSnapshot(tx: CalendarTransaction, linkId: string) {
  const {
    rows: [context],
  } = await tx.execute<Context>(sql`
    SELECT r.id AS "rosterId", a.id AS "activityId", a.kind, a.start_day::text AS "startDay",
      a.end_day::text AS "endDay", a.instructor_confirmed_at IS NOT NULL AND a.shop_confirmed_at IS NOT NULL AS confirmed
    FROM tioman_rosters r JOIN tioman_activities a ON a.id=r.activity_id
    WHERE r.link_id=${linkId}`)
  if (!context) return null
  const scope = sql`p.roster_id=${context.rosterId} AND p.activity_id=${context.activityId} AND p.hold_status <> 'released'`
  const { rows: places } = await tx.execute<PendingPlace>(sql`
    SELECT s.id, s.party_id AS "partyId", coalesce(s.name,'') AS name, coalesce(s.email,'') AS email,
      s.price_minor AS "priceMinor", s.deposit_minor AS "depositMinor",
      p.hold_status='held' AND p.shop_hold_granted AND p.hold_deadline >=
      (statement_timestamp() AT TIME ZONE 'Asia/Kuala_Lumpur')::date AS "holdOpen"
    FROM tioman_roster_places s JOIN tioman_parties p ON p.id=s.party_id
    WHERE ${scope} ORDER BY s.allocation_order`)
  const { rows: locked } = await tx.execute<DiverDetails>(sql`
    SELECT d.name, coalesce(d.email,'') AS email FROM tioman_participants d JOIN tioman_parties p ON p.id=d.party_id
    WHERE ${scope} AND d.delivery_state='active' ORDER BY d.name, d.id`)
  return { context, places, locked }
}

function stateOf(snapshot: Awaited<ReturnType<typeof rosterSnapshot>>): PublicRoster {
  if (!snapshot) return { status: 'unavailable' }
  const { context, places, locked } = snapshot
  if (!places.length) return { status: locked.length ? 'submitted' : 'unavailable' }
  if (!context.confirmed || places.some((place) => !place.holdOpen)) return { status: 'paused' }
  return {
    status: 'open',
    kind: context.kind,
    startDay: context.startDay,
    endDay: context.endDay,
    places: places.map(({ id, name, email, priceMinor, depositMinor }) => ({
      id,
      name,
      email,
      priceMinor,
      depositMinor,
    })),
    locked,
  }
}

export async function readPublicRoster(tx: CalendarTransaction, linkId: string): Promise<PublicRoster> {
  return stateOf(await rosterSnapshot(tx, linkId))
}

function submittedEntries(input: unknown) {
  if (!Array.isArray(input) || !input.length || input.length > 1000) return null
  const seen = new Set<string>()
  const entries = new Map<string, DiverDetails>()
  for (const row of input) {
    if (
      !row ||
      typeof row.id !== 'string' ||
      !row.id ||
      row.id.length > 128 ||
      entries.has(row.id) ||
      typeof row.name !== 'string' ||
      typeof row.email !== 'string'
    )
      return null
    const name = row.name.trim(),
      email = row.email.trim(),
      normalized = email.toLowerCase()
    if (
      !name ||
      name.length > 200 ||
      /\p{Cc}/u.test(name + email) ||
      !validEmail(email) ||
      seen.has(normalized)
    )
      return null
    seen.add(normalized)
    entries.set(row.id, { name, email })
  }
  return entries
}

function submissionDigest(linkId: string, entries: Map<string, DiverDetails>) {
  const canonical = [...entries.keys()].sort().map((id) => {
    const { name, email } = entries.get(id)!
    return [id, name, email]
  })
  return createHash('sha256')
    .update(JSON.stringify([linkId, canonical]))
    .digest('hex')
}

export async function submitPublicRoster(
  tx: CalendarTransaction,
  linkId: string,
  input: unknown,
): Promise<RosterResponse> {
  await lockInstructorCalendar(tx)
  const snapshot = await rosterSnapshot(tx, linkId)
  const view = stateOf(snapshot)
  if (!snapshot || (view.status !== 'open' && view.status !== 'submitted')) return view

  const { context, places } = snapshot
  const entries = submittedEntries(input)
  if (!entries) return { status: view.status === 'submitted' ? 'alreadySubmitted' : 'invalid' }
  const digest = submissionDigest(linkId, entries)
  if (view.status === 'submitted') {
    // A retry still refers to the original submission if Iris later corrects a participant.
    const [receipt] = await tx
      .select({ id: auditLog.id })
      .from(auditLog)
      .where(
        and(
          eq(auditLog.entity, 'tioman_roster'),
          eq(auditLog.entityId, context.rosterId),
          eq(auditLog.action, 'tioman_roster_submitted'),
          sql`${auditLog.meta}->>'submissionDigest' = ${digest}`,
        ),
      )
      .limit(1)
    return { status: receipt ? 'submitted' : 'alreadySubmitted' }
  }
  if (entries.size !== places.length || places.some((place) => !entries.has(place.id)))
    return { status: 'invalid' }
  const emails = [...entries.values()].map((diver) => diver.email.toLowerCase())
  const rows = await tx
    .select({ id: tiomanParticipants.id })
    .from(tiomanParticipants)
    .where(
      sql`${tiomanParticipants.activityId}=${context.activityId}
      AND ${inArray(sql`lower(btrim(${tiomanParticipants.email}))`, emails)}`,
    )
    .limit(1)
  if (rows.length) return { status: 'review' }

  await tx.insert(tiomanParticipants).values(
    places.map((place) => ({
      ...entries.get(place.id)!,
      id: place.id,
      activityId: context.activityId,
      partyId: place.partyId,
      priceMinor: place.priceMinor,
      depositMinor: place.depositMinor,
    })),
  )
  await tx.execute(
    sql`DELETE FROM tioman_roster_places WHERE ${inArray(
      sql`id`,
      places.map((place) => place.id),
    )}`,
  )
  const partyIds = [...new Set(places.map((place) => place.partyId))]
  await tx
    .update(tiomanParties)
    .set({ version: sql`${tiomanParties.version}+1` })
    .where(inArray(tiomanParties.id, partyIds))
  await tx
    .update(tiomanActivities)
    .set({ version: sql`${tiomanActivities.version}+1` })
    .where(eq(tiomanActivities.id, context.activityId))
  await tx.insert(auditLog).values({
    id: randomUUID(),
    entity: 'tioman_roster',
    entityId: context.rosterId,
    action: 'tioman_roster_submitted',
    meta: { activityId: context.activityId, participantCount: places.length, submissionDigest: digest },
  })
  return { status: 'submitted' }
}
