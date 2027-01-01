'use server'

import { randomUUID } from 'node:crypto'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { db, transactionDb } from '@/db'
import { auditLog, inquiries, trips } from '@/db/schema'
import { requireInstructor } from './portal-actions'
import { revalidateTrip } from './revalidate-trip'
import { readPublishedTripOffers } from './trip-offer'
import {
  activeInterest, currentQueue, lockedWaitlist, saveWaitlist, turnExpiresAt,
  waitlistClosed, waitlistCutoff, waitlistSnapshot, waitlistToken, type Outcome,
} from './trip-waitlist'

export async function validateWaitlistInvite(slug: string, token: string) {
  if (typeof slug !== 'string' || !slug || typeof token !== 'string' || !/^[\w-]{43}$/.test(token)) return null
  const [offer] = await readPublishedTripOffers(slug, db, token)
  return offer?.invitation ?? null
}

export type WaitlistEntry = Pick<typeof inquiries.$inferSelect, 'id' | 'name' | 'email' | 'whatsapp' | 'locale'> & {
  tripId: string
  createdAt: string
  status: 'waiting' | 'offered' | 'closed' | Outcome['status']
  startsAt: string | null
  turnId: string | null
  expiresAt: string | null
  refreshAt: number | null
  contacts: { at: string; turnId: string | null }[]
  needsContact: boolean
  invitePath: string | null
  bookingId: string | null
}

// Never embed a shareable credential in the portal. Recheck the precise
// turn and current public sales rules only when an instructor asks to copy.
export async function getWaitlistLink(slug: string, entry: Pick<WaitlistEntry, 'tripId' | 'id' | 'turnId' | 'startsAt' | 'expiresAt'>) {
  await requireInstructor()
  if (!slug || !entry.turnId || !entry.startsAt || !entry.expiresAt) return null
  const token = waitlistToken(entry.tripId, { id: entry.id, turnId: entry.turnId, start: Date.parse(entry.startsAt) })
  const invite = await validateWaitlistInvite(slug, token)
  if (invite?.expiresAt !== entry.expiresAt) return null
  return new URL('/book/' + encodeURIComponent(slug) + '#waitlist=' + token, process.env.AUTH_URL).href
}

export async function getTripWaitlists(): Promise<WaitlistEntry[]> {
  await requireInstructor()
  if (!transactionDb) throw Error('Database unavailable')
  return transactionDb.transaction(async tx => {
    const requests = await tx.select().from(inquiries).where(eq(inquiries.interestDetail, 'waitlist'))
      .orderBy(inquiries.tripId, inquiries.createdAt, inquiries.id)
    const groups = new Map<string, typeof requests>()
    for (const row of requests) {
      if (!row.tripId) continue
      const group = groups.get(row.tripId) ?? []
      group.push(row)
      groups.set(row.tripId, group)
    }
    if (!groups.size) return []
    const ids = [...groups.keys()]
    const departures = await tx.select({ trip: trips, saved: waitlistSnapshot, cutoff: waitlistCutoff }).from(trips)
      .where(inArray(trips.id, ids)).orderBy(trips.id)
    const events = await tx.select({ meta: auditLog.meta }).from(auditLog)
      .where(and(eq(auditLog.entity, 'trip'), inArray(auditLog.entityId, ids),
        inArray(auditLog.action, ['waitlist_contacted', 'waitlist_allocated']))).orderBy(auditLog.at, auditLog.id)
    const contacts = new Map<string, WaitlistEntry['contacts']>()
    const outcomes = new Map<string, Outcome>()
    for (const { meta } of events) {
      if (typeof meta?.inquiryId === 'string' && typeof meta.at === 'string') {
        const history = contacts.get(meta.inquiryId) ?? []
        history.push({ at: meta.at, turnId: typeof meta.turnId === 'string' ? meta.turnId : null })
        contacts.set(meta.inquiryId, history)
      }
      if (Array.isArray(meta?.finished)) for (const row of meta.finished as Outcome[]) outcomes.set(row.id, row)
    }
    const now = Date.now()
    const entries: WaitlistEntry[] = []
    for (const { trip, saved, cutoff } of departures) {
      const rows = groups.get(trip.id)!
      const closed = waitlistClosed(trip, now)
      const queue = currentQueue(saved, now)
      const active = activeInterest(rows, queue)
      for (const result of queue.finished) outcomes.set(result.id, result)
      for (const row of rows) {
        const { id, name, email, whatsapp, locale, createdAt } = row
        const outcome = outcomes.get(id)
        const waiting = active.get(email.trim().toLowerCase()) === id
        const turn = waiting && !closed && trip.published && trip.status === 'open'
          ? queue.turns.find(t => t.id === id) : undefined
        const status = outcome?.status ?? (!waiting ? 'handled' : closed ? 'closed' : turn ? 'offered' : 'waiting')
        const history = contacts.get(id) ?? []
        const expiresAt = turn ? turnExpiresAt(turn, saved) : null
        entries.push({
          id, name, email, whatsapp, locale, tripId: trip.id, createdAt: createdAt.toISOString(),
          status,
          needsContact: status === 'offered' ? !history.some(c => c.turnId === turn?.turnId) : status === 'waiting' && !history.length,
          turnId: turn?.turnId ?? null,
          startsAt: turn ? new Date(turn.start).toISOString() : null,
          expiresAt,
          refreshAt: expiresAt ? Date.parse(expiresAt) : status === 'waiting' ? cutoff : null,
          invitePath: turn ? '/book/' + encodeURIComponent(trip.slug) + '#waitlist=' + waitlistToken(trip.id, turn) : null,
          contacts: history, bookingId: outcome?.bookingId ?? null,
        })
      }
    }
    return entries
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
}

export async function updateWaitlist(form: FormData): Promise<{ status: 'saved' | 'stale' }> {
  const actor = await requireInstructor()
  if (!transactionDb) throw Error('Database unavailable')
  const tripId = String(form.get('tripId') ?? '')
  const inquiryId = String(form.get('inquiryId') ?? '')
  const action = form.get('action')
  if (action !== 'contact' && action !== 'decline') return { status: 'stale' }
  const slug = await transactionDb.transaction(async tx => {
    const [trip] = await tx.select().from(trips).where(eq(trips.id, tripId)).for('update')
    if (!trip || waitlistClosed(trip, Date.now())) return null
    const state = await lockedWaitlist(tx, tripId)
    if (![...state.active.values()].includes(inquiryId)) return null
    const turn = state.queue.turns.find(t => t.id === inquiryId)
    if (form.get('turnId') !== (turn?.turnId ?? '')) return null
    if (form.get('startsAt') !== (turn ? new Date(turn.start).toISOString() : '')) return null
    if (action === 'contact') {
      await tx.insert(auditLog).values({ id: randomUUID(), actorUserId: actor, action: 'waitlist_contacted',
        entity: 'trip', entityId: tripId, at: sql`clock_timestamp()`, meta: { inquiryId, turnId: turn?.turnId, at: new Date(state.now).toISOString() } })
    } else {
      await saveWaitlist(tx, state, actor, state.queue.turns.length, { id: inquiryId, status: 'declined' })
    }
    return trip.slug
  })
  if (!slug) return { status: 'stale' }
  revalidateTrip(slug)
  return { status: 'saved' }
}
