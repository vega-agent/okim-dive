import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { and, eq, sql } from 'drizzle-orm'
import { publicTripFilter } from './public-trip-filter'
import {
  customers,
  registrationChallenges,
  registrationJoins,
  trips,
  users,
  verificationTokens,
} from '@/db/schema'
import { nextCustomerId } from './customers'
import { reserveInvitationSend } from './invitation-send-budget'
import type { PaymentTransaction } from './payment-queries'
import { registrationStatus, validEmail } from './registration-invitations'

export const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const newProof = () => randomBytes(32).toString('base64url')
const normalized = (email: string) => email.trim().toLowerCase()

export async function lockRegistrationEmail(tx: PaymentTransaction, email: string) {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext('okim-registration-email'),hashtext(${normalized(email)}))`,
  )
}

// The ordinary Auth.js email callback and invitation redemption share this identity lock.
export async function createVerifiedAuthUser(tx: PaymentTransaction, profile: typeof users.$inferInsert) {
  const email = profile.email.trim().toLowerCase()
  await lockRegistrationEmail(tx, email)
  const found = await tx
    .select()
    .from(users)
    .where(sql`lower(btrim(${users.email}))=${email}`)
    .limit(2)
  if (found.length > 1) throw Error('Ambiguous identity')
  if (found[0]?.emailVerified) return found[0]
  if (found[0]) {
    const [updated] = await tx
      .update(users)
      .set({ emailVerified: profile.emailVerified })
      .where(eq(users.id, found[0].id))
      .returning()
    return updated
  }
  const [created] = await tx
    .insert(users)
    .values({ ...profile, id: profile.id || crypto.randomUUID(), email })
    .returning()
  return created
}

export async function prepareVerification(
  tx: PaymentTransaction,
  invite: string,
  input: string,
  inputName: string,
  locale: 'en' | 'zh',
  destination: string,
) {
  const email = normalized(input)
  const name = inputName.trim()
  if (!validEmail(email) || name.length < 2 || name.length > 200) return { status: 'invalid' } as const
  const info = await registrationStatus(tx, invite, true)
  if (info.state !== 'open') return { status: info.state } as const
  if (info.target && info.target !== email) return { status: 'unavailable' } as const
  const [clash] = await tx
    .select({ id: customers.id })
    .from(customers)
    .where(sql`lower(${customers.name})=lower(${name}) and lower(btrim(${customers.email}))<>${email}`)
    .limit(1)
  if (clash) return { status: 'nameTaken' } as const
  const budget = await reserveInvitationSend(tx, email, 'verify', invite)
  if (budget !== 'reserved') return { status: 'wait' } as const
  const proof = newProof()
  await tx.execute(sql`DELETE FROM registration_challenges WHERE digest IN (
    SELECT digest FROM registration_challenges WHERE expires_at < now() - interval '1 day' ORDER BY expires_at LIMIT 100 FOR UPDATE SKIP LOCKED)`)
  await tx.insert(registrationChallenges).values({
    digest: digest(proof),
    invitationId: invite,
    email,
    preferredName: name,
    locale,
    destination,
    expiresAt: sql`clock_timestamp() + interval '15 minutes'`,
  })
  return { status: 'ready', proof, email } as const
}

export async function redeemVerification(
  tx: PaymentTransaction,
  proof: string,
  signedInEmail: string | null,
  instructor = false,
) {
  const [challenge] = await tx
    .select()
    .from(registrationChallenges)
    .where(eq(registrationChallenges.digest, digest(proof)))
    .for('update')
  if (!challenge) return { status: 'invalidProof' } as const
  if (challenge.consumedAt) return { status: 'used' } as const
  const { email, preferredName, invitationId } = challenge
  if (signedInEmail && normalized(signedInEmail) !== email) return { status: 'switchAccount' } as const
  await lockRegistrationEmail(tx, email)
  const info = await registrationStatus(tx, invitationId, true)
  const time = await tx.execute(sql`SELECT extract(epoch FROM clock_timestamp()) * 1000 AS millis`)
  const now = new Date(Number(time.rows[0].millis))
  if (challenge.expiresAt <= now) return { status: 'expiredProof' } as const
  const matches = await tx
    .select()
    .from(users)
    .where(sql`lower(btrim(${users.email}))=${email}`)
    .for('update')
  if (matches.length > 1) return { status: 'unavailable' } as const
  const user = matches[0]
  if (!user?.emailVerified) {
    if (info.state !== 'open') return { status: info.state } as const
    if (instructor || (info.target && info.target !== email)) return { status: 'ordinary' } as const
    const id = await nextCustomerId(tx)
    const records = await tx
      .select()
      .from(customers)
      .where(
        sql`lower(btrim(${customers.email}))=${email}
      OR ${customers.userId}=${user?.id ?? null}`,
      )
      .for('update')
    const customer = records[0]
    if (
      records.length > 1 ||
      customer?.mergedInto ||
      (customer?.userId && customer.userId !== user?.id) ||
      (customer && normalized(customer.email) !== email)
    )
      return { status: 'unavailable' } as const
    const [clash] = await tx
      .select({ id: customers.id })
      .from(customers)
      .where(
        sql`lower(${customers.name})=lower(${preferredName}) and ${customers.id} IS DISTINCT FROM ${customer?.id ?? null}`,
      )
      .limit(1)
    if (clash) return { status: 'nameTaken' } as const
    const current = await registrationStatus(tx, invitationId)
    if (current.state !== 'open') return { status: current.state } as const
    const fresh = await tx.execute(
      sql`SELECT clock_timestamp() < ${challenge.expiresAt.toISOString()}::timestamptz AS valid`,
    )
    if (!fresh.rows[0].valid) return { status: 'expiredProof' } as const
    const userId = user?.id ?? randomUUID()
    if (user) await tx.update(users).set({ email, emailVerified: now }).where(eq(users.id, userId))
    else await tx.insert(users).values({ id: userId, email, emailVerified: now, role: 'customer' })
    const fields = { userId, email, name: preferredName, locale: challenge.locale as 'en' | 'zh' }
    if (customer) await tx.update(customers).set(fields).where(eq(customers.id, customer.id))
    else await tx.insert(customers).values({ id, ...fields })
    await tx.insert(registrationJoins).values({ invitationId, userId, customerId: customer?.id ?? id })
  }
  const secret = process.env.AUTH_SECRET
  if (!secret) throw Error('Authentication configuration missing')
  const token = 'registration.' + newProof()
  let destination = challenge.destination
  if (destination.startsWith('/book/')) {
    const [trip] = await tx
      .select({ id: trips.id })
      .from(trips)
      .where(and(eq(trips.slug, destination.slice(6)), publicTripFilter()))
      .limit(1)
    if (!trip) destination = '/myokim?registration=trip-unavailable'
  }
  const tokenDigest = digest(token + secret)
  await tx
    .insert(verificationTokens)
    .values({ identifier: email, token: tokenDigest, expires: new Date(now.getTime() + 60_000) })
  await tx
    .update(registrationChallenges)
    .set({ consumedAt: now, handoffDigest: tokenDigest, destination })
    .where(eq(registrationChallenges.digest, challenge.digest))
  return { status: 'verified', token, email, destination } as const
}
