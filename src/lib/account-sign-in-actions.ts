'use server'

import { signIn, isInstructorEmail } from '@/auth'
import { requestDiverSignIn } from './diver-sign-in'

function validEmail(form: FormData) {
  const email = String(form.get('email') ?? '').trim().toLowerCase()
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null
}

export async function requestDiverLink(_previous: string, form: FormData): Promise<string> {
  const email = validEmail(form)
  if (!email) return 'invalid'
  await requestDiverSignIn(email)
  return 'sent'
}

export async function requestPortalLink(_previous: string, form: FormData): Promise<string> {
  const email = validEmail(form)
  if (!email) return 'invalid'
  try {
    if (!(await isInstructorEmail(email))) return 'sent'
    const result = await signIn('resend', { email, redirectTo: '/portal', redirect: false })
    return new URL(result).pathname.endsWith('/verify-request') ? 'sent' : 'error'
  } catch (error) {
    if (error instanceof Error && /EMAIL_(COOLDOWN|RATE_LIMIT)/.test(error.message)) return 'wait'
    return 'error'
  }
}
