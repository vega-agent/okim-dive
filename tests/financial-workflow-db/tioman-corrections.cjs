const { test } = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { classFixture, form, actor } = require('../support/tioman-class-fixture.cjs')
const { originalTables, fingerprints } = require('../support/tioman-migration.cjs')
const { previewCorrection, saveCorrection } = require('../../src/lib/payment-correction-actions.ts')
const { recordTiomanOutcome, recordTiomanRefund } = require('../../src/lib/tioman-payment-actions.ts')
const { readTiomanReceipt, listTiomanDocuments } = require('../../src/lib/tioman-documents.ts')
const { localCalendarDate } = require('../../src/lib/payment-schedule.ts')

process.env.AUTH_SECRET = randomUUID()
process.env.IRIS_DOCUMENT_EMAIL = 'forward@example.com'

function scenario(name, exercise, kind = 'fun_dive') {
  test(name, () =>
    classFixture(
      async (f) => {
        const { client, activityId, students, version } = f
        console.log('Rollback fixture', actor, activityId, ...students)
        const query = async (sql, ...args) => (await client.query(sql, args)).rows
        await query("UPDATE tioman_activities SET start_day='2099-05-01',end_day='2099-05-02' WHERE id=$1", activityId)
        const tables = await originalTables(client)
        const request = async (source, rows, extra = {}) =>
          form({
            flow: 'tioman',
            activityId,
            receiptId: source.receiptId,
            operationKey: randomUUID(),
            expectedVersion: await version(),
            reason: 'Private evidence check',
            ...(rows && {
              bankDate: '2025-03-02',
              total: (rows.reduce((sum, [, minor]) => sum + minor, 0) / 100).toFixed(2),
              allocations: JSON.stringify(
                rows.map(([i, minor]) => ({ participantId: students[i], amount: (minor / 100).toFixed(2) })),
              ),
            }),
            ...extra,
          })
        async function review(input) {
          const result = await previewCorrection(input)
          assert.equal(result.status, 'preview', JSON.stringify(result))
          input.set('previewToken', result.previewToken)
          return result.impact
        }
        async function save(input) {
          const result = await saveCorrection(input)
          assert.equal(result.status, 'saved', JSON.stringify(result))
          await query('SET CONSTRAINTS ALL IMMEDIATE')
          await query('SET CONSTRAINTS ALL DEFERRED')
          console.log('Saved', result.correctionId, ...result.receiptIds)
          return result
        }
        async function blocked(input, key) {
          const before = await fingerprints(client, tables)
          if (!input.has('previewToken')) assert.equal((await previewCorrection(input)).messageKey, key)
          assert.equal((await saveCorrection(input)).messageKey, key)
          assert.deepEqual(await fingerprints(client, tables), before)
        }
        const legacy = async (source) => {
          await query("DELETE FROM audit_log WHERE entity='bank_evidence' AND entity_id=$1", source.transactionId)
        }
        await exercise({ ...f, query, request, review, save, blocked, legacy })
      },
      { kind },
    ),
  )
}

