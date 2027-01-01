import { cookies, headers } from 'next/headers'
import { maySignIn, signIn } from '@/auth'

// Auth.js can write a callback cookie only on successful sign-in requests.
// Give every valid request the same return path, including skipped addresses
// and throttled retries. Without a configured origin, keep the path relative
// for Auth.js to resolve with its same-origin redirect callback.
async function setReturnPath(path: string) {
  const configured = process.env.AUTH_URL ?? process.env.NEXTAUTH_URL
  const origin = configured ? new URL(configured) : null
  const secure = origin ? origin.protocol === 'https:' : (await headers()).get('x-forwarded-proto') !== 'http'
  const jar = await cookies()
  jar.set(secure ? '__Secure-authjs.callback-url' : 'authjs.callback-url',
    origin ? new URL(path, origin.origin).href : path,
    { httpOnly: true, sameSite: 'lax', secure, path: '/' })
}

export async function requestDiverSignIn(email: string, tripSlug?: string, resumeWaitlist = false) {
  const redirectTo = tripSlug ? '/book/' + encodeURIComponent(tripSlug) + (resumeWaitlist ? '?priority=1' : '') : '/myokim'
  let eligible: boolean
  try {
    eligible = await maySignIn(email)
  } catch {
    console.error('[auth] Diver sign-in eligibility check failed.')
    eligible = false
  }
  if (eligible) {
    try {
      await signIn('resend', { email, redirectTo, redirect: false })
    } catch {
      // Auth.js reports provider failures. Keep the public response neutral.
    }
  }
  await setReturnPath(redirectTo)
}
