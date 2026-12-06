import { and, eq, sql } from 'drizzle-orm'
import { Resend } from 'resend'
import { transactionDb } from '@/db'
import { bookings, invoices, overseasGuestClaims, overseasGuestMail as mail, payments, trips } from '@/db/schema'
import { reserveInvitationSend } from './invitation-send-budget'
import { localEmailsDisabled } from './local-email-gate'
import { receiptReference } from './payment-documents'
import type { PaymentTransaction } from './payment-queries'
import type { BookingPaymentSummary } from './payment-schedule'

type GuestBooking = typeof bookings.$inferSelect
const irisAddress = () => process.env.IRIS_DOCUMENT_EMAIL?.trim() || null

export async function queueGuestDocument(tx: PaymentTransaction, booking: GuestBooking, summary: BookingPaymentSummary, paymentId?: string) {
  if (!booking.guestEmail) return
  const t = (en: string, zh: string) => booking.declarations.locale === 'zh' ? zh : en
  const money = (minor: number) => booking.currency + ' ' + (minor / 100).toFixed(2)
  const kind = paymentId ? 'receipt' : 'invoice'
  let subject: string
  const details = [String(booking.declarations.name), booking.guestEmail, booking.id]
  let netReceived = summary.netReceivedMinor
  let outstanding = summary.outstandingMinor
  if (paymentId) {
    const [p] = await tx.select().from(payments).where(eq(payments.id, paymentId))
    if (!p?.receiptNo || !p.receiptSnapshot) throw Error('Missing guest receipt')
    const snapshot = p.receiptSnapshot
    netReceived = Number(snapshot.netReceivedMinor)
    outstanding = Number(snapshot.outstandingMinor)
    subject = (p.kind === 'refund' ? t('Refund receipt ', '退款收据 ') : t('Receipt ', '收据 ')) + receiptReference(p.receiptNo)
    details.push(t('Recorded ', '登记时间 ') + String(snapshot.recordedAt),
      t('Total received ', '累计已收 ') + money(Number(snapshot.grossReceivedMinor)), t('Total refunded ', '累计已退 ') + money(Number(snapshot.refundedMinor)))
    details.push(String(snapshot.paidOn), (p.kind === 'refund' ? t('Refunded ', '已退款 ') : t('Received ', '已收款 ')) + booking.currency + ' ' + p.amount)
    for (const part of snapshot.allocations as {kind:string; position:number; amountMinor:number}[]) {
      details.push((part.kind === 'final' ? t('Final payment', '尾款') : t('Deposit ', '订金 ') + part.position) + ' · ' + money(part.amountMinor))
    }
  } else {
    const [{invoice, trip}] = await tx.select({invoice:invoices,trip:trips}).from(invoices)
      .innerJoin(trips, eq(trips.id, booking.productId)).where(eq(invoices.bookingId, booking.id))
    details.push(t(trip.titleEn, trip.titleZh || trip.titleEn), t('Issued ', '开具日期 ') + invoice.issuedAt.toISOString().slice(0,10))
    subject = t('Invoice ', '发票 ') + invoice.number
    details.push(t('Trip price ', '行程价格 ') + money(summary.originalPriceMinor), t('Points discount ', '积分抵扣 ') + money(summary.discountMinor))
    for (const stage of summary.stages) details.push((stage.kind === 'final' ? t('Final payment', '尾款') : t('Deposit ', '订金 ') + stage.position) + ' · ' + money(stage.payableMinor))
  }
  details.push(t('Net received ', '实收净额 ') + money(netReceived), t('Outstanding ', '待付 ') + money(outstanding))
  await tx.insert(mail).values({ id: kind + ':' + (paymentId ?? booking.id), bookingId: booking.id, kind,
    recipient: irisAddress(), subject, body: [subject, ...details].join('\n') })
}

export async function queueGuestInvitation(tx: PaymentTransaction, booking: GuestBooking, deadline: Date) {
  const zh = booking.declarations.locale === 'zh'
  const date = deadline.toLocaleString(zh ? 'zh-CN' : 'en-GB', { timeZone: 'Asia/Kuala_Lumpur', hourCycle: 'h23', dateStyle: 'long', timeStyle: 'medium' })
  const subject = zh ? '领取你的 Okim 积分' : 'Claim your Okim Points'
  const body = zh ? `请在马来西亚时间 ${date} 前使用此预订邮箱登录并完成验证，以领取 ${booking.id} 的积分。\n/myokim` :
    `To claim the points for ${booking.id}, sign in to My Okim and verify this booking email by ${date} (Malaysia time).\n/myokim`
  await tx.insert(mail).values({ id: 'invitation:' + booking.id, bookingId: booking.id, kind: 'invitation', recipient: booking.guestEmail, subject, body })
}

// Commit the financial operation and the message together, then contact the provider.
// A stale attempt reuses its provider key. An explicit resend starts a new attempt.
export async function deliverGuestMail(id: string, resend = false) {
  if (!transactionDb) return
  const row = await transactionDb.transaction(async tx => {
    const [item] = await tx.select().from(mail).where(eq(mail.id, id)).for('update')
    if (!item) return
    const age = item.attemptedAt ? Date.now() - item.attemptedAt.getTime() : Infinity
    if (item.status === 'sending' && age < 60_000) return
    if (item.status !== 'pending' && item.status !== 'sending' && (!resend || age < 60_000)) return
    if (item.kind === 'invitation') {
      const [claim] = await tx.select({ id: bookings.id }).from(bookings)
        .innerJoin(overseasGuestClaims, eq(overseasGuestClaims.bookingId, bookings.id))
        .where(and(eq(bookings.id, item.bookingId), sql`${bookings.customerId} IS NULL AND ${overseasGuestClaims.deadline} >= now()`))
      if (!claim || !item.recipient) return
      if (await reserveInvitationSend(tx, item.recipient, 'invite') !== 'reserved') {
        await tx.update(mail).set({status:'rate_limited'}).where(eq(mail.id, id))
        return
      }
    }
    const [claimed] = await tx.update(mail).set({ status: 'sending', attemptedAt: new Date(),
      recipient: item.recipient ?? irisAddress(), attempt: item.status === 'sending' ? item.attempt : item.attempt + 1 }).where(eq(mail.id, id)).returning()
    return claimed
  })
  if (!row) return
  let status = 'failed'
  if (row.recipient) {
    if (localEmailsDisabled()) status = 'suppressed'
    else if (process.env.RESEND_API_KEY) {
      try {
        const { error } = await new Resend(process.env.RESEND_API_KEY).emails.send({
          from: process.env.EMAIL_FROM ?? 'Okim Dive <onboarding@resend.dev>', to: row.recipient,
          subject: row.subject,
          text: row.kind === 'invitation'
            ? row.body.replace(/\n\/myokim$/, '\n' + new URL('/myokim', process.env.AUTH_URL ?? process.env.NEXT_PUBLIC_SITE_URL).href)
            : row.body,
        }, { idempotencyKey: row.id + '-' + row.attempt })
        if (!error) status = 'accepted'
      } catch { /* The portal retains the document and offers a retry. */ }
    }
  }
  await transactionDb.update(mail).set({ status }).where(and(eq(mail.id, id), eq(mail.attempt, row.attempt)))
}
