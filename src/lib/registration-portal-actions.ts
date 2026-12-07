'use server'

import { sql } from 'drizzle-orm'
import { transactionDb } from '@/db'
import { readDiverDirectory } from './diver-directory'
import { registrationOwner } from './registration-owner'
import { invitationPath, issueInvitation, replaceInvitation, validEmail } from './registration-invitations'

async function access() {
  const owner = await registrationOwner()
  if (!owner || !transactionDb) throw Error('Access unavailable')
  return { owner, db: transactionDb }
}

export async function createPortalInvite(form: FormData) {
  const { owner, db } = await access()
  const kind = String(form.get('kind'))
  const source = String(form.get('source') ?? '')
  const sourceId = String(form.get('sourceId') ?? '')
  if (kind !== 'personal' && kind !== 'shareable') throw Error('Invalid invitation type')
  return db.transaction(async (tx) => {
    let target = String(form.get('email') ?? '')
      .trim()
      .toLowerCase()
    if (source) {
      if (kind !== 'personal' || !['participant', 'booking'].includes(source)) throw Error('Invalid roster')
      const record =
        source === 'participant'
          ? await tx.execute(sql`SELECT email FROM tioman_participants WHERE id=${sourceId}`)
          : await tx.execute(
              sql`SELECT guest_email AS email FROM bookings WHERE id=${sourceId} AND customer_id IS NULL`,
            )
      if (!record.rows[0]) throw Error('Roster changed')
      const stored = String(record.rows[0].email ?? '')
        .trim()
        .toLowerCase()
      if (stored) target = stored
    }
    if (kind === 'personal' && !validEmail(target)) throw Error('Invalid email')
    const key = String(form.get('key') ?? '')
    if (!/^[\da-f-]{36}$/.test(key)) throw Error('Invalid operation')
    return issueInvitation(
      tx,
      owner,
      key,
      kind === 'personal' ? target : null,
      kind === 'personal' ? 1 : Number(form.get('cap')),
    )
  })
}

export async function changePortalInvite(id: string, action: 'close' | 'replace') {
  const { owner, db } = await access()
  return db.transaction(async (tx) => {
    if (action === 'replace') return replaceInvitation(tx, owner, id)
    if (action !== 'close') throw Error('Invalid action')
    await tx.execute(
      sql`UPDATE registration_invitations SET closed_at=coalesce(closed_at,clock_timestamp()) WHERE id=${id}`,
    )
    return id
  })
}

const pageOffset = (page: number) => (Number.isSafeInteger(page) && page > 0 ? Math.min(page, 1000000) * 20 : 0)
export async function readPortalDivers(memberPage = 0, invitePage = 0) {
  const { db } = await access()
  const directory = await readDiverDirectory(db,pageOffset(memberPage))
  const invites =
    await db.execute(sql`SELECT i.id,i.target_email,i.cap,i.expires_at,i.closed_at,clock_timestamp()>=i.expires_at AS expired,
    exists(select 1 from registration_invitations s where s.predecessor=i.id) AS replaced,
    (select count(*)::int from registration_joins j where j.invitation_id=i.id) AS used
    FROM registration_invitations i ORDER BY created_at DESC,id LIMIT 21 OFFSET ${pageOffset(invitePage)}`)
  return {
    ...directory,
    invites: invites.rows.slice(0, 20).map((r) => ({
      id: String(r.id),
      email: r.target_email ? String(r.target_email) : null,
      cap: Number(r.cap),
      used: Number(r.used),
      expires: new Date(String(r.expires_at)).toISOString(),
      status: r.replaced
        ? 'replaced'
        : r.closed_at
          ? 'closed'
          : Number(r.used) >= Number(r.cap)
            ? 'full'
            : r.expired
              ? 'expired'
              : 'open',
      url: new URL(invitationPath(String(r.id)), process.env.AUTH_URL).href,
    })),
    moreInvites: invites.rows.length > 20,
  }
}

export async function readJoinedDivers(id: string, page = 0) {
  const { db } = await access()
  const rows =
    await db.execute(sql`SELECT c.name,u.email FROM registration_joins j JOIN customers c ON c.id=j.customer_id
    JOIN users u ON u.id=j.user_id WHERE j.invitation_id=${id} ORDER BY j.verified_at,j.user_id LIMIT 21 OFFSET ${pageOffset(page)}`)
  return {
    members: rows.rows.slice(0, 20).map((r) => ({ name: String(r.name), email: String(r.email) })),
    more: rows.rows.length > 20,
  }
}
