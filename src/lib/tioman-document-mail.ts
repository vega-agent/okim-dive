import { and, eq } from 'drizzle-orm'
import { Resend } from 'resend'
import { transactionDb } from '@/db'
import { tiomanDocumentMail as mail } from '@/db/schema'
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

// A replay can recover pending mail after a process exit. Every provider call for
// this document uses the same payload and key, including after a lost response.
export async function deliverTiomanDocument(id: string, retry = false) {
  if (!transactionDb) throw Error('Database unavailable')
  const message = await transactionDb.transaction(async (tx) => {
    const [row] = await tx.select().from(mail).where(eq(mail.id, id)).for('update')
    if (!row || ['accepted', 'suppressed', 'review'].includes(row.status)) return
    const now = new Date()
    if ((row.status === 'failed' || row.status === 'uncertain') && !retry) return
    if (row.status === 'sending' && row.attemptedAt && now.getTime() - row.attemptedAt.getTime() < 60_000) return
    // Once the provider key could expire, a lost acknowledgement needs Iris to check delivery.
    if (row.firstAttemptAt && now.getTime() - row.firstAttemptAt.getTime() >= 24 * 3600_000) {
      await tx.update(mail).set({ status: 'review' }).where(eq(mail.id, id))
      return
    }
    const recipient = row.recipient ?? irisMailbox()
    if (!recipient || (!localEmailsDisabled() && !process.env.RESEND_API_KEY)) {
      await tx.update(mail).set({ status: 'failed' }).where(eq(mail.id, id))
      return
    }
    const sender = row.sender ?? process.env.EMAIL_FROM ?? 'Okim Dive <onboarding@resend.dev>'
    const [claimed] = await tx
      .update(mail)
      .set({ recipient, sender, status: 'sending', attemptedAt: now, firstAttemptAt: row.firstAttemptAt ?? now })
      .where(eq(mail.id, id))
      .returning()
    return claimed
  })
  if (!message?.recipient || !message.sender || !message.attemptedAt) return
  const attemptedAt = message.attemptedAt
  let status: 'suppressed' | 'accepted' | 'uncertain' = 'suppressed'
  if (!localEmailsDisabled()) {
    try {
      const result = await new Resend(process.env.RESEND_API_KEY).emails.send(
        {
          from: message.sender,
          to: message.recipient,
          subject: message.subject,
          text: message.body,
        },
        { idempotencyKey: id },
      )
      status = result.error ? 'uncertain' : 'accepted'
    } catch {
      status = 'uncertain'
    }
  }
  await transactionDb.transaction((tx) =>
    tx
      .update(mail)
      .set({ status })
      .where(and(eq(mail.id, id), eq(mail.status, 'sending'), eq(mail.attemptedAt, attemptedAt))),
  )
}
