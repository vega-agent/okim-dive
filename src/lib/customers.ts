/**
 * Customer identity (MVP-SPEC §3): one permanent CUS-xxx per verified email,
 * created only after email verification (called from the Auth.js session
 * callback, which fires post-verify). Many Booking IDs per customer.
 * Server-only.
 */
import { eq, sql } from 'drizzle-orm'
import { db, transactionDb } from '@/db'
import type { PaymentTransaction } from './payment-queries'
import { customers, signupNames } from '@/db/schema'

export async function nextCustomerId(tx: PaymentTransaction): Promise<string> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('okim-customer-id'))`)
  const result = await tx.execute(sql`SELECT coalesce(max(substring(id from '^CUS-([0-9]+)$')::numeric),0)+1 AS next FROM customers`)
  return 'CUS-'+String(result.rows[0].next).padStart(3,'0')
}

// Atomic take of the name stashed at the email step; '' when absent or taken
// meanwhile (the partial unique index is the backstop — fallback setup card).
async function takeSignupName(email: string): Promise<string> {
  const [stashed] = await db!.delete(signupNames).where(eq(signupNames.email, email)).returning({ name: signupNames.name, createdAt: signupNames.createdAt })
  if (!stashed || stashed.createdAt.getTime() < Date.now() - 86_400_000) return ''
  const clash = await db!.select({ id: customers.id }).from(customers).where(sql`lower(${customers.name}) = ${stashed.name.toLowerCase()}`).limit(1)
  return clash.length ? '' : stashed.name
}

export async function ensureCustomerForUser(userId: string, email: string, name: string | null | undefined): Promise<string> {
  const existing = await db!.select({ id: customers.id, name: customers.name }).from(customers).where(eq(customers.userId, userId)).limit(1)
  if (existing[0]) {
    // Existing customer with a pending name: apply the stashed signup name once.
    if (existing[0].name === '') {
      const stashed = await takeSignupName(email)
      if (stashed) {
        try {
          await db!.update(customers).set({ name: stashed }).where(eq(customers.id, existing[0].id))
        } catch { /* name raced to another customer — fallback setup card */ }
      }
    }
    return existing[0].id
  }

  // '' = name setup pending: the book page shows the setup card before the wizard
  // (owner decision 2026-11-21: unique diver names, set during customer setup).
  const displayName = (name ?? '').trim() || await takeSignupName(email)
  // Two concurrent first sessions: unique email index prevents duplicates.
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await transactionDb!.transaction(async tx => {
        const id = await nextCustomerId(tx)
        const [known] = await tx.select({ id: customers.id }).from(customers).where(eq(customers.userId,userId)).limit(1)
        if (known) return known.id
        await tx.insert(customers).values({ id, userId, name: displayName, email, locale: 'en' })
        return id
      })
    } catch {
      const again = await db!.select({ id: customers.id }).from(customers).where(eq(customers.userId, userId)).limit(1)
      if (again[0]) return again[0].id
    }
  }
  throw new Error('CUSTOMER_PROVISION_FAILED')
}

export async function customerByUserId(userId: string) {
  const rows = await db!.select().from(customers).where(eq(customers.userId, userId)).limit(1)
  return rows[0] ?? null
}