scenario(
  'one sponsor receipt moves a split, revises bank day and total, and retains the exact owner and timestamp',
  async (f) => {
    const source = await f.pay(
      [
        [0, 6000],
        [1, 6000],
      ],
      { payerEmail: actor + '@example.com' },
    )
    const input = await f.request(source, [
      [1, 5000],
      [2, 6000],
    ])
    const impact = await f.review(input)
    assert.equal(impact.balances.length, 3)
    const balance = (i) => impact.balances.find((row) => row.participantId === f.students[i])
    assert.equal(balance(0).before.placeSecured, true)
    assert.equal(balance(0).after.placeSecured, false)
    assert.equal(balance(1).after.outstandingMinor, 15000)
    assert.equal(balance(2).after.depositQualified, true)
    assert.equal(await f.version(), 2)
    const result = await f.save(input)
    assert.deepEqual(await saveCorrection(input), result)
    assert.equal(await f.version(), 3)
    assert.deepEqual(result.forwardIds, [])
    assert.equal(result.receiptIds.length, 1)
    const [id] = result.receiptIds
    const [row] = await f.query(
      `SELECT t.id,t.total_minor,t.payer_user_id,t.created_at=old.created_at AS preserved,
    sum(a.amount_minor)::int AS allocated FROM tioman_receipts r JOIN tioman_transfers t ON t.id=r.transfer_id
    JOIN tioman_allocations a ON a.transfer_id=t.id JOIN tioman_transfers old ON old.id=$2
    WHERE r.id=$1 GROUP BY t.id,old.created_at`,
      id,
      source.transactionId,
    )
    assert.equal(row.total_minor, 11000)
    assert.equal(row.allocated, 11000)
    assert.equal(row.payer_user_id, actor)
    assert.equal(row.preserved, true)
    assert.deepEqual(await readTiomanReceipt(f.tx, { id: actor }, source.receiptId), { withdrawn: true })
    assert.equal(await readTiomanReceipt(f.tx, { id: f.students[2] }, id), null)
    const receipt = await readTiomanReceipt(f.tx, { id: actor }, id)
    assert.equal(receipt.payerName, 'Mei')
    assert.equal(receipt.bankDate, '2025-03-02')
    assert.deepEqual(receipt.lines.map((l) => l.name).sort(), ['Student 1', 'Student 2'])
    assert.deepEqual(
      (await listTiomanDocuments(f.tx, { userId: actor })).map((d) => d.id),
      [id],
    )
    assert.deepEqual(
      await f.query('SELECT id FROM audit_log WHERE id=$1', 'cash-retired:tioman:' + source.transactionId),
      [{ id: 'cash-retired:tioman:' + source.transactionId }],
    )
    for (const [i, net] of [0, 5000, 6000].entries()) {
      const account = await f.account(i)
      assert.equal(account.netReceivedMinor, net)
      assert.equal(Boolean(account.depositQualifiedAt), i === 2)
      assert.equal(Boolean(account.placeSecuredAt), i === 2)
    }
    await f.blocked(await f.request(source, [[1, 5000]]), 'stale')
  },
)

scenario('an overdue hold stays overdue on loss, a newly secured overdue place requires reconfirmation', async (f) => {
  const source = await f.pay([[0, 6000]])
  await f.query("UPDATE tioman_parties SET hold_deadline='2020-01-01' WHERE activity_id=$1", f.activityId)
  const input = await f.request(source, [[0, 5000]])
  const impact = await f.review(input)
  assert.equal(impact.balances[0].overdue, true)
  assert.equal(impact.balances[0].after.placeSecured, false)
  const saved = await f.save(input)
  const next = await f.request({ receiptId: saved.receiptIds[0] }, [[1, 6000]])
  await f.blocked(next, 'reconfirm')
  next.set('shopReconfirmed', 'on')
  await f.review(next)
  await f.save(next)
  assert.ok((await f.account(1)).placeSecuredAt)
  assert.equal((await f.account(0)).placeSecuredAt, null)
  assert.equal(
    (await f.query('SELECT hold_status FROM tioman_parties WHERE id=$1', f.students[0]))[0].hold_status,
    'held',
  )
})

scenario(
  'no hold requires explicit shop reconfirmation when losing a place, released parties cannot be restored',
  async (f) => {
    const source = await f.pay([[0, 6000]])
    await f.query(
      "UPDATE tioman_parties SET hold_status='quoted',shop_hold_granted=false,hold_deadline=NULL WHERE id=$1",
      f.students[0],
    )
    const input = await f.request(source, [[1, 6000]])
    await f.blocked(input, 'reconfirm')
    input.set('shopReconfirmed', 'on')
    await f.review(input)
    await f.query("UPDATE tioman_parties SET hold_status='released' WHERE id=$1", f.students[1])
    await f.blocked(input, 'released')
  },
)

