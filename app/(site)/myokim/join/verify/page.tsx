import { eq } from 'drizzle-orm'
import { auth } from '@/auth'
import { db } from '@/db'
import { registrationChallenges } from '@/db/schema'
import { digest } from '@/lib/registration-verification'
import { invitationPath } from '@/lib/registration-invitations'
import RegistrationInvitation from '@/components/registration-invitation'

export const dynamic = 'force-dynamic'
export const metadata = {
  title: 'My Okim',
  robots: { index: false, follow: false },
  referrer: 'no-referrer' as const,
}
export default async function Verify({ searchParams }: { searchParams: Promise<{ proof?: string }> }) {
  const { proof = '' } = await searchParams
  const [row] = db
    ? await db
        .select({ invite: registrationChallenges.invitationId, destination: registrationChallenges.destination })
        .from(registrationChallenges)
        .where(eq(registrationChallenges.digest, digest(proof)))
        .limit(1)
    : []
  const suffix = row?.destination.startsWith('/book/')
    ? '?trip=' + encodeURIComponent(row.destination.slice(6))
    : ''
  return (
    <RegistrationInvitation
      proof={proof}
      retryPath={row ? invitationPath(row.invite) + suffix : undefined}
      account={(await auth())?.user?.email}
    />
  )
}
