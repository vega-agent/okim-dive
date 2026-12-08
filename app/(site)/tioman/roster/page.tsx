import type { Metadata } from 'next'
import OrganiserRoster from '@/components/tioman-organiser-roster'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = {
  title: 'Tioman | Okim Dive',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
}

export default function OrganiserRosterPage() {
  return <OrganiserRoster />
}