scenario(
  'only an unlinked duplicate can retire against a matching same-payer receipt, without issuing another receipt',
  async (f) => {
    const keep = await f.pay([[0, 6000]])
    const duplicate = await f.pay([[1, 6000]])
    const other = await f.pay([[2, 6000]], { payerName: 'Lou' })
    const request = (survivor) => f.request(duplicate, null, { survivorId: survivor.receiptId })
    await f.blocked(await request(keep), 'evidence_conflict')
    await f.legacy(duplicate)
    await f.blocked(await request(other), 'evidence_conflict')
    await f.blocked(await f.request(duplicate, [[2, 5000]]), 'evidence_required')
    const input = await request(keep)
    const impact = await f.review(input)
    assert.equal(impact.survivorId, keep.receiptId)
    assert.deepEqual(impact.matches, [])
    const result = await f.save(input)
    assert.equal(result.survivorId, keep.receiptId)
    assert.deepEqual(result.receiptIds, [])
    assert.equal((await f.account(1)).netReceivedMinor, 0)
    assert.equal((await f.account(0)).netReceivedMinor, 6000)
    assert.equal(await f.version(), 5)
    assert.deepEqual(
      (await listTiomanDocuments(f.tx, { portal: true })).map((r) => r.id).sort(),
      [keep.receiptId, other.receiptId].sort(),
    )
  },
)

scenario(
  'a new match blocks stale review, two genuine credits require distinct evidence and explicit confirmation',
  async (f) => {
    const source = await f.pay([[0, 4000]])
    const input = await f.request(source, [[1, 6000]])
    await f.review(input)
    const equal = await f.pay([[2, 6000]], { bankDate: '2025-03-02' })
    await f.blocked(input, 'stale')
    input.set('expectedVersion', await f.version())
    const impact = await f.review(input)
    assert.equal(impact.matches[0].receiptId, equal.receiptId)
    await f.blocked(input, 'possible_duplicate')
    input.set('confirmDistinct', 'on')
    await f.save(input)
    assert.equal((await f.account(1)).netReceivedMinor, 6000)
    assert.equal((await f.account(2)).netReceivedMinor, 6000)
  },
)

scenario(
  'malformed, future, excessive, stale, wrong activity, no-op and out-of-capacity requests leave all rows intact',
  async (f) => {
    const source = await f.pay([[0, 6000]])
    for (const [override, key] of [
      [{ total: '51' }, 'invalid'],
      [{ bankDate: '2099-01-01' }, 'invalid'],
      [{ bankDate: '2025-02-30' }, 'invalid'],
      [{ activityId: randomUUID() }, 'invalid'],
      [{ expectedVersion: 1 }, 'stale'],
      [{ allocations: JSON.stringify([{ participantId: randomUUID(), amount: '50' }]) }, 'invalid'],
      [{ payerName: 'Mallory' }, 'invalid'],
    ])
      await f.blocked(await f.request(source, [[1, 5000]], override), key)
    await f.blocked(await f.request(source, [[0, 6000]], { bankDate: '2025-03-01' }), 'invalid')
    await f.blocked(await f.request(source, [[1, 20001]]), 'excess')
    await f.query('UPDATE tioman_activities SET capacity=2 WHERE id=$1', f.activityId)
    await f.blocked(await f.request(source, [[1, 5000]]), 'capacity')
  },
)

scenario(
  'attendance, cancellation, old in-flight mail, missing shop confirmation and start day each stop posting',
  async (f) => {
    const source = await f.pay([[0, 6000]])
    const input = await f.request(source, [[1, 5000]])
    await f.review(input)
    await f.query("UPDATE tioman_participants SET attendance_state='no_show' WHERE id=$1", f.students[0])
    await f.blocked(input, 'attendance')
    await f.query(
      "UPDATE tioman_participants SET attendance_state='pending',delivery_state='withdrawn' WHERE id=$1",
      f.students[0],
    )
    await f.blocked(input, 'closed')
    await f.query("UPDATE tioman_participants SET delivery_state='active' WHERE id=$1", f.students[0])
    await f.query(
      "UPDATE tioman_document_mail SET status='sending',attempted_at='2020-01-01' WHERE id=$1",
      source.receiptId,
    )
    await f.blocked(input, 'sending')
    await f.query("UPDATE tioman_document_mail SET status='suppressed' WHERE id=$1", source.receiptId)
    await f.query(
      'UPDATE tioman_activities SET shop_confirmed_by=null,shop_confirmed_at=null WHERE id=$1',
      f.activityId,
    )
    await f.blocked(input, 'availability')
    await f.query(
      'UPDATE tioman_activities SET start_day=$2 WHERE id=$1',
      f.activityId,
      localCalendarDate(new Date(), 'Asia/Kuala_Lumpur'),
    )
    await f.blocked(input, 'closed')
  },
)

