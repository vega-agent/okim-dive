import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { sql } from 'drizzle-orm'
import type { PaymentTransaction } from './payment-queries'

export const validEmail = (value: string) =>
  /^[^\s@,"<>]+@[^\s@,"<>]+\.[^\s@,"<>]+$/.test(value) && value.length <= 254
export type InviteState = 'open' | 'closed' | 'expired' | 'full' | 'unavailable'

function signature(id: string) {
  const secret = process.env.AUTH_SECRET
  if (!secret) throw Error('Missing authentication configuration')
  return createHmac('sha256', secret)
    .update('okim-registration:v1:' + id)
    .digest('base64url')
}

export function invitationPath(id: string) {
  return '/myokim/join/' + id + '.' + signature(id)
}

export function invitationId(token: string) {
  const match = /^([\da-f-]{36})\.([\w-]{43})$/.exec(token)
  if (!match || !timingSafeEqual(Buffer.from(match[2]), Buffer.from(signature(match[1])))) return null
  return match[1]
}

export async function issueInvitation(
  tx: PaymentTransaction,
  creator: string,
  key: string,
  target: string | null,
  cap: number,
  predecessor: string | null = null,
) {
  if (
    !key ||
    key.length > 80 ||
    !Number.isSafeInteger(cap) ||
    cap < 1 ||
    cap > 2147483647 ||
    (target !== null && (!validEmail(target) || cap !== 1))
  )
    throw Error('Invalid invitation')
  const email = target?.trim().toLowerCase() ?? null
  const result =
    await tx.execute(sql`INSERT INTO registration_invitations(id,creator,operation_key,target_email,cap,predecessor)
    VALUES (${randomUUID()},${creator},${key},${email},${cap},${predecessor})
    ON CONFLICT (creator,operation_key) DO UPDATE SET operation_key=excluded.operation_key
    WHERE registration_invitations.target_email IS NOT DISTINCT FROM excluded.target_email
    AND registration_invitations.cap=excluded.cap RETURNING id`)
  if (!result.rows[0]) throw Error('Invitation operation changed')
  return String(result.rows[0].id)
}

export async function registrationStatus(tx: PaymentTransaction, id: string, lock = false) {
  if (lock) await tx.execute(sql`SELECT id FROM registration_invitations WHERE id=${id} FOR UPDATE`)
  const result = await tx.execute(sql`SELECT i.*, clock_timestamp() >= expires_at AS expired,
    (SELECT count(*)::int FROM registration_joins WHERE invitation_id=i.id) AS used
    FROM registration_invitations i WHERE id=${id}`)
  const row = result.rows[0]
  const used = Number(row?.used ?? 0)
  let state: InviteState = 'unavailable'
  if (row) state = row.closed_at ? 'closed' : used >= Number(row.cap) ? 'full' : row.expired ? 'expired' : 'open'
  return { state, used, target: typeof row?.target_email === 'string' ? row.target_email : null }
}

export async function replaceInvitation(tx: PaymentTransaction, owner: string, id: string) {
  const current = await registrationStatus(tx, id, true)
  if (current.state !== 'expired' || !current.target) throw Error('Invitation cannot be replaced')
  return issueInvitation(tx, owner, 'replace:' + id, current.target, 1, id)
}
