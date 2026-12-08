'use server'

import { createHash } from 'node:crypto'
import { and, eq, sql } from 'drizzle-orm'
import { revalidatePath } from 'next/cache'
import { transactionDb } from '@/db'
import { auditLog } from '@/db/schema'
import { calendarDay, uuidKey } from './booking-lifecycle'
import { directoryMemberCtes } from './diver-directory'
import { registrationOwner } from './registration-owner'

type AwardInput = {
  key: string
  memberIds: string[]
  points: number
  expiryDate: string
  reason: string
}

export type ManualAwardResult =
  | { status: 'awarded'; count: number; total: number }
  | { status: 'ineligible'; ids: string[] }
  | { status: 'invalid' | 'conflict' | 'unauthorized' }

export async function readManualAwardReceipt(key: string) {
  const actor = await registrationOwner()
  if (!actor || !transactionDb) throw Error('Access unavailable')
  if (typeof key !== 'string' || !uuidKey(key)) throw Error('Invalid award key')
  const [receipt] = await transactionDb
    .select({ count: sql<number>`(${auditLog.meta}->>'count')::int`, total: sql<number>`(${auditLog.meta}->>'total')::bigint`.mapWith(Number) })
    .from(auditLog)
    .where(and(eq(auditLog.id, 'manual-points:' + key.toLowerCase()), eq(auditLog.actorUserId, actor)))
  return receipt ?? null
}

export async function searchAwardMembers(query: string, offset: number) {
  if (!(await registrationOwner()) || !transactionDb) throw Error('Access unavailable')
  if (typeof query !== 'string' || !Number.isSafeInteger(offset) || offset < 0) throw Error('Invalid search')
  const term = query.trim()
  const page = await transactionDb.execute(sql`
    WITH ${directoryMemberCtes()}
    SELECT id, name, email FROM members
    WHERE strpos(lower(name), lower(${term})) > 0 OR strpos(lower(email), lower(${term})) > 0
    ORDER BY lower(name), lower(email), id LIMIT 21 OFFSET ${offset}
  `)
  return {
    members: page.rows
      .slice(0, 20)
      .map((row) => ({ id: String(row.id), name: String(row.name), email: String(row.email) })),
    more: page.rows.length > 20,
  }
}

export async function awardManualPoints(input: AwardInput): Promise<ManualAwardResult> {
  const actor = await registrationOwner()
  if (!actor) return { status: 'unauthorized' }
  if (!transactionDb) throw Error('Database unavailable')
  if (
    !input ||
    typeof input.key !== 'string' ||
    !uuidKey(input.key) ||
    typeof input.expiryDate !== 'string' ||
    !calendarDay(input.expiryDate) ||
    !Number.isInteger(input.points) ||
    input.points <= 0 ||
    input.points > 2147483647 ||
    typeof input.reason !== 'string' ||
    !input.reason.trim() ||
    input.reason.trim().length > 500 ||
    !Array.isArray(input.memberIds) ||
    !input.memberIds.length ||
    input.memberIds.some((id) => typeof id !== 'string' || !id.trim())
  ) {
    return { status: 'invalid' }
  }
  const ids = Array.from(new Set(input.memberIds)).sort()
  if (ids.length !== input.memberIds.length || !Number.isSafeInteger(ids.length * input.points))
    return { status: 'invalid' }
  const reason = input.reason.trim()
  const key = input.key.toLowerCase()
  const receiptId = 'manual-points:' + key
  const digest = createHash('sha256')
    .update(JSON.stringify([ids, input.points, input.expiryDate, reason]))
    .digest('hex')
  const result = await transactionDb.transaction(async (tx): Promise<ManualAwardResult> => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${receiptId}, 0))`)
    const owner = await tx.execute(sql`
      SELECT id FROM users WHERE id=${actor} AND "emailVerified" IS NOT NULL FOR SHARE
    `)
    if (!owner.rows.length || actor !== process.env.OKIM_REGISTRATION_OWNER_USER_ID) return { status: 'unauthorized' }
    // A committed grant remains a success on retry, even after expiry or a recipient account change.
    const [receipt] = await tx.select().from(auditLog).where(eq(auditLog.id, receiptId))
    if (receipt) {
      if (receipt.actorUserId !== actor || receipt.meta?.digest !== digest) return { status: 'conflict' }
      return { status: 'awarded', count: Number(receipt.meta.count), total: Number(receipt.meta.total) }
    }

    // A customer can merge or a login can lose verification while Iris has the dialog open.
    // Lock both sides, then check the directory predicate in a fresh statement after any wait.
    const selected = sql`SELECT jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb)`
    const locked = await tx.execute(sql`
      SELECT c.id FROM customers c JOIN users u ON u.id=c.user_id
      WHERE c.id IN (${selected}) ORDER BY c.id FOR SHARE OF c, u
    `)
    const eligible = await tx.execute(sql`
      WITH ${directoryMemberCtes()} SELECT id FROM members WHERE id IN (${selected})
    `)
    const lockedIds = new Set(locked.rows.map((row) => row.id))
    const eligibleIds = new Set(eligible.rows.map((row) => row.id))
    const ineligible = ids.filter((id) => !lockedIds.has(id) || !eligibleIds.has(id))
    if (ineligible.length) return { status: 'ineligible', ids: ineligible }

    // The exclusive boundary is midnight after the selected Malaysia day, stored as UTC.
    const cutoff = new Date(Date.parse(input.expiryDate + 'T00:00:00+08:00') + 86_400_000)
    const issuedAt = new Date(Date.now())
    if (cutoff <= issuedAt) return { status: 'invalid' }
    await tx.execute(sql`
      INSERT INTO points_ledger (id, customer_id, type, points, created_at, expires_at, note, operation_key)
      SELECT 'PTS-' || gen_random_uuid(), member_id, 'manual', ${input.points},
        ${issuedAt.toISOString()}::timestamp, ${cutoff.toISOString()}::timestamp,
        ${reason}, ${receiptId} || ':' || member_id
      FROM (${selected}) AS selection(member_id)
    `)
    const count = ids.length
    const total = count * input.points
    await tx.insert(auditLog).values({
      id: receiptId,
      at: issuedAt,
      entity: 'manual_points_batch',
      entityId: key,
      actorUserId: actor,
      action: 'manual_points_awarded',
      meta: { digest, count, total },
    })
    return { status: 'awarded', count, total }
  })
  if (result.status === 'awarded') {
    revalidatePath('/portal')
    revalidatePath('/myokim')
  }
  return result
}