scenario(
  'gaining or losing a group price tier cannot automatically change agreed fees',
  async (f) => {
    const paid = await f.pay([
      [0, 85000],
      [1, 85000],
    ])
    await f.blocked(await f.request(paid, [[0, 85000]]), 'group_price')
    await f.blocked(
      await f.request(paid, [
        [0, 85000],
        [1, 85000],
        [2, 70000],
      ]),
      'group_price',
    )
  },
  'open_water',
)

scenario('date-only change preserves a protected fee, dropping below settlement cannot erase protection', async (f) => {
  const paid = await f.pay([[0, 20000]])
  await f.blocked(await f.request(paid, [[0, 19999]]), 'protected_fee')
  const input = await f.request(paid, [[0, 20000]])
  await f.review(input)
  await f.save(input)
  assert.equal((await f.account(0)).settledOnce, true)
})

scenario(
  'earlier guest payment keeps its recording order over two corrections, later printed receipt stays current',
  async (f) => {
    const paid = await f.pay([[0, 4000]])
    const later = await f.pay([[0, 4000]])
    let current = paid
    for (const minor of [5000, 5500]) {
      const input = await f.request(current, [[0, minor]], { documentLocale: 'zh' })
      await f.review(input)
      const result = await f.save(input)
      assert.deepEqual(result.forwardIds, result.receiptIds)
      assert.equal(result.mailUnconfirmed, undefined)
      current = { receiptId: result.receiptIds[0] }
      const [row] = await f.query(
        'SELECT r.snapshot,m.status,m.body FROM tioman_receipts r JOIN tioman_document_mail m USING(id) WHERE r.id=$1',
        current.receiptId,
      )
      assert.equal(row.snapshot.lines[0].previousNetMinor, 0)
      assert.equal(row.snapshot.lines[0].outstandingMinor, 20000 - minor)
      assert.equal(row.status, 'suppressed')
      assert.doesNotMatch(row.body, /Private evidence check/)
      assert.equal((await f.account(0)).netReceivedMinor, minor + 4000)
    }
    assert.deepEqual(
      (await listTiomanDocuments(f.tx, { portal: true })).map((r) => r.id).sort(),
      [later.receiptId, current.receiptId].sort(),
    )
  },
)

async function refund(f, allocationId, extra = {}) {
  return recordTiomanRefund(
    form({
      activityId: f.activityId,
      participantId: f.students[0],
      expectedVersion: await f.version(),
      allocationId,
      mutationKey: randomUUID(),
      reason: 'Returned to sponsor',
      bankDate: '2025-04-15',
      amount: '10',
      ...extra,
    }),
  )
}

scenario(
  'a prior real refund blocks a correction even when the original bank credit is still current',
  async (f) => {
    const paid = await f.pay([
      [0, 170000],
      [1, 85000],
    ])
    await f.pay([[2, 70000]])
    const [line] = await f.query('SELECT id FROM tioman_allocations WHERE participant_id=$1', f.students[0])
    assert.equal((await refund(f, line.id)).status, 'saved')
    await f.blocked(
      await f.request(paid, [
        [0, 170000],
        [1, 85000],
      ]),
      'refund',
    )
  },
  'open_water',
)

