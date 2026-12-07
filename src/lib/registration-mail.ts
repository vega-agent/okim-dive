import { eq } from 'drizzle-orm'
import { Resend } from 'resend'
import { registrationChallenges } from '@/db/schema'
import { localEmailsDisabled } from './local-email-gate'
import { digest } from './registration-verification'
import type { PaymentTransaction } from './payment-queries'

type VerificationMail = { to: string; subject: string; text: string }
async function sendEmail(message: VerificationMail) {
  if (localEmailsDisabled()) return
  const { error } = await new Resend(process.env.RESEND_API_KEY).emails.send({
    from: process.env.EMAIL_FROM!,
    ...message,
  })
  if (error) throw Error('Verification mail unavailable')
}

export async function deliverRegistrationMail(
  db: Pick<PaymentTransaction, 'delete'>,
  pending: { email: string; proof: string },
  locale: 'en' | 'zh',
  origin: string,
  send: (message: VerificationMail) => Promise<void> = sendEmail,
) {
  const url = new URL('/myokim/join/verify', origin)
  url.searchParams.set('proof', pending.proof)
  const message =
    locale === 'zh'
      ? '请验证邮箱以加入 My Okim。此链接在 15 分钟内有效。'
      : 'Verify your email to join My Okim. This link is valid for 15 minutes.'
  try {
    await send({
      to: pending.email,
      subject: locale === 'zh' ? '验证你的 My Okim 邮箱' : 'Verify your My Okim email',
      text: message + '\n\n' + url.href,
    })
    return 'sent'
  } catch {
    await db.delete(registrationChallenges).where(eq(registrationChallenges.digest, digest(pending.proof)))
    return 'mailError'
  }
}
