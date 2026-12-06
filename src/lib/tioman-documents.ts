import { receiptReference } from './payment-documents'
import { and, eq } from 'drizzle-orm'
import type { transactionDb } from '@/db'
import { tiomanReceipts, tiomanTransfers } from '@/db/schema'

type ReceiptLine = { name: string; amountMinor: number }
function printableLines(snapshot: unknown, totalMinor: number): ReceiptLine[] | null {
  if (!snapshot || typeof snapshot !== 'object' || !('lines' in snapshot) || !Array.isArray(snapshot.lines)) return null
  const lines: ReceiptLine[] = []
  for (const line of snapshot.lines) {
    if (!line || typeof line.name !== 'string' || !Number.isSafeInteger(line.amountMinor) || line.amountMinor <= 0)
      return null
    lines.push({ name: line.name, amountMinor: line.amountMinor })
  }
  return lines.reduce((sum, line) => sum + line.amountMinor, 0) === totalMinor ? lines : null
}

export async function readTiomanReceipt(
  db: NonNullable<typeof transactionDb>,
  viewer: { id?: string; role?: string | null },
  receiptId: string,
) {
  if (!viewer.id || !receiptId.startsWith('tioman-')) return null
  const [row] = await db
    .select({
      receiptId: tiomanReceipts.id,
      payerName: tiomanTransfers.payerName,
      reference: tiomanTransfers.reference,
      bankDate: tiomanTransfers.bankDate,
      totalMinor: tiomanTransfers.totalMinor,
      snapshot: tiomanReceipts.snapshot,
    })
    .from(tiomanReceipts)
    .innerJoin(tiomanTransfers, eq(tiomanTransfers.id, tiomanReceipts.transferId))
    .where(
      and(
        eq(tiomanReceipts.id, receiptId),
        viewer.role === 'instructor' ? undefined : eq(tiomanTransfers.payerUserId, viewer.id),
      ),
    )
  if (!row) return null
  const { snapshot, ...header } = row
  const lines = printableLines(snapshot, header.totalMinor)
  return lines && { ...header, number: receiptReference('RCT-' + receiptId), lines }
}
