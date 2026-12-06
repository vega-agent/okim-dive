const assert = require('node:assert/strict')

const fixture = `
  INSERT INTO users(id,email) VALUES ('audit','audit@example.com');
  INSERT INTO trips(id,slug,title_en,title_zh,price_amount,deposit_value) VALUES ('audit','audit','Demo','Demo',1300,50);
  INSERT INTO customers(id,name,email) VALUES ('audit','Demo','demo@example.com');
  INSERT INTO policy_versions(id,kind,version,body_en,body_zh) VALUES ('audit','terms',333,'Test','Test');
  INSERT INTO bookings(id,customer_id,product_id,currency,declarations,original_price_amount,departure_timezone,policy_version_id)
    VALUES ('audit','audit','audit','SGD','{}',1300,'Asia/Singapore','audit');
  INSERT INTO booking_stages(id,booking_id,kind,position,amount,due_date) VALUES ('audit','audit','deposit',1,200,'2030-06-01');
  INSERT INTO payments(id,booking_id,kind,amount,currency) VALUES ('audit','audit','deposit',200,'SGD');
  INSERT INTO payment_allocations(payment_id,stage_id,amount) VALUES ('audit','audit',200);
  INSERT INTO points_ledger(id,customer_id,booking_id,payment_id,type,points) VALUES ('audit','audit','audit','audit','earned',20);
  INSERT INTO inquiries(id,name,email,message) VALUES ('audit','Organiser','org@example.com','Class');
  INSERT INTO tioman_activities(id,kind,instructor_id,shop,start_day,end_day,capacity)
    SELECT 'audit','open_water',id,'Test shop','2030-06-01','2030-06-03',3 FROM tioman_instructors WHERE is_iris;
  INSERT INTO tioman_parties(id,activity_id,source_inquiry_id,intake_channel,organiser_name,organiser_phone)
    VALUES ('audit','audit','audit','website','Organiser','Test phone');
  INSERT INTO tioman_participants(id,activity_id,party_id,name,price_minor,deposit_minor)
    VALUES ('audit','audit','audit','Diver',170000,85000);
`

async function originalTables(client) {
  return (
    await client.query(`SELECT table_name, string_agg(quote_ident(column_name), ',' ORDER BY ordinal_position) AS columns
    FROM information_schema.columns WHERE table_schema='public' GROUP BY table_name ORDER BY table_name`)
  ).rows
}

async function fingerprints(client, tables) {
  const queries = tables.map(({ table_name, columns }) => {
    assert.match(table_name, /^\w+$/)
    return `SELECT '${table_name}' AS name, count(*)::int AS rows,
      md5(coalesce(string_agg(to_jsonb(t)::text, '|' ORDER BY to_jsonb(t)::text),'')) AS digest
      FROM (SELECT ${columns} FROM public."${table_name}") t`
  })
  return (await client.query(queries.join(' UNION ALL '))).rows
}

module.exports = { fixture, originalTables, fingerprints }
