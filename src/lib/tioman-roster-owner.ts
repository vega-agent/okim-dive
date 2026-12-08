import { and, eq, isNotNull } from 'drizzle-orm'
import { users } from '@/db/schema'
import type { CalendarTransaction } from './instructor-availability'

/** The caller already resolved the instructor session. Verify the bound owner in its write transaction. */
export async function requireLinkedRosterOwner(tx: CalendarTransaction, linked: boolean, actor: string) {
  if (!linked) return
  if (actor !== process.env.OKIM_REGISTRATION_OWNER_USER_ID) throw Error('Forbidden')
  const [owner] = await tx
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.id, actor), isNotNull(users.emailVerified)))
    .limit(1)
  if (!owner) throw Error('Forbidden')
}
