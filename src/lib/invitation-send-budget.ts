import { createHash, randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { auditLog } from '@/db/schema'
import type { PaymentTransaction } from './payment-queries'

// Share one rolling hourly budget across invitation and verification sends.
// Distinct cooldowns let the recipient request verification immediately after an invitation.
export async function reserveInvitationSend(tx: PaymentTransaction, email: string, kind: 'invite' | 'verify', invitationId?: string) {
  const recipient = createHash('sha256').update(email).digest('hex')
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('okim-invitation-mail-budget'))`)
  const [window] = await tx.select({
    total: sql<number>`count(*)::int`,
    recipient: sql<number>`count(*) filter (where ${auditLog.entityId} = ${recipient})::int`,
    invitation: sql<number>`count(*) filter (where ${auditLog.meta}->>'invitationId' = ${invitationId ?? null})::int`,
    recent: sql<boolean>`coalesce(bool_or(${auditLog.entityId} = ${recipient} AND ${auditLog.meta}->>'kind' = ${kind}
      AND ${auditLog.at} >= (now() AT TIME ZONE 'UTC') - interval '1 minute'), false)`,
  }).from(auditLog).where(sql`${auditLog.action} = 'invitation_mail_attempt'
    AND ${auditLog.at} >= (now() AT TIME ZONE 'UTC') - interval '1 hour'`)
  if (window.recent) return 'cooldown'
  if (window.total >= 30 || window.recipient >= 5 || window.invitation >= 10) return 'rate_limited'
  await tx.insert(auditLog).values({id:randomUUID(), at:new Date(), entity:'email', entityId:recipient, action:'invitation_mail_attempt', meta:{kind, invitationId}})
  return 'reserved'
}