for (const [kind, fee, points, remaining] of [
  ['fun_dive', 20000, 200, 190],
  ['open_water', 170000, 800, 800],
]) {
  scenario(
    kind + ' completion uses the corrected start-day payment and real refunds target only the new allocation',
    async (f) => {
      const id = f.students[0],
        email = id + '@example.com'
      await f.query('INSERT INTO users(id,email,"emailVerified") VALUES($1,$2,$3)', id, email, '2025-01-01 00:00:00')
      await f.query('INSERT INTO customers(id,user_id,email,name) VALUES($1,$1,$2,$1)', id, email)
      await f.query(
        "INSERT INTO settings(key,value) VALUES('tioman_rewards',$1)",
        JSON.stringify({ version: 'fixture', open_water: 800, fun_dive: true }),
      )
      const source = await f.pay([[0, 5000]], { bankDate: '2025-04-02' })
      const [old] = await f.query('SELECT id FROM tioman_allocations WHERE transfer_id=$1', source.transactionId)
      const input = await f.request(source, [[0, fee]], { bankDate: '2025-04-01' })
      const impact = await f.review(input)
      assert.equal(impact.balances[0].after.settledByStart, true)
      const saved = await f.save(input)
      assert.equal((await f.account(0)).settledOnce, true)
      assert.deepEqual(await f.query('SELECT id FROM points_ledger WHERE customer_id=$1', id), [])
      const [line] = await f.query(
        'SELECT a.id FROM tioman_allocations a JOIN tioman_receipts r USING(transfer_id) WHERE r.id=$1',
        saved.receiptIds[0],
      )
      await f.query(
        "UPDATE tioman_activities SET start_day='2025-04-01',end_day='2025-04-03' WHERE id=$1",
        f.activityId,
      )
      const { verifyTiomanStartPayment } = require('../../src/lib/tioman-visits.ts')
      assert.equal(await verifyTiomanStartPayment(f.tx, id, '2025-03-31', fee), false)
      assert.equal(await verifyTiomanStartPayment(f.tx, id, '2025-04-01', fee), true)
      const result = await recordTiomanOutcome(
        form({
          activityId: f.activityId,
          participantId: id,
          expectedVersion: await f.version(),
          mutationKey: randomUUID(),
          outcome: 'complete',
          attendanceConfirmed: 'on',
          participantEmail: email,
          confirmedParticipantEmail: email,
        }),
      )
      assert.equal(result.status, 'saved', JSON.stringify(result))
      const earned = () => f.query('SELECT sum(points)::int AS points FROM points_ledger WHERE customer_id=$1', id)
      assert.deepEqual(await earned(), [{ points }])
      assert.deepEqual(await refund(f, old.id, { completedCorrection: 'on' }), {
        status: 'invalid',
        field: 'allocationId',
      })
      assert.equal((await refund(f, line.id, { completedCorrection: 'on' })).status, 'saved')
      assert.deepEqual(await earned(), [{ points: remaining }])
      assert.equal((await f.account(0)).netReceivedMinor, fee - 1000)
    },
    kind,
  )
}

scenario(
  'review shows the actual issued names, a new account cannot take a guest document, and a mail failure stays saved',
  async (f) => {
    const id = f.students[0],
      email = id + '@example.com'
    const paid = await f.pay([[0, 6000]], { payerEmail: email })
    await f.query('INSERT INTO users(id,email,"emailVerified") VALUES($1,$2,$3)', id, email, '2025-01-01 00:00:00')
    await f.query("UPDATE tioman_participants SET name='New name' WHERE id=$1", id)
    const input = await f.request(paid, [[0, 6000]])
    const impact = await f.review(input)
    assert.equal(impact.receipts[0].before.lines[0].name, 'Student 0')
    assert.equal(impact.receipts[0].after.lines[0].name, 'New name')
    const mailbox = process.env.IRIS_DOCUMENT_EMAIL
    delete process.env.IRIS_DOCUMENT_EMAIL
    try {
      const saved = await f.save(input)
      assert.equal(saved.mailUnconfirmed, true)
      assert.deepEqual(saved.receiptIds, saved.forwardIds)
      assert.equal(await readTiomanReceipt(f.tx, { id }, saved.receiptIds[0]), null)
      assert.deepEqual(await saveCorrection(input), saved)
      assert.equal(await f.version(), 3)
    } finally {
      process.env.IRIS_DOCUMENT_EMAIL = mailbox
    }
  },
)

