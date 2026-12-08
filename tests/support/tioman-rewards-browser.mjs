// Imported only after the isolated browser app and its PostgreSQL target are attested.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'

const rewardPolicy = {
  version: 'fixture-v1',
  expiryMonths: 12,
  open_water: 800,
  advanced_open_water: 1200,
  fun_dive: true,
}
const redemptionPolicy = { earnRmPerPoint: 2.5, redeemValue: 0.05, expiryMonths: 12, capPct: 20 }

async function transaction(pool, run) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const result = await run(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

export async function seedRewardClass(pool, actor, sponsor, graduate, returning) {
  const id = randomUUID()
  const joinEmail = 'reward-' + id + '@example.com'
  const clock = 'fixture_clock_' + id.replaceAll('-', '')
  await transaction(pool, async (db) => {
    // Deliberately insert-only. A concurrent or populated settings fixture must survive untouched.
    await db.query("INSERT INTO settings(key,value) VALUES ('tioman_rewards',$1),('points_rules',$2)", [
      rewardPolicy,
      redemptionPolicy,
    ])
    await db.query(
      `INSERT INTO tioman_activities(id,kind,instructor_id,shop,start_day,end_day,capacity,
      course_tiers_minor,instructor_confirmed_by,instructor_confirmed_at,shop_confirmed_by,shop_confirmed_at)
      SELECT $1,'open_water',id,'Reward class',current_date-4,current_date-2,3,
      '{"1":140000,"2":140000,"3":140000,"4":140000}',$2,now(),$2,now() FROM tioman_instructors WHERE is_iris`,
      [id, actor],
    )
    await db.query(
      `INSERT INTO tioman_parties(id,activity_id,intake_channel,organiser_name,organiser_email,
      hold_status,shop_hold_granted,hold_deadline) VALUES($1,$1,'walk_in','Sponsor',$2,'held',true,current_date+1)`,
      [id, sponsor.email],
    )
    for (const [tag, email] of [
      ['A', graduate.email],
      ['B', joinEmail],
      ['C', returning.email],
    ])
      await db.query(
        `INSERT INTO tioman_participants(id,activity_id,party_id,name,email,price_minor,deposit_minor)
        VALUES($1,$2,$2,$3,$4,140000,70000)`,
        [id + tag, id, 'Student ' + tag, email],
      )

    // Set B’s original attendance event to yesterday, one minute past Malaysia midnight.
    // The app reads that persisted event as its first completion. No completion/deadline is amended.
    await db.query(`CREATE FUNCTION ${clock}() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        NEW.recorded_at := (((now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date - 1) + time '00:01') AT TIME ZONE 'Asia/Kuala_Lumpur';
        RETURN NEW;
      END $$;
      CREATE TRIGGER ${clock} BEFORE INSERT ON tioman_outcomes FOR EACH ROW
        WHEN (NEW.participant_id='${id}B' AND NEW.outcome='complete') EXECUTE FUNCTION ${clock}()`)
    await db.query(
      `INSERT INTO trips(id,slug,status,price_amount,deposit_type,deposit_value,title_en,title_zh,
      currency,travel_start,travel_end,departure_timezone) VALUES($1,$1,'open',1000,'fixed',300,'Island voyage','海岛行程',
      'MYR',current_date+60,current_date+65,'Asia/Kuala_Lumpur')`,
      [id],
    )
    await db.query(
      `INSERT INTO bookings(id,customer_id,product_id,currency,original_price_amount,departure_timezone,
      deposit_amount,balance_amount,declarations,hold_expires_at) VALUES($1,$2,$1,'MYR',1000,'Asia/Kuala_Lumpur',
      300,700,'{}',current_date+14)`,
      [id, graduate.customerId],
    )
    await db.query(
      `INSERT INTO booking_stages(id,booking_id,kind,position,amount,due_date) VALUES
      ($1||'-dep',$1,'deposit',1,300,current_date+14),($1||'-final',$1,'final',3,700,current_date+30)`,
      [id],
    )
    await db.query('INSERT INTO invoices(id,booking_id,number) VALUES($1,$1,$2)', [id, 'INV-' + id.slice(0, 8)])
  })
  const dates = (
    await pool.query(`SELECT to_char(current_date-5,'YYYY-MM-DD') as payment_day,
    to_char(now() AT TIME ZONE 'Asia/Kuala_Lumpur','YYYY-MM-DD') as today`)
  ).rows[0]
  return {
    id,
    joinEmail,
    ...dates,
    async cleanup() {
      await transaction(pool, async (db) => {
        await db.query(`DROP TRIGGER ${clock} ON tioman_outcomes; DROP FUNCTION ${clock}()`)
        await db.query('SET CONSTRAINTS ALL DEFERRED')
        const ownerIds = (await db.query('SELECT id FROM customers WHERE email=$1', [joinEmail])).rows.map(
          (r) => r.id,
        )
        const accounts = [graduate.customerId, returning.customerId, ...ownerIds, sponsor.customerId]
        const hasRewards = (
          await db.query("SELECT to_regclass('public.tioman_entitlements') IS NOT NULL AS installed")
        ).rows[0].installed
        if (hasRewards) {
          await db.query(
            `UPDATE tioman_entitlements SET issued_ledger_id=NULL,issued_customer_id=NULL
          WHERE participant_id IN (SELECT id FROM tioman_participants WHERE activity_id=$1) AND issued_ledger_id IS NOT NULL`,
            [id],
          )
        }
        await db.query('DELETE FROM points_ledger WHERE customer_id=ANY($1::text[])', [accounts])
        if (hasRewards)
          await db.query(
            `DELETE FROM tioman_entitlements WHERE participant_id IN
        (SELECT id FROM tioman_participants WHERE activity_id=$1)`,
            [id],
          )
        for (const table of ['invoices', 'booking_stages'])
          await db.query('DELETE FROM ' + table + ' WHERE booking_id=$1', [id])
        await db.query('DELETE FROM bookings WHERE id=$1', [id])
        await db.query('DELETE FROM trips WHERE id=$1', [id])
        await db.query('DELETE FROM tioman_document_mail WHERE activity_id=$1', [id])
        const financial = [
          ['tioman_outcomes', 'activity_id=$1'],
          ['tioman_refunds', 'allocation_id IN (SELECT id FROM tioman_allocations WHERE activity_id=$1)'],
          ['tioman_receipts', 'transfer_id IN (SELECT id FROM tioman_transfers WHERE activity_id=$1)'],
          ['tioman_allocations', 'activity_id=$1'],
          ['tioman_transfers', 'activity_id=$1'],
          ['tioman_price_changes', 'participant_id IN (SELECT id FROM tioman_participants WHERE activity_id=$1)'],
        ]
        for (const [table, where] of financial) {
          await db.query('ALTER TABLE ' + table + ' DISABLE TRIGGER tioman_cash_immutable')
          await db.query('DELETE FROM ' + table + ' WHERE ' + where, [id])
          await db.query('ALTER TABLE ' + table + ' ENABLE TRIGGER tioman_cash_immutable')
        }
        for (const table of ['tioman_visits', 'tioman_participants', 'tioman_parties'])
          await db.query('DELETE FROM ' + table + ' WHERE activity_id=$1', [id])
        await db.query('DELETE FROM tioman_activities WHERE id=$1', [id])
        await db.query(
          'DELETE FROM audit_log WHERE actor_user_id=$1 OR actor_user_id IN (SELECT id FROM users WHERE email=$2)',
          [actor, joinEmail],
        )
        await db.query("DELETE FROM audit_log WHERE action='invitation_mail_attempt' AND meta->>'invitationId'=$1", [id + 'B'])
        await db.query('DELETE FROM verification_tokens WHERE identifier=$1', [joinEmail])
        await db.query('DELETE FROM signup_names WHERE email=$1', [joinEmail])
        await db.query('DELETE FROM sessions WHERE "userId" IN (SELECT id FROM users WHERE email=$1)', [joinEmail])
        await db.query('DELETE FROM customers WHERE email=$1', [joinEmail])
        await db.query('DELETE FROM users WHERE email=$1', [joinEmail])
        for (const [key, value] of [
          ['tioman_rewards', rewardPolicy],
          ['points_rules', redemptionPolicy],
        ])
          assert.equal(
            (await db.query('DELETE FROM settings WHERE key=$1 AND value::jsonb=$2::jsonb', [key, value]))
              .rowCount,
            1,
          )
      })
    },
  }
}

export async function verifyByCallback(page, pool, email) {
  const secret = process.env.TIOMAN_TEST_AUTH_SECRET
  assert.ok(secret?.length >= 64, 'Expected per-run browser auth fixture secret')
  const token = randomUUID()
  const hash = createHash('sha256')
    .update(token + secret)
    .digest('hex')
  await pool.query(
    "INSERT INTO verification_tokens(identifier,token,expires) VALUES($1,$2,(now() AT TIME ZONE 'UTC')+interval '10 minutes')",
    [email, hash],
  )
  const base = process.env.TIOMAN_BASE_URL
  const callback = new URL('/api/auth/callback/resend', base)
  callback.searchParams.set('email', email)
  callback.searchParams.set('token', token)
  // No My Okim read until the test has checked issuance from verified provisioning itself.
  callback.searchParams.set('callbackUrl', base + '/')
  const landing = await page.goto(callback.href)
  assert.equal(landing?.status(), 200)
  const destination = new URL(page.url())
  // Next's dev server can canonicalize the isolated numeric loopback to localhost.
  assert.ok(['127.0.0.1', 'localhost'].includes(destination.hostname))
  assert.equal(destination.protocol, 'http:')
  assert.equal(destination.port, new URL(base).port)
  assert.equal(destination.pathname, '/')
  assert.equal(
    (await pool.query('SELECT token FROM verification_tokens WHERE identifier=$1 AND token=$2', [email, hash]))
      .rowCount,
    0,
  )
}
