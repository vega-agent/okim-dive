import { randomUUID } from 'node:crypto'
import { and, eq, sql } from 'drizzle-orm'
import { brevoSender, sendBrevoMail } from './brevo-mail'
import { transactionDb } from '@/db'
import { tiomanEntitlements as ent, tiomanParticipants as divers } from '@/db/schema'
import { lockInstructorCalendar, type CalendarTransaction } from './instructor-availability'
import { reserveInvitationSend } from './invitation-send-budget'
import { localEmailsDisabled } from './local-email-gate'

type Payload = { to: string; from: string; subject: string; text: string }
export type TiomanClaimInvitation = {
  key: string
  locale: 'en' | 'zh'
  status:
    'pending' | 'check_email' | 'rate_limited' | 'sending' | 'uncertain' | 'failed' | 'accepted' | 'suppressed'
  provider?: 'brevo'
  payload?: Payload
  firstAttemptAt?: number
  attemptedAt?: number
}

export function pendingClaimInvitation(locale: 'en' | 'zh'): TiomanClaimInvitation {
  return { key: randomUUID(), locale, status: 'pending' }
}

function invitationPayload(locale: 'en' | 'zh', email: string, deadline: Date): Payload | null {
  let link: URL
  try {
    link = new URL('/myokim', process.env.AUTH_URL || process.env.NEXT_PUBLIC_SITE_URL)
  } catch {
    return null
  }
  const zh = locale === 'zh'
  const date = deadline.toLocaleString(zh ? 'zh-CN' : 'en-GB', {
    dateStyle: 'long',
    timeStyle: 'medium',
    hourCycle: 'h23',
    timeZone: 'Asia/Kuala_Lumpur',
  })
  const subject = zh ? '领取你的刁曼岛潜水积分' : 'Claim your Tioman dive points'
  const message = zh
    ? `请使用收到此邮件的邮箱登录我的 Okim，并在马来西亚时间 ${date} 前完成邮箱验证，即可领取本次刁曼岛活动的积分。`
    : `To claim your points for your Tioman activity, sign in to My Okim with this email address and verify it by ${date} (Malaysia time).`
  return {
    to: email,
    from: brevoSender()?.email ?? '',
    subject,
    text: message + '\n\n' + link.href,
  }
}

// The previous sender could replace 'sending' with a preflight failure
// while retaining the old attempt and payload. Never treat that as a safe retry.
export function claimDelivery(status: TiomanClaimInvitation['status'], legacyAttempt: boolean) {
  if (legacyAttempt && !['accepted', 'suppressed', 'sending'].includes(status)) return 'uncertain'
  return status === 'failed' ? 'not_sent' : status
}

type SendResult = 'done' | 'unavailable' | 'wait'

// Completion, contact corrections, refunds, and verification use the same calendar lock.
// Commit the send reservation before contacting the provider, and fence its response by attempt key.
async function reserveClaimMail(tx: CalendarTransaction, participantId: string, expectedKey?: string) {
  await lockInstructorCalendar(tx)
  const [row] = await tx
    .select({
      invitation: ent.claimInvitation,
      email: ent.normalizedEmail,
      deadline: ent.claimDeadline,
      issued: ent.issuedCustomerId,
      points: ent.awardPoints,
      rosterEmail: divers.email,
      shared: sql<boolean>`exists (select 1 from tioman_participants other where other.activity_id = ${divers.activityId}
      and other.id <> ${divers.id} and lower(btrim(other.email)) = ${ent.normalizedEmail})`,
      verified: sql<boolean>`exists (select 1 from users u where lower(btrim(u.email)) = ${ent.normalizedEmail}
      and u."emailVerified" is not null)`,
    })
    .from(ent)
    .innerJoin(divers, eq(divers.id, ent.participantId))
    .where(eq(ent.participantId, participantId))
  const invitation = row?.invitation
  const now = Date.now()
  if (
    !invitation ||
    row.issued ||
    !row.points ||
    !row.deadline ||
    row.deadline.getTime() < now ||
    (expectedKey !== undefined && expectedKey !== invitation.key)
  )
    return 'unavailable' as const
  const scope = eq(ent.participantId, participantId)
  const save = (state: TiomanClaimInvitation) => tx.update(ent).set({ claimInvitation: state }).where(scope)
  const { status, attemptedAt = 0 } = invitation
  if (expectedKey === undefined && !['pending', 'sending'].includes(status)) return 'unavailable' as const
  if (status === 'sending' && now - attemptedAt < 60_000) return 'wait' as const
  const legacyAttempt = invitation.provider !== 'brevo' &&
    (invitation.firstAttemptAt != null || invitation.attemptedAt != null || !!invitation.payload)
  if (!['pending','accepted','suppressed','not_sent','rate_limited','check_email'].includes(claimDelivery(status, legacyAttempt)))
    return 'unavailable' as const
  const email = row.email
  if (
    !email ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
    email !== row.rosterEmail?.trim().toLowerCase() ||
    row.shared ||
    row.verified
  ) {
    await save({ ...invitation, key: randomUUID(), provider: 'brevo', status: 'check_email' })
    return 'unavailable' as const
  }

  const payload = invitationPayload(invitation.locale, email, row.deadline)
  if (!payload || (!localEmailsDisabled() && !payload.from)) {
    await save({ ...invitation, key: randomUUID(), provider: 'brevo', status: 'failed' })
    return 'unavailable' as const
  }
  const budget = await reserveInvitationSend(tx, email, 'invite', participantId)
  if (budget !== 'reserved') {
    // Keep the last delivery result and key if this was a resend.
    if (['pending', 'check_email', 'failed'].includes(status))
      await save({ ...invitation, key: randomUUID(), provider: 'brevo', status: 'rate_limited' })
    return 'wait' as const
  }
  const sending: TiomanClaimInvitation = {
    locale: invitation.locale,
    provider: 'brevo',
    key: randomUUID(),
    status: 'sending',
    firstAttemptAt: now,
    attemptedAt: now,
    payload,
  }
  await save(sending)
  return { sending, payload }
}

export async function deliverTiomanClaimInvitation(
  participantId: string,
  expectedKey?: string,
): Promise<SendResult> {
  if (!transactionDb) throw Error('Database unavailable')
  const reservation = await transactionDb.transaction((tx) => reserveClaimMail(tx, participantId, expectedKey))
  if (typeof reservation === 'string') return reservation
  const { sending, payload } = reservation
  const result = await sendBrevoMail(payload, sending.key)
  const status = result === 'throttled' ? 'rate_limited' : result
  await transactionDb.transaction((tx) =>
    tx
      .update(ent)
      .set({ claimInvitation: { ...sending, status } })
      .where(
        and(
          eq(ent.participantId, participantId),
          sql`${ent.claimInvitation}->>'key' = ${sending.key}
      and ${ent.claimInvitation}->>'status' = 'sending' and ${ent.claimInvitation}->>'attemptedAt' = ${String(sending.attemptedAt)}`,
        ),
      ),
  )
  return 'done'
}
