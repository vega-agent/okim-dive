import { auth } from '@/auth'
import { transactionDb } from '@/db'
import RegistrationInvitation from '@/components/registration-invitation'
import { invitationId, registrationStatus } from '@/lib/registration-invitations'

export const dynamic = 'force-dynamic'
export const metadata = {
  title: 'My Okim',
  robots: { index: false, follow: false },
  referrer: 'no-referrer' as const,
}
export default async function Join({
  params,
  searchParams,
}: {
  params: Promise<{ invite: string }>
  searchParams: Promise<{ trip?: string }>
}) {
  const { invite } = await params
  const id = invitationId(invite)
  const state =
    id && transactionDb
      ? (await transactionDb.transaction((tx) => registrationStatus(tx, id))).state
      : 'unavailable'
  return (
    <RegistrationInvitation
      invite={invite}
      state={state}
      slug={(await searchParams).trip}
      account={(await auth())?.user?.email}
    />
  )
}
