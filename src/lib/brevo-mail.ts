import { randomUUID } from 'node:crypto'
import { localEmailsDisabled } from './local-email-gate'

type Message = { to: string; subject: string } & ({ text: string } | { html: string })
export type MailResult = 'accepted' | 'suppressed' | 'failed' | 'throttled' | 'uncertain'

// Require exactly one plain address, including after Unicode normalization.
function mailbox(value: string) {
  return value.length <= 254 && /^[^\s@,;"<>]+@[^\s@,;"<>]+\.[^\s@,;"<>]+$/.test(value.normalize('NFKC'))
}

export function brevoSender() {
  const email = process.env.BREVO_FROM_EMAIL?.trim()
  const name = process.env.BREVO_FROM_NAME?.trim() || 'Okim Dive'
  if (!process.env.BREVO_API_KEY?.trim() || !email || !mailbox(email) || /[\r\n]/.test(name)) return null
  return { email, name }
}

// Call only after reserving capacity. Never log or expose the request, response or network error.
// 'failed' is a known no-send. Anything ambiguous needs manual review before another submission.
export async function sendBrevoMail(message: Message, idempotencyKey: string = randomUUID()): Promise<MailResult> {
  if (localEmailsDisabled()) return 'suppressed'
  const sender = brevoSender()
  const apiKey = process.env.BREVO_API_KEY?.trim()
  if (!sender || !apiKey || !mailbox(message.to) || /[\r\n]/.test(message.subject)) return 'failed'
  try {
    const response = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(8_000),
      headers: { 'api-key': apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        sender, to: [{ email: message.to }], subject: message.subject,
        ...('text' in message ? { textContent: message.text } : { htmlContent: message.html }),
        headers: { idempotencyKey },
      }),
    })
    // A 400 can report an earlier duplicate. Timeouts, server errors and malformed
    // successes also cannot establish that no mail was accepted.
    if (response.status === 429) return 'throttled'
    if ([401, 403, 422].includes(response.status)) return 'failed'
    if (response.status !== 201) return 'uncertain'
    const body = await response.json()
    return typeof body?.messageId === 'string' && body.messageId.trim() ? 'accepted' : 'uncertain'
  } catch {
    return 'uncertain'
  }
}
