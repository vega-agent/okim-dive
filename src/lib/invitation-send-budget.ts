import { createHash, randomUUID } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { auditLog, settings } from '@/db/schema'
import { deploymentInstructors, storedInstructors } from './instructor-access'
import type { PaymentTransaction } from './payment-queries'

const dailyLimit = 300
const hourlyLimit = 30
const instructorReserve = 5
const utcNow = sql`(statement_timestamp() AT TIME ZONE 'UTC')`

// One lock, acquired before taking the counting snapshot. Use database time after
// the lock wait, not the transaction start time or the application host's clock.
async function dailyAttempts(tx: PaymentTransaction) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('okim-invitation-mail-budget'))`)
  const [day] = await tx.select({ total: sql<number>`count(*)::int` }).from(auditLog)
    .where(sql`${auditLog.action} IN ('invitation_mail_attempt','transactional_mail_attempt')
      AND ${auditLog.at} >= ${utcNow} - interval '24 hours'`)
  return day.total
}

export async function reserveTransactionalSend(
  tx: PaymentTransaction, kind: 'booking' | 'overseas_document' | 'tioman_document', id: string,
) {
  if (await dailyAttempts(tx) >= dailyLimit - instructorReserve) return 'rate_limited'
  await tx.insert(auditLog).values({ id: randomUUID(), at: utcNow, entity: 'email', entityId: id,
    action: 'transactional_mail_attempt', meta: { kind } })
  return 'reserved'
}

async function listedInstructor(tx: PaymentTransaction, email: string) {
  if (deploymentInstructors().includes(email)) return true
  const [row] = await tx.select({ value: settings.value }).from(settings).where(eq(settings.key, 'instructor_emails'))
  return storedInstructors(row?.value).includes(email)
}

// Auth sign-in and registration share the verification cooldown. Registration,
// invitations and documents addressed to an instructor have no priority.
export async function reserveInvitationSend(
  tx: PaymentTransaction, input: string, purpose: 'invite' | 'verify' | 'sign_in', invitationId?: string,
) {
  const email = input.trim().toLowerCase()
  const kind = purpose === 'sign_in' ? 'verify' : purpose
  const recipient = createHash('sha256').update(email).digest('hex')
  const today = await dailyAttempts(tx)
  const [window] = await tx.select({
    total: sql<number>`count(*)::int`,
    extra: sql<number>`count(*) filter (where ${auditLog.meta}->>'hourlyExtra' = 'true')::int`,
    recipient: sql<number>`count(*) filter (where ${auditLog.entityId} = ${recipient})::int`,
    invitation: sql<number>`count(*) filter (where ${auditLog.meta}->>'invitationId' = ${invitationId ?? null})::int`,
    recent: sql<boolean>`coalesce(bool_or(${auditLog.entityId} = ${recipient} AND ${auditLog.meta}->>'kind' = ${kind}
      AND ${auditLog.at} >= ${utcNow} - interval '1 minute'), false)`,
  }).from(auditLog).where(sql`${auditLog.action} = 'invitation_mail_attempt'
    AND ${auditLog.at} >= ${utcNow} - interval '1 hour'`)
  if (window.recent) return 'cooldown'
  // Extra attempts age out independently. They must not occupy an ordinary
  // slot when an older ordinary attempt falls out of the rolling window.
  const hourlyExtra = window.total - window.extra >= hourlyLimit
  if (window.recipient >= 5 || window.invitation >= 10 ||
      (hourlyExtra && window.extra >= instructorReserve) || today >= dailyLimit) return 'rate_limited'
  if ((hourlyExtra || today >= dailyLimit - instructorReserve) &&
      (purpose !== 'sign_in' || !await listedInstructor(tx, email))) return 'rate_limited'
  await tx.insert(auditLog).values({ id: randomUUID(), at: utcNow, entity: 'email', entityId: recipient,
    action: 'invitation_mail_attempt', meta: { kind, invitationId, hourlyExtra } })
  return 'reserved'
}
