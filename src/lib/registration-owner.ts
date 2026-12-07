import { auth } from '@/auth'
import { db } from '@/db'
import { users } from '@/db/schema'
import { and, eq, isNotNull } from 'drizzle-orm'

export async function registrationOwner() {
  const id = process.env.OKIM_REGISTRATION_OWNER_USER_ID
  if (!id || !db) return null
  const session = await auth()
  if (session?.user?.role !== 'instructor' || session.user.id !== id) return null
  const [verified] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.id, id), isNotNull(users.emailVerified)))
    .limit(1)
  return verified?.id ?? null
}
