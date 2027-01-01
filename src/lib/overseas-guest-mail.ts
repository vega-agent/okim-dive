import { currentCash } from './payment-history'
import { and, eq, getTableColumns, sql } from 'drizzle-orm'
import { brevoSender, sendBrevoMail } from './brevo-mail'
import { transactionDb } from '@/db'
import { bookings, invoices, overseasGuestClaims, overseasGuestMail as mail, payments, trips } from '@/db/schema'
import { reserveInvitationSend, reserveTransactionalSend } from './invitation-send-budget'
import { confirmedGuestAddress } from './overseas-guest-identity'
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
  let outstanding: number | null = summary.outstandingMinor
  if (paymentId) {
    const [p] = await tx.select().from(payments).where(and(eq(payments.id, paymentId), eq(payments.bookingId, booking.id), currentCash('overseas', payments.id)))
    if (!p?.receiptNo || !p.receiptSnapshot) throw Error('Missing guest receipt')
    const snapshot = p.receiptSnapshot
    netReceived = Number(snapshot.netReceivedMinor)
    // A refund decreases net receipts without creating a new payment request.
    outstanding = p.kind === 'refund' ? null : Number(snapshot.outstandingMinor)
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
  details.push(t('Net received ', '实收净额 ') + money(netReceived))
  if (outstanding !== null) details.push(t('Outstanding ', '待付 ') + money(outstanding))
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

// Include the forwarding text so correcting the guest contact invalidates an old
// form even when the recipient is still Iris. Only the revision reaches the client.
export const guestMailRevision = sql<string>`encode(sha256(convert_to(jsonb_build_array(
  ${mail.id}, ${mail.status}, ${mail.attempt}, ${mail.recipient}, ${mail.subject}, ${mail.body}
)::text, 'UTF8')), 'hex')`

// A legacy interrupted invitation could be relabelled as rate-limited on takeover.
export function guestMailStatus(item: Pick<typeof mail.$inferSelect, 'status' | 'kind' | 'attempt'>) {
  if (item.status === 'failed' ||
    (item.kind === 'invitation' && item.status === 'rate_limited' && item.attempt > 0)) return 'review'
  return item.status
}

// Commit the financial operation and the message together, then contact the provider.
// A payment receipt stays in flight until its worker finishes or delivery is reconciled.
export async function deliverGuestMail(id: string, expectedRevision?: string) {
  if (!transactionDb) return
  const row = await transactionDb.transaction(async tx => {
    const [item] = await tx.select({ ...getTableColumns(mail), revision: guestMailRevision }).from(mail).where(eq(mail.id, id)).for('update')
    if (!item || (expectedRevision !== undefined && item.revision !== expectedRevision)) return
    const status = guestMailStatus(item)
    if (!['pending','accepted','suppressed','not_sent','rate_limited','throttled'].includes(status)) return 'unconfirmed' as const
    // A retirement may have committed while FOR UPDATE was waiting. Use a fresh statement.
    if (item.kind === 'receipt') {
      const [current] = await tx.select({ kind: payments.kind }).from(payments)
        .where(and(eq(payments.id, id.slice('receipt:'.length)), eq(payments.bookingId, item.bookingId),
          currentCash('overseas', payments.id)))
      if (!current) return
    }
    const age = item.attemptedAt ? Date.now() - item.attemptedAt.getTime() : Infinity
    if (item.status !== 'pending' && (expectedRevision === undefined || age < 60_000)) {
      if (status !== 'accepted' && status !== 'suppressed') return 'unconfirmed' as const
      return
    }
    if (item.kind === 'invitation') {
      if (!item.recipient) return
      const [claim] = await tx.select({ id: bookings.id }).from(bookings)
        .innerJoin(overseasGuestClaims, eq(overseasGuestClaims.bookingId, bookings.id))
        .where(and(eq(bookings.id, item.bookingId), eq(bookings.guestEmail,item.recipient), eq(bookings.status,'completed'),
          confirmedGuestAddress(sql`${bookings.id}`, sql`${bookings.guestEmail}`),
          sql`${bookings.customerId} IS NULL AND ${overseasGuestClaims.deadline} >= now()`))
      if (!claim) return
    }
    const recipient = item.recipient ?? irisAddress()
    if (!recipient || (!localEmailsDisabled() && !brevoSender())) {
      await tx.update(mail).set({status:'not_sent'}).where(eq(mail.id, id))
      return 'unconfirmed' as const
    }
    const budget = item.kind === 'invitation'
      ? await reserveInvitationSend(tx, recipient, 'invite')
      : localEmailsDisabled() ? 'reserved' : await reserveTransactionalSend(tx, 'overseas_document', id)
    if (budget !== 'reserved') {
      const limited = item.kind === 'invitation' && item.attempt > 0 ? 'throttled' : 'rate_limited'
      await tx.update(mail).set({status:limited}).where(eq(mail.id, id))
      return 'unconfirmed' as const
    }
    const [claimed] = await tx.update(mail).set({ status: 'sending', attemptedAt: new Date(),
      recipient, attempt: item.attempt + 1 }).where(eq(mail.id, id)).returning()
    return claimed
  })
  if (row === 'unconfirmed') return row
  if (!row?.recipient || !row.attemptedAt) return
  let text = row.body
  if (row.kind === 'invitation') {
    try {
      const url = new URL('/myokim', process.env.AUTH_URL ?? process.env.NEXT_PUBLIC_SITE_URL)
      text = text.replace(/\n\/myokim$/, '\n' + url.href)
    } catch {
      text = ''
    }
  }
  const result = text ? await sendBrevoMail({ to: row.recipient, subject: row.subject, text }) : 'failed'
  const status = result === 'failed' ? 'not_sent' : result
  const [saved] = await transactionDb.update(mail).set({ status }).where(and(eq(mail.id, id), eq(mail.attempt, row.attempt),
    eq(mail.status, 'sending'), eq(mail.attemptedAt, row.attemptedAt))).returning({id:mail.id})
  if (!saved || (status !== 'accepted' && status !== 'suppressed')) return 'unconfirmed'
}
