import { currentCash } from './payment-history'
import { and, eq, getTableColumns, sql } from 'drizzle-orm'
import { brevoSender, sendBrevoMail } from './brevo-mail'
import { reserveTransactionalSend } from './invitation-send-budget'
import { transactionDb } from '@/db'
import { auditLog, tiomanDocumentMail as mail, tiomanReceipts } from '@/db/schema'
import type { CalendarTransaction } from './instructor-availability'
import { localEmailsDisabled } from './local-email-gate'
import {
  documentLabels,
  documentMoney,
  type TiomanDocumentFacts,
  type TiomanDocumentKind,
} from './tioman-document-format'

const irisMailbox = () => process.env.IRIS_DOCUMENT_EMAIL?.trim() || null

export async function queueTiomanDocument(
  tx: CalendarTransaction,
  input: {
    id: string
    activityId: string
    number: string
    kind: TiomanDocumentKind
    facts: TiomanDocumentFacts
    contact: string | null
    locale: FormDataEntryValue | null
  },
) {
  const { facts, kind, number } = input
  const locale = input.locale === 'zh' ? 'zh' : 'en'
  const labels = documentLabels(kind, locale)
  const subject = 'Okim Dive · ' + labels.title + ' ' + number
  const body = [
    subject,
    labels.name + ' · ' + facts.name,
    input.contact,
    labels.date + ' · ' + facts.date,
    facts.reference && labels.reference + ' · ' + facts.reference,
    ...facts.lines.map((line) => line[locale] + ' · ' + documentMoney(line.amountMinor)),
    labels.total + ' · ' + documentMoney(facts.totalMinor),
  ]
    .filter(Boolean)
    .join('\n')
  await tx
    .insert(mail)
    .values({ id: input.id, activityId: input.activityId, recipient: irisMailbox(), subject, body })
}

// The old sender could turn an interrupted submission into 'failed' on
// missing configuration. A timestamped failure needs evidence for this exact
// attempt. The existing status constraint has no separate state for throttling.
const failurePrefix = 'tioman-mail-not-sent:'
export const documentFailure = sql<string | null>`case when ${mail.status} = 'failed' then (
  select a.meta->>'reason' from audit_log a where a.action = 'tioman_mail_not_sent'
    and a.id = ${failurePrefix} || ${sql`${mail.id}`} || ':' ||
      (extract(epoch from ${mail.attemptedAt}) * 1000)::bigint::text
) end`

async function recordFailure(
  tx: CalendarTransaction,
  id: string,
  at: Date,
  reason: 'not_sent' | 'rate_limited',
) {
  await tx
    .insert(auditLog)
    .values({
      id: failurePrefix + id + ':' + at.getTime(),
      entity: 'email',
      entityId: id,
      action: 'tioman_mail_not_sent',
      meta: { reason },
    })
}

export function documentDelivery(
  row: Pick<typeof mail.$inferSelect, 'id' | 'status' | 'attemptedAt' | 'firstAttemptAt' | 'recipient'> & {
    failure: string | null
  },
) {
  const attempted = row.attemptedAt || row.firstAttemptAt
  let status: string = row.status
  if (row.status === 'failed') {
    status = attempted ? 'review' : 'not_sent'
    if (row.failure === 'not_sent' || row.failure === 'rate_limited') status = row.failure
  } else if (row.status === 'pending' && attempted) status = 'review'
  const revision = row.id + ':' + status + ':' + (row.attemptedAt?.getTime() ?? 0)
  return { id: row.id, recipient: row.recipient, status, revision }
}

// A replay may recover pending mail, never take over an in-flight attempt.
export async function deliverTiomanDocument(id: string, expectedRevision?: string) {
  if (!transactionDb) throw Error('Database unavailable')
  const message = await transactionDb.transaction(async (tx) => {
    const [row] = await tx
      .select({ ...getTableColumns(mail), failure: documentFailure })
      .from(mail)
      .where(eq(mail.id, id))
      .for('update')
    if (!row) return
    const { status, revision } = documentDelivery(row)
    if (expectedRevision !== undefined && expectedRevision !== revision) return
    if (status === 'accepted' || status === 'suppressed') return
    if (status !== 'pending' && expectedRevision === undefined) return 'unconfirmed' as const
    if (!['pending', 'not_sent', 'rate_limited', 'uncertain'].includes(status)) return 'unconfirmed' as const
    // Read again after locking the outbox. A waiting retry must see retirement.
    if (!id.startsWith('tioman-refund-') && !id.startsWith('tioman-invoice-')) {
      const [current] = await tx
        .select({ id: tiomanReceipts.id })
        .from(tiomanReceipts)
        .where(and(eq(tiomanReceipts.id, id), currentCash('tioman', tiomanReceipts.transferId)))
      if (!current) return
    }
    if (status === 'uncertain') {
      await tx.update(mail).set({ status: 'review' }).where(eq(mail.id, id))
      return 'unconfirmed' as const
    }
    const recipient = row.recipient ?? irisMailbox()
    const sender = brevoSender()?.email ?? null
    const now = new Date(Math.max(Date.now(), (row.attemptedAt?.getTime() ?? 0) + 1))
    const missing = !recipient || (!localEmailsDisabled() && !sender)
    if (missing && !row.attemptedAt && !row.firstAttemptAt) {
      await tx.update(mail).set({ status: 'failed' }).where(eq(mail.id, id))
      return 'unconfirmed' as const
    }
    if (
      missing ||
      (!localEmailsDisabled() && (await reserveTransactionalSend(tx, 'tioman_document', id)) !== 'reserved')
    ) {
      await tx.update(mail).set({ status: 'failed', attemptedAt: now }).where(eq(mail.id, id))
      await recordFailure(tx, id, now, missing ? 'not_sent' : 'rate_limited')
      return 'unconfirmed' as const
    }
    const [claimed] = await tx
      .update(mail)
      .set({
        recipient,
        sender,
        status: 'sending',
        attemptedAt: now,
        firstAttemptAt: row.firstAttemptAt ?? now,
      })
      .where(eq(mail.id, id))
      .returning()
    return claimed
  })
  if (message === 'unconfirmed') return message
  if (!message?.recipient || !message.attemptedAt) return
  const attemptedAt = message.attemptedAt
  const result = await sendBrevoMail({
    to: message.recipient,
    subject: message.subject,
    text: message.body,
  })
  const status = result === 'throttled' ? 'failed' : result
  return transactionDb.transaction(async (tx) => {
    const [saved] = await tx
      .update(mail)
      .set({ status })
      .where(and(eq(mail.id, id), eq(mail.status, 'sending'), eq(mail.attemptedAt, attemptedAt)))
      .returning({ id: mail.id })
    if (saved && status === 'failed')
      await recordFailure(tx, id, attemptedAt, result === 'throttled' ? 'rate_limited' : 'not_sent')
    if (!saved || (status !== 'accepted' && status !== 'suppressed')) return 'unconfirmed' as const
  })
}
