import { sendBrevoMail } from './brevo-mail'
import { reserveTransactionalSend } from './invitation-send-budget'
import type { transactionDb } from '@/db'
import type { StageInput } from './payment-schedule'
import { localEmailsDisabled } from './local-email-gate'
import { formatTravelDates, type BookingDeparture } from './trip-display'

export type DepositPromptEmail = {
  to: string; guest?: boolean; locale: 'en' | 'zh'; customerName: string; departure: BookingDeparture | null
  bookingId: string; currency: string; stages: StageInput[]
}

const escape = (s: string) => s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;')

export function bookingAcknowledgmentContent(d: DepositPromptEmail, origin = process.env.AUTH_URL) {
  const t = (en: string, zh: string) => d.locale === 'zh' ? zh : en
  const reference = escape(d.bookingId)
  // The guest mailbox has not been confirmed. Keep personal, travel and payment details on screen.
  if (d.guest) return {
    subject: t('Okim Dive booking received','Okim Dive 已收到预订'),
    html: '<p>' + t('Booking reference ', '预订编号 ') + reference + '</p><p>' +
      t('If you made this booking, follow the payment instructions on your confirmation page and use this reference. Contact Iris if you need help.',
        '如果这是你的预订，请按确认页面的说明付款，并在转账时备注预订编号。如需帮助，请联系 Iris。') +
      '</p><p>' + t('If you did not book, please ignore this email.', '如果你未提交预订，请忽略这封邮件。') + '</p>',
  }
  const schedule = d.stages.map(stage => {
    const title = stage.kind === 'final' ? t('Final payment','尾款') : t('Deposit ','订金 ') + stage.position
    return '<li>' + title + ' · ' + escape(d.currency) + ' ' + (stage.amountMinor / 100).toFixed(2) +
      (stage.amountMinor && stage.dueDate ? ' · ' + escape(stage.dueDate) : '') + '</li>'
  }).join('')
  const myOkim = new URL('/myokim', origin).href
  const title = d.departure && t(d.departure.titleEn, d.departure.titleZh || d.departure.titleEn)
  const reservation = title && d.departure
    ? t(', your place is reserved for ', '，已为你预留行程名额：') + escape(title) + t('.', '。') +
      '</p><p>' + t('Travel dates', '行程日期') + ' · ' + formatTravelDates(d.departure, d.locale)
    : t(', your place is reserved.', '，已为你预留行程名额。')
  const html = '<p>' + escape(d.customerName) + reservation + '</p><ul>' + schedule + '</ul><p>' +
    t('Check the payment instructions in My Okim or contact Iris for payment details.', '请在“我的 Okim”查看付款说明，或向 Iris 索取收款资料。') +
    t(' Use booking reference ', ' 付款时请备注预订编号 ') + reference +
    t('. Send your transfer screenshot to her on WhatsApp. She confirms your place once the full first deposit is verified.',
      '。转账后请通过 WhatsApp 发给她付款截图。第一笔订金全部到账并核实后，预订即获确认。') +
    '</p><p><a href="' + escape(myOkim) + '">' + t('View My Okim','查看我的 Okim') + '</a></p><p>Iris · Okim Dive</p>'
  return { subject: t('Booking received', '已收到预订') + (title ? ' · ' + title : ''), html }
}

export async function sendDepositPromptEmail(
  d: DepositPromptEmail, database: NonNullable<typeof transactionDb>,
): Promise<boolean | 'unconfirmed'> {
  if (localEmailsDisabled()) return false
  const message = { to: d.to, ...bookingAcknowledgmentContent(d) }
  const budget = await database.transaction(tx => reserveTransactionalSend(tx, 'booking', d.bookingId))
  if (budget !== 'reserved') return false
  const result = await sendBrevoMail(message)
  return result === 'uncertain' ? 'unconfirmed' : result === 'accepted'
}
