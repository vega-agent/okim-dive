import { auth } from '@/auth'
import { db } from '@/db'
import { users } from '@/db/schema'
import { and, eq, isNotNull } from 'drizzle-orm'

async function verifiedOwner() {
  const id = process.env.OKIM_REGISTRATION_OWNER_USER_ID
  if (!id || !db) return null
  const session = await auth()
  if (session?.user?.role !== 'instructor' || session.user.id !== id) return null
  const [verified] = await db
    .select({ id: users.id, email: users.email })
    .from(users)
    .where(and(eq(users.id, id), isNotNull(users.emailVerified)))
    .limit(1)
  return verified ?? null
}

export async function registrationOwner() {
  return (await verifiedOwner())?.id ?? null
}

export async function requireRegistrationOwner() {
  const owner = await verifiedOwner()
  if (!owner) throw Error('Forbidden')
  return owner
}
