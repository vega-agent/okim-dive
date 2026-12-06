import { expect, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { openTiomanBrowserDb, openTiomanSession } from '../support/tioman-browser.mjs'

test('a signed-in overseas diver can read their existing receipt and log out', async ({page}) => {
  const viewer = await openTiomanSession(page,'diver')
  const pool = await openTiomanBrowserDb()
  const tx = await pool.connect()
  const id = 'tioman-browser-receipt-' + randomUUID()
  try {
    const snapshot = {
      schemaVersion:1, bookingId:id, currency:'MYR', kind:'received', customerName:'Overseas diver',
      amountMinor:20000, grossReceivedMinor:20000, netReceivedMinor:20000, refundedMinor:0, outstandingMinor:98000,
      paidOn:'2029-06-01', recordedAt:'2029-06-01T08:00:00Z', allocations:[{kind:'deposit',position:1,amountMinor:20000}],
    }
    await tx.query('BEGIN')
    await tx.query("INSERT INTO trips(id,slug,title_en,title_zh,price_amount,deposit_value) VALUES($1,$1,'Overseas fixture','海外测试',1180,200)",[id])
    await tx.query("INSERT INTO bookings(id,customer_id,product_id,currency,declarations,original_price_amount,departure_timezone,deposit_amount,balance_amount,status) VALUES($1,$2,$1,'MYR','{}',1180,'Asia/Kuala_Lumpur',200,980,'confirmed')",[id,viewer.customerId])
    await tx.query("INSERT INTO payments(id,booking_id,kind,amount,currency,receipt_no,verified_at,receipt_snapshot) VALUES($1,$1,'deposit',200,'MYR',$2,now(),$3)",[id,'RCT-TEST',JSON.stringify(snapshot)])
    await tx.query("INSERT INTO booking_stages(id,booking_id,kind,position,amount,due_date) VALUES ($1,$2,'deposit',1,200,'2029-06-01'),($3,$2,'final',3,980,'2029-06-15')", [id+'-deposit',id,id+'-final'])
    await tx.query("INSERT INTO payment_allocations(payment_id,stage_id,amount) VALUES ($1,$2,200)",[id,id+'-deposit'])
    await tx.query('COMMIT')
    await page.goto('/receipt/'+id)
    await expect(page.getByRole('heading',{name:'Receipt RCT-TEST'})).toBeVisible()
    await expect(page.getByText('MYR 980.00',{exact:true})).toBeVisible()
    await page.goto('/myokim')
    await expect(page.getByText('Overseas fixture',{exact:true}).first()).toBeVisible()
    await page.getByRole('button',{name:'Log out'}).click()
    await expect.poll(async ()=>(await tx.query('SELECT count(*)::int AS n FROM sessions WHERE "userId"=$1',[viewer.userId])).rows[0].n).toBe(0)
    await page.goto('/receipt/'+id)
    await expect(page).toHaveURL(/\/trips(?:\?|$)/)
  } finally {
    await tx.query('ROLLBACK')
    try {
      await tx.query('BEGIN')
      await tx.query('DELETE FROM payment_allocations WHERE payment_id=$1',[id])
      await tx.query('DELETE FROM booking_stages WHERE booking_id=$1',[id])
      await tx.query('DELETE FROM payments WHERE id=$1',[id])
      await tx.query('DELETE FROM bookings WHERE id=$1',[id])
      await tx.query('DELETE FROM trips WHERE id=$1',[id])
      await tx.query('COMMIT')
    } finally {
      tx.release()
      await pool.end()
      await viewer.cleanup()
    }
  }
})
