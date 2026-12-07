/**
 * Auth.js v5 — email magic links via Resend. No passwords.
 * MVP-SPEC §3: single-use, 15-minute expiry, resend cooldown; role-gated portal.
 * Instructor allowlist: AUTH_INSTRUCTOR_EMAILS (comma-separated).
 * Customer identity (§3): CUS-xxx created only AFTER email verification,
 * provisioned in the session callback (database strategy fires post-verify).
 */
import { createVerifiedAuthUser } from './lib/registration-verification'
import type { EmailProviderSendVerificationRequestParams } from 'next-auth/providers/email'
import type { Adapter } from 'next-auth/adapters'
import NextAuth, { AuthError } from 'next-auth'
import { reserveInvitationSend } from '@/lib/invitation-send-budget'
import { localEmailsDisabled } from '@/lib/local-email-gate'
import { DrizzleAdapter } from '@auth/drizzle-adapter'
import Resend from 'next-auth/providers/resend'
import { Resend as ResendClient } from 'resend'
import { and, eq, gt, ne, sql } from 'drizzle-orm'
import { db, transactionDb } from '@/db'
import { users, accounts, sessions, verificationTokens, settings } from '@/db/schema'
import { ensureCustomerForUser } from '@/lib/customers'

const instructorEmails = (process.env.AUTH_INSTRUCTOR_EMAILS ?? '')
  .split(',')
  .map((e) => e.trim().toLowerCase())
  .filter(Boolean)

export async function isInstructorEmail(email: string) {
  if (instructorEmails.includes(email)) return true
  if (!db) return false
  try {
    const [row] = await db.select().from(settings).where(eq(settings.key, 'instructor_emails'))
    const emails = (row?.value as { emails?: unknown } | undefined)?.emails
    return Array.isArray(emails) && emails.some(value => String(value).toLowerCase() === email)
  } catch {
    return false
  }
}

// Existing unconsumed tokens also count toward the per-address limits.
// Exclude the current request, whose token is inserted concurrently by Auth.js.
const TOKEN_TTL_MS = 15 * 60 * 1000
const COOLDOWN_MS = 60_000
const HOURLY_CAP = 5

// Auth.js propagates typed failures to the sign-in server actions.
class MagicLinkDeliveryFailed extends AuthError {
  static type = 'MagicLinkDeliveryFailed'
}

class MagicLinkRateLimit extends AuthError {
  static type = 'MagicLinkRateLimit'
  constructor(kind: 'EMAIL_COOLDOWN' | 'EMAIL_RATE_LIMIT') { super(kind) }
}

async function checkSendRate(email: string, currentExpires: Date) {
  if (!db) return
  const now = Date.now()
  const cooldownCutoff = new Date(now + TOKEN_TTL_MS - COOLDOWN_MS)
  const hourCutoff = new Date(now + TOKEN_TTL_MS - 3_600_000)
  const others = and(eq(verificationTokens.identifier, email), ne(verificationTokens.expires, currentExpires))
  const [recent] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(verificationTokens)
    .where(and(others, gt(verificationTokens.expires, cooldownCutoff)))
  if (recent.n >= 1) throw new MagicLinkRateLimit('EMAIL_COOLDOWN')
  const [hour] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(verificationTokens)
    .where(and(others, gt(verificationTokens.expires, hourCutoff)))
  if (hour.n >= HOURLY_CAP) throw new MagicLinkRateLimit('EMAIL_RATE_LIMIT')
}

// Bilingual magic-link email (MVP-SPEC §11/§13: both languages when locale unknown,
// Lato, sand/white, one coral CTA, link on its own line).
function magicLinkEmail(url: string) {
  const button = `display:inline-block;background:#e63946;color:#ffffff;text-decoration:none;padding:12px 24px;border-radius:8px;font-weight:700;`
  return `<!DOCTYPE html>
<html><body style="margin:0;background:#f1faee;font-family:Lato,'Noto Sans SC',Arial,sans-serif;color:#264653;">
  <div style="max-width:560px;margin:0 auto;padding:32px 24px;">
    <p style="font-size:20px;font-weight:700;margin:0 0 24px;">Okim Dive</p>
    <p style="margin:0 0 8px;">Your sign-in link is ready. It expires in 15 minutes and can be used once.</p>
    <p style="margin:0 0 20px;color:#6c757d;font-size:14px;">你的登录链接已准备好，15 分钟内有效，仅可使用一次。</p>
    <p style="margin:0 0 24px;"><a href="${url}" style="${button}">Sign in to Okim Dive · 登录</a></p>
    <p style="margin:0 0 4px;font-size:14px;">Or open this link:</p>
    <p style="margin:0 0 24px;font-size:14px;word-break:break-all;"><a href="${url}" style="color:#457b9d;">${url}</a></p>
    <p style="margin:0 0 4px;font-size:13px;color:#6c757d;">If you did not request this email, you can safely ignore it.</p>
    <p style="margin:0;font-size:13px;color:#6c757d;">如果你没有请求此邮件，可以放心忽略。</p>
  </div>
</body></html>`
}