scenario(
  'a match to an unlinked credit requires evidence and a conflicting instructor calendar blocks posting',
  async (f) => {
    const source = await f.pay([[0, 4000]])
    const other = await f.pay([[1, 6000]], { bankDate: '2025-03-02' })
    await f.legacy(other)
    const input = await f.request(source, [[1, 6000]])
    await f.blocked(input, 'legacy_match')
    assert.equal((await previewCorrection(input)).receiptId, other.receiptId)
    const draft = await f.request(source, [[1, 5000]])
    await f.review(draft)
    const conflict = randomUUID()
    await f.query(
      `INSERT INTO tioman_activities(id,kind,instructor_id,shop,start_day,end_day,capacity)
    SELECT $1,kind,instructor_id,shop,start_day,end_day,capacity FROM tioman_activities WHERE id=$2`,
      conflict,
      f.activityId,
    )
    await f.query(
      `INSERT INTO tioman_parties(id,activity_id,organiser_name,organiser_phone,intake_channel)
    VALUES ($1,$1,'Test','123','walk_in')`,
      conflict,
    )
    await f.blocked(draft, 'availability')
  },
)

scenario('an owner cannot retire two unmatched amounts or dates and must link the survivor first', async (f) => {
  const duplicate = await f.pay([[0, 4000]])
  const wrongDay = await f.pay([[1, 4000]], { bankDate: '2025-03-02' })
  const wrongTotal = await f.pay([[2, 5000]])
  const unlinked = await f.pay([[1, 4000]])
  await f.legacy(duplicate)
  await f.legacy(unlinked)
  const request = (other) => f.request(duplicate, null, { survivorId: other.receiptId })
  await f.blocked(await request(wrongDay), 'evidence_conflict')
  await f.blocked(await request(wrongTotal), 'evidence_conflict')
  await f.blocked(await request(unlinked), 'evidence_required')
  assert.equal((await previewCorrection(await request(unlinked))).receiptId, unlinked.receiptId)
})

scenario(
  'a reduced deposit cannot rely on the very group discount the original transfer unlocked',
  async (f) => {
    const paid = await f.pay([
      [0, 85000],
      [1, 85000],
      [2, 70000],
    ])
    assert.equal((await f.account(0)).depositMinor, 70000)
    await f.blocked(
      await f.request(paid, [
        [0, 75000],
        [1, 85000],
        [2, 70000],
      ]),
      'group_price',
    )
    await f.blocked(
      await f.request(paid, [
        [0, 50000],
        [1, 50000],
        [2, 50000],
      ]),
      'group_price',
    )
  },
  'open_water',
)

scenario(
  'a legacy raised deposit with no withdrawal record needs group review before preserving either flag',
  async (f) => {
    const paid = await f.pay([[0, 90000]])
    await f.query(
      'UPDATE tioman_participants SET initial_deposit_minor=85000,deposit_minor=90000,price_minor=180000 WHERE id=$1',
      f.students[0],
    )
    await f.blocked(await f.request(paid, [[0, 87000]]), 'group_price')
  },
  'open_water',
)

