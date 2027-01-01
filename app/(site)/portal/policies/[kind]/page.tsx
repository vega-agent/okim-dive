import { notFound, redirect } from 'next/navigation'
import { requirePortalSession } from '@/lib/portal-session'
import { registrationOwner } from '@/lib/registration-owner'
import { db } from '@/db'
import { policyVersions } from '@/db/schema'
import { desc, eq } from 'drizzle-orm'
import { POLICY_KINDS, type PolicyKind } from '@/lib/policy-kinds'
import PolicyEditor from '@/components/policy-editor'

export const dynamic = 'force-dynamic'
export default async function PolicyEditorPage({ params: paramsPromise, searchParams: searchParamsPromise }: { params: Promise<{ kind: string }>; searchParams: Promise<{ published?: string }> }) {
  const params = await paramsPromise
  const searchParams = await searchParamsPromise
  await requirePortalSession()
  if (!await registrationOwner()) redirect('/portal')
  if (!db) throw new Error('Database unavailable')
  if (!(POLICY_KINDS as readonly string[]).includes(params.kind)) notFound()
  const kind = params.kind as PolicyKind
  const versions = await db.select().from(policyVersions).where(eq(policyVersions.kind, kind)).orderBy(desc(policyVersions.version))
  const published = searchParams.published && /^\d+$/.test(searchParams.published) ? Number(searchParams.published) : null
  return <PolicyEditor kind={kind} versions={JSON.parse(JSON.stringify(versions))} published={published} />
}
