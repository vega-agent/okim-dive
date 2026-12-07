import { auth, handlers } from '@/auth'
import { transactionDb } from '@/db'
import { registrationChallenges } from '@/db/schema'
import { digest } from '@/lib/registration-verification'
import { eq } from 'drizzle-orm'
import { NextRequest, NextResponse } from 'next/server'

export async function POST(request: NextRequest) {
  const tokens = request.nextUrl.searchParams.getAll('token')
  if (
    request.nextUrl.pathname.endsWith('/callback/resend') &&
    tokens.some((token) => token.startsWith('registration.'))
  )
    return new NextResponse(null, { status: 405, headers: { Allow: 'GET' } })
  return handlers.POST(request)
}

export async function GET(request: NextRequest) {
  const query = request.nextUrl.searchParams
  if (
    request.nextUrl.pathname.endsWith('/callback/resend') &&
    ['token', 'email', 'callbackUrl'].some((key) => query.getAll(key).length > 1)
  )
    return new NextResponse(null, { status: 400 })
  const token = query.get('token')
  if (token?.startsWith('registration.') && request.nextUrl.pathname.endsWith('/callback/resend')) {
    const retry = () => NextResponse.redirect(new URL('/myokim', process.env.AUTH_URL))
    if (!transactionDb || !process.env.AUTH_SECRET) return retry()
    const [grant] = await transactionDb
      .select({ email: registrationChallenges.email, destination: registrationChallenges.destination })
      .from(registrationChallenges)
      .where(eq(registrationChallenges.handoffDigest, digest(token + process.env.AUTH_SECRET)))
      .limit(1)
    if (!grant || grant.email !== query.get('email')) return retry()
    const currentEmail = (await auth())?.user?.email?.trim().toLowerCase()
    if (currentEmail && currentEmail !== grant.email) return retry()
    const expected = new URL(grant.destination, process.env.AUTH_URL).href
    if (query.get('callbackUrl') !== expected) return retry()
  }
  return handlers.GET(request)
}
