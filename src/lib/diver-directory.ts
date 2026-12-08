import { sql } from 'drizzle-orm'
import type { transactionDb } from '@/db'

type ClaimDate = { deadline: string; expired: boolean }

// Shared by the directory, member search, and the final eligibility check under lock.
export function directoryMemberCtes() {
  const allowlist = (process.env.AUTH_INSTRUCTOR_EMAILS ?? '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean)
  return sql`excluded(email) AS (
      SELECT jsonb_array_elements_text(${JSON.stringify(allowlist)}::jsonb)
      UNION SELECT lower(btrim(entry)) FROM settings,
        jsonb_array_elements_text(value::jsonb->'emails') AS entry WHERE key='instructor_emails'
      UNION SELECT lower(btrim(email)) FROM users WHERE role='instructor'
    ), members AS (
      SELECT c.id,c.name,u.email,c.created_at AT TIME ZONE 'UTC' AS seen_at
      FROM customers c JOIN users u ON u.id=c.user_id
      WHERE u."emailVerified" IS NOT NULL AND c.merged_into IS NULL
        AND NOT EXISTS (SELECT 1 FROM excluded WHERE email=lower(btrim(u.email)))
    )`
}

// Read the source booking and entitlement records. Listing a guest never creates a customer.
export async function readDiverDirectory(db: NonNullable<typeof transactionDb>, offset: number) {
  const result = await db.execute(sql`
    WITH ${directoryMemberCtes()}, participants AS (
      SELECT p.*,nullif(lower(btrim(p.email)),'') AS mailbox,
        count(*) OVER (PARTITION BY p.activity_id,lower(btrim(p.email))) AS same_address
      FROM tioman_participants p
    ), roster AS (
      SELECT 'booking:'||b.id AS source_id, b.declarations->>'name' AS name,
        nullif(lower(btrim(b.guest_email)),'') AS email, false AS shared,
        b.created_at AT TIME ZONE 'UTC' AS seen_at, c.deadline
      FROM bookings b LEFT JOIN overseas_guest_claims c ON c.booking_id=b.id AND c.points>0
      WHERE b.customer_id IS NULL AND b.guest_email IS NOT NULL
      UNION ALL
      SELECT 'tioman:'||p.id,p.name,p.mailbox,p.mailbox IS NOT NULL AND p.same_address>1,
        p.completed_at, CASE WHEN e.award_points>0 THEN e.claim_deadline END
      FROM participants p LEFT JOIN tioman_entitlements e ON e.participant_id=p.id
      WHERE e.issued_customer_id IS NULL
    ), guest_rows AS (
      SELECT r.*, CASE WHEN email IS NULL OR shared THEN source_id ELSE 'email:'||email END AS identity
      FROM roster r
      WHERE NOT EXISTS (SELECT 1 FROM excluded x WHERE x.email=r.email)
        AND (r.shared OR NOT EXISTS (SELECT 1 FROM members m WHERE lower(btrim(m.email))=r.email))
        AND NOT EXISTS (SELECT 1 FROM customers c WHERE c.merged_into IS NOT NULL AND lower(btrim(c.email))=r.email)
    ), directory AS (
      SELECT 'member:'||id AS id,name,email,true AS member,false AS shared,seen_at,ARRAY[]::timestamptz[] AS deadlines FROM members
      UNION ALL
      SELECT identity,(array_agg(name ORDER BY (nullif(btrim(name),'') IS NULL),seen_at DESC NULLS LAST,source_id))[1],
        email,false,shared,max(seen_at),array_agg(DISTINCT deadline ORDER BY deadline) FILTER (WHERE deadline IS NOT NULL)
      FROM guest_rows GROUP BY identity,email,shared
    ), page AS (
      SELECT * FROM directory ORDER BY seen_at DESC NULLS LAST, name,id LIMIT 21 OFFSET ${offset}
    )
    SELECT d.id,d.name,d.email,d.member,d.shared,
      (SELECT jsonb_agg(jsonb_build_object('deadline',dt,'expired',dt<now()) ORDER BY dt)
       FROM unnest(d.deadlines) dt) AS claims, i.expires_at,i.closed_at,i.expired
    FROM page d LEFT JOIN LATERAL (
      SELECT inv.expires_at,inv.closed_at,inv.expires_at<=now() AS expired
      FROM registration_invitations inv
      WHERE NOT d.member AND NOT d.shared AND inv.target_email=d.email
        AND NOT EXISTS (SELECT 1 FROM registration_invitations next WHERE next.predecessor=inv.id)
        AND NOT EXISTS (SELECT 1 FROM registration_joins j WHERE j.invitation_id=inv.id)
      ORDER BY (inv.closed_at IS NULL AND inv.expires_at>now()) DESC,inv.created_at DESC,inv.id LIMIT 1
    ) i ON true ORDER BY d.seen_at DESC NULLS LAST,d.name,d.id
  `)
  return {
    divers: result.rows.slice(0, 20).map((row) => ({
      id: String(row.id),
      name: String(row.name ?? ''),
      email: row.email ? String(row.email) : null,
      member: Boolean(row.member),
      shared: Boolean(row.shared),
      claims: (row.claims ?? []) as ClaimDate[],
      invitation: row.expires_at
        ? {
            state: row.closed_at ? ('closed' as const) : row.expired ? ('expired' as const) : ('open' as const),
            at: new Date((row.closed_at as string) ?? (row.expires_at as string)).toISOString(),
          }
        : null,
    })),
    moreDivers: result.rows.length > 20,
  }
}
