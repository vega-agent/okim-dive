import { randomUUID } from 'node:crypto'
import { and, eq, sql } from 'drizzle-orm'
import { Resend } from 'resend'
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
    from: process.env.EMAIL_FROM || 'Okim Dive <onboarding@resend.dev>',
    subject,
    text: message + '\n\n' + link.href,
  }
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
  const { status, attemptedAt = 0, firstAttemptAt = 0 } = invitation
  if (expectedKey === undefined && !['pending', 'sending'].includes(status)) return 'unavailable' as const
  if (status === 'sending' && now - attemptedAt < 60_000) return 'wait' as const
  const email = row.email
  if (
    !email ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
    email !== row.rosterEmail?.trim().toLowerCase() ||
    row.shared ||
    row.verified
  ) {
    await save({ ...invitation, status: 'check_email' })
    return 'unavailable' as const
  }

  // An automatic replay must never restart a provider attempt after its deduplication window.
  const interrupted = status === 'sending' || status === 'uncertain'
  const reuse = interrupted && now - firstAttemptAt < 24 * 3600_000 && invitation.payload?.to === email
  if (interrupted && !reuse && expectedKey === undefined) {
    await save({ ...invitation, status: 'uncertain' })
    return 'unavailable' as const
  }
  const payload = reuse ? invitation.payload! : invitationPayload(invitation.locale, email, row.deadline)
  if (!payload || (!localEmailsDisabled() && !process.env.RESEND_API_KEY)) {
    if (!interrupted) await save({ ...invitation, status: 'failed' })
    return 'unavailable' as const
  }
  const budget = await reserveInvitationSend(tx, email, 'invite', participantId)
  if (budget !== 'reserved') {
    // Keep the last delivery result and key if this was a resend or interrupted attempt.
    if (['pending', 'check_email', 'failed'].includes(status))
      await save({ ...invitation, status: 'rate_limited' })
    return 'wait' as const
  }
  const sending: TiomanClaimInvitation = {
    locale: invitation.locale,
    key: reuse ? invitation.key : randomUUID(),
    status: 'sending',
    firstAttemptAt: reuse ? firstAttemptAt : now,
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
  let status: TiomanClaimInvitation['status'] = 'suppressed'
  if (!localEmailsDisabled()) {
    try {
      const result = await new Resend(process.env.RESEND_API_KEY).emails.send(payload, {
        idempotencyKey: 'tioman-claim/' + sending.key,
      })
      status = result.data?.id ? 'accepted' : 'uncertain'
    } catch {
      status = 'uncertain'
    }
  }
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
