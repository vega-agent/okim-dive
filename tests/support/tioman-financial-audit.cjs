// Runs on the guarded fixture connection just before cleanup. Return anonymized
// evidence suitable for the Plan 2 report; receipt snapshots contain contact data.
const assert = require('node:assert/strict')

async function auditTiomanCash(client, activityId, participantLabels) {
  const result = await client.query(
    `
    SELECT t.id AS transfer_id, t.total_minor, a.id AS allocation_id, a.participant_id,
      a.amount_minor, r.id AS receipt_id, r.snapshot, coalesce(f.returned_minor,0)::bigint AS returned_minor
    FROM tioman_transfers t
    LEFT JOIN tioman_allocations a ON a.transfer_id=t.id
    LEFT JOIN tioman_receipts r ON r.transfer_id=t.id
    LEFT JOIN LATERAL (SELECT sum(amount_minor) AS returned_minor FROM tioman_refunds
      WHERE allocation_id=a.id) f ON true
    WHERE t.activity_id=$1 ORDER BY t.version,t.id,a.participant_id`,
    [activityId],
  )
  const transfers = new Map()
  for (const row of result.rows) {
    assert.ok(row.allocation_id, 'Every transfer needs an allocation')
    assert.ok(row.receipt_id, 'Every transfer needs a receipt')
    assert.ok(participantLabels.has(row.participant_id), 'Every diver needs an anonymous audit label')
    if (!transfers.has(row.transfer_id))
      transfers.set(row.transfer_id, {
        receiptIds: new Set(),
        receiptLines: row.snapshot.lines.length,
        totalMinor: row.total_minor,
        allocations: [],
      })
    const transfer = transfers.get(row.transfer_id)
    transfer.receiptIds.add(row.receipt_id)
    assert.equal(row.snapshot.totalMinor, row.total_minor, 'Receipt total agrees with cash')
    const savedLine = row.snapshot.lines.find((line) => line.participantId === row.participant_id)
    assert.equal(savedLine?.amountMinor, row.amount_minor, 'Receipt line agrees with its allocation')
    const returnedMinor = Number(row.returned_minor)
    assert.ok(returnedMinor >= 0 && returnedMinor <= row.amount_minor, 'Cash returned within original source')
    transfer.allocations.push({
      participant: participantLabels.get(row.participant_id),
      amountMinor: row.amount_minor,
      returnedMinor,
    })
  }
  return Array.from(transfers.values(), (transfer, index) => {
    assert.equal(transfer.receiptIds.size, 1, 'One receipt per transfer')
    assert.equal(transfer.receiptLines, transfer.allocations.length, 'Receipt contains exactly the allocated lines')
    assert.equal(
      transfer.allocations.reduce((sum, line) => sum + line.amountMinor, 0),
      transfer.totalMinor,
    )
    return {
      transfer: index + 1,
      totalMinor: transfer.totalMinor,
      receipts: transfer.receiptIds.size,
      allocations: transfer.allocations,
    }
  })
}

module.exports = { auditTiomanCash }
