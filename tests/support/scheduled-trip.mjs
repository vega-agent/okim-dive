import { test as base } from '@playwright/test'
import { randomUUID } from 'node:crypto'

// Created and removed per checkout test. Never borrows owner bookings or catalog seats.
export function scheduledTripTest(sql, {requireSuppressedEmail = false} = {}) {
  return base.extend({
    tripSlug: async ({baseURL}, use) => {
      if (!['http://localhost:3100','http://127.0.0.1:3100'].includes(baseURL)) throw Error('Expected the loopback test preview')
      const navigationOrigin = requireSuppressedEmail ? process.env.PLAYWRIGHT_BASE_URL : process.env.OKIM_TEST_BASE_URL
      if (navigationOrigin && navigationOrigin !== baseURL) throw Error('Fixture and browser must use the same origin')
      if (requireSuppressedEmail && (process.env.OKIM_DISABLE_EMAILS !== '1' || process.env.AUTH_URL !== baseURL)) throw Error('Expected the email-suppressed test preview')
      const id = 'scheduled-sipadan-fixture-'+randomUUID()
      await sql.transaction([
        sql`INSERT INTO trips(id,slug,title_en,title_zh,sales_mode,status,published,sample,price_amount,deposit_type,deposit_value,
          balance_due_date,capacity,travel_start,travel_end,req_insurance)
          VALUES (${id},${id},'Sipadan scheduled fixture','西巴丹定期测试行程','scheduled','open',true,false,1200,'fixed',360,current_date+30,4,current_date+45,current_date+48,true)`,
        sql`INSERT INTO trip_deposits(id,trip_id,sort,amount,due_date,due_days)
          VALUES (${id+'-d1'},${id},0,360,current_date+10,35)`,
      ])
      try { await use(id) }
      finally {
        await sql.transaction([sql`DELETE FROM trip_deposits WHERE trip_id=${id}`, sql`DELETE FROM trips WHERE id=${id}`])
      }
    },
  })
}
