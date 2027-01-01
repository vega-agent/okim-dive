'use server'

/**
 * M5 item 7 — versioned policy editor (MVP-SPEC §10/§11/§12).
 * Locked rules: every edit creates a NEW immutable version (both languages
 * published together); bookings keep their accepted version snapshot; audit
 * row per publication. No updates/deletes of existing versions, ever.
 */
import { transactionDb } from '@/db'
import { auditLog, policyVersions } from '@/db/schema'
import { desc, eq, sql } from 'drizzle-orm'
import { randomUUID } from 'crypto'
import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { requireRegistrationOwner } from './registration-owner'
import { POLICY_KINDS, type PolicyKind } from '@/lib/policy-kinds'

const MAX_BODY = 50_000

export async function publishPolicyVersion(form: FormData) {
  const { id: actor } = await requireRegistrationOwner()
  if (!transactionDb) throw new Error('Database unavailable')
  const kind = String(form.get('kind') ?? '')
  if (!(POLICY_KINDS as readonly string[]).includes(kind)) throw new Error('Unknown policy kind / 未知政策类型')
  if (form.get('confirm') !== 'on') throw new Error('Confirmation required / 请勾选确认')
  const bodyEn = String(form.get('bodyEn') ?? '').trim().slice(0, MAX_BODY)
  const bodyZh = String(form.get('bodyZh') ?? '').trim().slice(0, MAX_BODY)
  // §11: both languages publish together — never a half-translated policy.
  if (!bodyEn || !bodyZh) throw new Error('Both English and Chinese text are required / 英文与中文内容均须填写')

  const version = await transactionDb.transaction(async tx => {
    // Serialize version allocation even for the first publication of this kind.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('okim-policy'), hashtext(${kind}))`)
    const rows = await tx.select({ version: policyVersions.version }).from(policyVersions)
      .where(eq(policyVersions.kind, kind as PolicyKind)).orderBy(desc(policyVersions.version)).limit(1)
    const version = (rows[0]?.version ?? 0) + 1
    const id = `POL-${kind.toUpperCase()}-${String(version).padStart(3, '0')}`
    await tx.insert(policyVersions).values({ id, kind: kind as PolicyKind, version, bodyEn, bodyZh, createdBy: actor })
    await tx.insert(auditLog).values({ id: randomUUID(), actorUserId: actor, action: 'policy_version_published',
      entity: 'policy_version', entityId: id, meta: { kind, version } })
    return version
  })
  revalidatePath('/portal')
  revalidatePath('/book')
  revalidatePath('/terms')
  revalidatePath('/privacy')
  revalidatePath('/refund-policy')
  redirect(`/portal/policies/${kind}?published=${version}`)
}