// A completion invitation is targeted by email. Its link still requires proof of mailbox ownership.
export async function maySignIn(email: string) {
  if (await isInstructorEmail(email)) return true
  if (!db) return false
  const result = await db.execute(sql`SELECT 1 WHERE EXISTS (
    SELECT 1 FROM users WHERE lower(btrim(email)) = ${email} AND "emailVerified" IS NOT NULL
  ) OR EXISTS (
    SELECT 1 FROM overseas_guest_claims c JOIN bookings b ON b.id = c.booking_id
    WHERE b.guest_email = ${email} AND b.customer_id IS NULL AND c.deadline >= now()
  ) OR EXISTS (
    SELECT 1 FROM tioman_entitlements WHERE normalized_email = ${email} AND issued_customer_id IS NULL
      AND award_points > 0 AND claim_deadline >= now()
  )`)
  return result.rows.length > 0
}

async function sendSignInEmail({ identifier, url, provider, expires }: EmailProviderSendVerificationRequestParams) {
  const email = identifier.toLowerCase()
  if (!transactionDb) throw new Error('Database unavailable')
  const budget = await transactionDb.transaction(tx => reserveInvitationSend(tx, email, 'verify'))
  if (budget !== 'reserved') throw new MagicLinkRateLimit(budget === 'cooldown' ? 'EMAIL_COOLDOWN' : 'EMAIL_RATE_LIMIT')
  if (localEmailsDisabled()) return
  await checkSendRate(email, expires)
  const client = new ResendClient(provider.apiKey as string)
  const { error } = await client.emails.send({
    from: provider.from as string,
    to: email,
    subject: 'Your Okim Dive sign-in link · 你的 Okim Dive 登录链接',
    html: magicLinkEmail(url),
  })
  if (error) throw new MagicLinkDeliveryFailed('Sign-in mail unavailable')
}

export const { handlers, auth, signIn, signOut } = NextAuth({
  // Vercel is auto-trusted; this keeps local dev and any future host working (portability §2).
  trustHost: true,
  adapter: db ? {
    ...DrizzleAdapter(db, { usersTable:users, accountsTable:accounts, sessionsTable:sessions, verificationTokensTable:verificationTokens }),
    async createUser(profile) {
      return transactionDb!.transaction(tx => createVerifiedAuthUser(tx,profile))
    },
  } satisfies Adapter : undefined,
  providers: [
    Resend({
      apiKey: process.env.RESEND_API_KEY,
      from: process.env.EMAIL_FROM ?? 'Okim Dive <onboarding@resend.dev>',
      maxAge: 15 * 60, // §3: short expiry
      sendVerificationRequest(params) {
        const delivery = sendSignInEmail(params)
        // Auth.js awaits the token hash before observing delivery. Handle an early
        // rejection now and return the original promise so Auth.js still receives it.
        void delivery.catch(() => {})
        return delivery
      },
    }),
  ],
  session: { strategy: 'database', maxAge: 7 * 24 * 60 * 60 },
  pages: { signIn: '/book' }, // entry page: choose a trip (M4)
  events: {
    async signIn({ user, account }) {
      if (account?.type !== 'email' || !user.id || !user.email || !transactionDb) return
      const customerId = await ensureCustomerForUser(user.id, user.email.trim().toLowerCase(), user.name)
      const { claimTiomanAtVerification } = await import('./lib/tioman-rewards')
      await transactionDb.transaction(tx => claimTiomanAtVerification(tx, customerId, user.id!, new Date()))
      const { claimGuestPoints } = await import('./lib/overseas-guest-claims')
      await transactionDb.transaction(tx => claimGuestPoints(tx, user.email!.trim().toLowerCase(), user.id!))
    },
  },
  callbacks: {
    async redirect({ url, baseUrl }) {
      const origin = new URL(process.env.AUTH_URL || baseUrl).origin
      try {
        const target = new URL(url, origin)
        if (target.origin === origin) return target.href
      } catch { /* Fall back to the configured application host. */ }
      return origin
    },
    async signIn({ user }) {
      return !!user.email && maySignIn(user.email.trim().toLowerCase())
    },
    async session({ session, user }) {
      if (!db) return session
      const email = user.email?.toLowerCase() ?? ''
      // Role from the instructor allowlist (idempotent). Settings-managed
      // (M5 item 6); the env list always keeps access as a safety fallback.
      const isInstructor = await isInstructorEmail(email)
      if (isInstructor && user.role !== 'instructor') {
        await db.update(users).set({ role: 'instructor' }).where(eq(users.id, user.id))
      }
      // Customer ID created only after verification (§3); permanent thereafter.
      const customerId = await ensureCustomerForUser(user.id, email, user.name)
      session.user = {
        ...session.user,
        id: user.id,
        role: isInstructor ? 'instructor' : 'customer',
        customerId,
      } as typeof session.user
      return session
    },
  },
})