for (const [change, revised, sponsored, bankDate, later] of [
  ['reducing a later instalment', 2000, false, '2025-03-03', true],
  ['a bank date change', 85000, false, '2025-03-02'],
  ['a larger payment', 87500, false, '2025-03-01'],
  ["a change to a sponsor's other line", 85000, true, '2025-03-01'],
]) {
  scenario(
    change + ' preserves the place earned before a withdrawal raised the deposit',
    async (f) => {
      const { recordTiomanCancellation } = require('../../src/lib/tioman-payment-actions.ts')
      const paid = await f.pay(
        sponsored
          ? [
              [0, 85000],
              [2, 10000],
            ]
          : [[0, 85000]],
      )
      await f.pay([[1, 85000]])
      const result = await recordTiomanCancellation(
        form({
          activityId: f.activityId,
          participantId: f.students[1],
          expectedVersion: await f.version(),
          mutationKey: randomUUID(),
          cause: 'diver_withdrawal',
          resolution: 'refund',
          rate: 'tier',
          reason: 'Revised rate agreed',
        }),
      )
      assert.equal(result.status, 'saved')
      if (later) {
        // Updating capacity uses the reschedule action but keeps the same place.
        const { saveTiomanBooking } = require('../../src/lib/tioman-booking-actions.ts')
        const [activity] = await f.query('SELECT * FROM tioman_activities WHERE id=$1', f.activityId)
        const changed = await saveTiomanBooking(form({
          mode: 'reschedule', activityId: f.activityId, partyId: f.students[0], mutationKey: randomUUID(),
          expectedVersion: activity.version, instructorId: activity.instructor_id, instructorConfirmed: 'on',
          shop: activity.shop, shopConfirmed: 'on', startDay: '2099-05-01', endDay: '2099-05-02', capacity: 3,
        }))
        assert.equal(changed.status, 'saved', JSON.stringify(changed))
      }
      const source = later ? await f.pay([[0, 2500]], { bankDate: '2025-03-03' }) : paid
      const prior = await f.account(0)
      assert.equal(prior.feeMinor, 180000)
      assert.equal(prior.depositMinor, 90000)
      assert.ok(prior.depositQualifiedAt)
      assert.ok(prior.placeSecuredAt)
      const input = await f.request(
        source,
        sponsored
          ? [
              [0, revised],
              [2, 15000],
            ]
          : [[0, revised]],
        {
          bankDate,
        },
      )
      const impact = await f.review(input)
      const preview = impact.balances.find((row) => row.participantId === f.students[0])
      assert.equal(preview.after.depositQualified, true)
      assert.equal(preview.after.placeSecured, true)
      await f.save(input)
      const after = await f.account(0)
      assert.deepEqual(after.depositQualifiedAt, prior.depositQualifiedAt)
      assert.deepEqual(after.placeSecuredAt, prior.placeSecuredAt)
      const received = later ? 87000 : revised
      assert.equal(after.netReceivedMinor, received)
      assert.equal(after.outstandingMinor, 180000 - received)
      if (sponsored) assert.equal((await f.account(2)).netReceivedMinor, 15000)
      if (later) {
        // The RM20 received after repricing cannot prove the original RM850
        // was covered. If even the combined cash is short, restore the hold.
        await f.blocked(await f.request(paid, [[0, 84000]]), 'group_price')
        const lost = await f.request(paid, [[0, 82000]])
        const loss = await f.review(lost)
        assert.equal(loss.balances[0].after.depositQualified, false)
        assert.equal(loss.balances[0].after.placeSecured, false)
        await f.save(lost)
        assert.equal((await f.account(0)).placeSecuredAt, null)
        assert.equal((await f.account(0)).depositQualifiedAt, null)
        // RM840 + RM60 earns a new place on the RM900 terms. The old
        // RM850 qualification no longer protects a reduction to RM870.
        const requalified = await f.pay([[0, 6000]])
        const restored = await f.account(0)
        assert.equal(restored.netReceivedMinor, 90000)
        assert.ok(restored.depositQualifiedAt)
        assert.ok(restored.placeSecuredAt)
        const reduced = await f.request(requalified, [[0, 3000]])
        const revisedBalance = (await f.review(reduced)).balances[0].after
        assert.equal(revisedBalance.netReceivedMinor, 87000)
        assert.equal(revisedBalance.depositQualified, false)
        assert.equal(revisedBalance.placeSecured, false)
        await f.query(
          "UPDATE tioman_parties SET hold_status='quoted',shop_hold_granted=false,hold_deadline=NULL WHERE id=$1",
          f.students[0],
        )
        reduced.delete('previewToken')
        await f.blocked(reduced, 'reconfirm')
        reduced.set('shopReconfirmed', 'on')
        await f.review(reduced)
        await f.save(reduced)
        assert.equal((await f.account(0)).placeSecuredAt, null)
        assert.equal((await f.account(0)).depositQualifiedAt, null)
      }
    },
    'open_water',
  )
}
