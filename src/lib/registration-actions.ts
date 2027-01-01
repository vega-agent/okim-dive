'use server'

import { auth, isInstructorEmail, signOut } from '@/auth'
import { transactionDb } from '@/db'
import { registrationChallenges, trips } from '@/db/schema'
import { and, eq } from 'drizzle-orm'
import { redirect } from 'next/navigation'
import { deliverRegistrationMail } from './registration-mail'
import { invitationId, invitationPath } from './registration-invitations'
import { digest, prepareVerification, redeemVerification } from './registration-verification'
import { publicTripFilter } from './public-trip-filter'

const text = (form: FormData, key: string) => String(form.get(key) ?? '').trim()
const origin = () => new URL(process.env.AUTH_URL!).origin

async function destination(slug: string) {
  if (
    !transactionDb ||
    !slug ||
    slug.length > 160 ||
    encodeURIComponent(slug) !== slug ||
    ['.', '..'].includes(slug)
  )
    return '/myokim'
  const [trip] = await transactionDb
    .select({ slug: trips.slug })
    .from(trips)
    .where(and(eq(trips.slug, slug), publicTripFilter()))
    .limit(1)
  return trip ? '/book/' + trip.slug : '/myokim'
}

export async function enterCheckoutInvitation(_state: string, form: FormData) {
  let url: URL
  try {
    url = new URL(text(form, 'link'))
  } catch {
    return 'invalid'
  }
  const token = url.pathname.split('/').pop() ?? ''
  if (url.origin !== origin() || url.pathname !== '/myokim/join/' + token || !invitationId(token)) return 'invalid'
  const path = await destination(text(form, 'slug'))
  redirect(url.pathname + (path.startsWith('/book/') ? '?trip=' + encodeURIComponent(path.slice(6)) : ''))
}

export async function requestJoin(_state: string, form: FormData) {
  const id = invitationId(text(form, 'invite'))
  if (!id || !transactionDb) return 'unavailable'
  if ((await auth())?.user) return 'signedIn'
  const locale = text(form, 'locale') === 'zh' ? 'zh' : 'en'
  const dest = await destination(text(form, 'slug'))
  const pending = await transactionDb.transaction((tx) =>
    prepareVerification(tx, id, text(form, 'email'), text(form, 'name'), locale, dest),
  )
  if (pending.status !== 'ready') return pending.status
  return deliverRegistrationMail(transactionDb, pending, locale, origin())
}

export async function verifyJoin(_state: string, form: FormData) {
  const proof = text(form, 'proof')
  if (!transactionDb || !/^[\w-]{43}$/.test(proof)) return 'invalidProof'
  const session = await auth()
  const [row] = await transactionDb
    .select({ email: registrationChallenges.email })
    .from(registrationChallenges)
    .where(eq(registrationChallenges.digest, digest(proof)))
    .limit(1)
  const instructor = row ? await isInstructorEmail(row.email) : false
  const result = await transactionDb
    .transaction((tx) => redeemVerification(tx, proof, session?.user?.email ?? null, instructor))
    .catch((error: unknown) => {
      const pg = (error instanceof Error && error.cause ? error.cause : error) as {
        code?: string
        constraint?: string
      }
      if (pg.code === '23505' && pg.constraint === 'customer_name_unique') return { status: 'nameTaken' } as const
      throw error
    })
  if (result.status !== 'verified') return result.status
  const url = new URL('/api/auth/callback/resend', origin())
  url.searchParams.set('email', result.email)
  url.searchParams.set('token', result.token)
  url.searchParams.set('callbackUrl', new URL(result.destination, origin()).href)
  return url.pathname + url.search
}

export async function signOutToJoin(form: FormData) {
  const id = invitationId(text(form, 'invite'))
  const proof = text(form, 'proof')
  const slug = text(form, 'slug')
  const dest = await destination(slug)
  const path = id
    ? invitationPath(id) + (dest.startsWith('/book/') ? '?trip=' + encodeURIComponent(slug) : '')
    : /^[\w-]{43}$/.test(proof)
      ? '/myokim/join/verify?proof=' + encodeURIComponent(proof)
      : '/myokim'
  await signOut({ redirectTo: path })
}
