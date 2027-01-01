import { currentCash } from './payment-history'
import { receiptReference } from './payment-documents'
import { createHash } from 'node:crypto'
import type { CalendarTransaction } from './instructor-availability'
import type { TiomanDocumentKind } from './tioman-document-format'
import { and, eq, isNotNull, sql } from 'drizzle-orm'
import type { transactionDb } from '@/db'
import {
  tiomanReceipts,
  tiomanTransfers,
  tiomanOutcomes as outcomes,
  tiomanRefunds as refunds,
  users,
} from '@/db/schema'

type ReceiptLine = { name: string; amountMinor: number }
function printableLines(snapshot: unknown, totalMinor: number): ReceiptLine[] | null {
  if (!snapshot || typeof snapshot !== 'object' || !('lines' in snapshot) || !Array.isArray(snapshot.lines))
    return null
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
      current: currentCash('tioman', tiomanTransfers.id),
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
  const { current, snapshot, ...header } = row
  if (!current) return { withdrawn: true } as const
  const lines = printableLines(snapshot, header.totalMinor)
  return lines && { ...header, number: documentNumber('payment', receiptId), lines }
}

export async function verifiedDocumentOwner(tx: CalendarTransaction, email: string | null) {
  if (!email?.trim()) return null
  const matches = await tx
    .select({ id: users.id })
    .from(users)
    .where(and(isNotNull(users.emailVerified), sql`lower(btrim(${users.email})) = ${email.trim().toLowerCase()}`))
    .limit(2)
  return matches.length === 1 ? matches[0].id : null
}

export function documentNumber(kind: TiomanDocumentKind, id: string) {
  if (kind === 'invoice') return 'INV-' + createHash('sha256').update(id).digest('hex').slice(0, 20).toUpperCase()
  return receiptReference((kind === 'refund' ? 'REF-' : 'RCT-') + id)
}

export async function readIssuedTiomanDocument(
  db: NonNullable<typeof transactionDb>,
  viewer: { id?: string; role?: string | null },
  kind: 'refund' | 'invoice',
  id: string,
) {
  const prefix = 'tioman-' + kind + '-'
  if (!viewer.id || !id.startsWith(prefix)) return null
  const table = kind === 'refund' ? refunds : outcomes
  const [row] = await db
    .select({ facts: table.documentSnapshot })
    .from(table)
    .where(
      and(
        eq(table.id, id.slice(prefix.length)),
        viewer.role === 'instructor' ? undefined : eq(table.documentUserId, viewer.id),
      ),
    )
  return row?.facts ? { facts: row.facts, kind, number: documentNumber(kind, id) } : null
}

type ListScope = { userId: string } | { portal: true }

/** The portal caller authenticates the instructor. Member listings use the same frozen owner as the print route. */
export async function listTiomanDocuments(
  db: CalendarTransaction | NonNullable<typeof transactionDb>,
  scope: ListScope,
) {
  if ('userId' in scope && !scope.userId) return []
  const userId = 'userId' in scope ? scope.userId : undefined
  const [payments, returned, completed] = await Promise.all([
    db
      .select({
        id: tiomanReceipts.id,
        name: tiomanTransfers.payerName,
        date: tiomanTransfers.bankDate,
        totalMinor: tiomanTransfers.totalMinor,
      })
      .from(tiomanReceipts)
      .innerJoin(tiomanTransfers, eq(tiomanTransfers.id, tiomanReceipts.transferId))
      .where(and(currentCash('tioman', tiomanTransfers.id), userId === undefined ? undefined : eq(tiomanTransfers.payerUserId, userId))),
    listIssued(refunds),
    listIssued(outcomes),
  ])
  function listIssued(table: typeof outcomes | typeof refunds) {
    return db
      .select({
        id: table.id,
        name: sql<string>`${table.documentSnapshot}->>'name'`,
        date: sql<string>`${table.documentSnapshot}->>'date'`,
        totalMinor: sql<number>`(${table.documentSnapshot}->>'totalMinor')::integer`,
      })
      .from(table)
      .where(
        and(
          isNotNull(table.documentSnapshot),
          userId === undefined ? undefined : eq(table.documentUserId, userId),
        ),
      )
  }
  function entries(rows: typeof payments, kind: TiomanDocumentKind) {
    return rows.map((row) => {
      const id = kind === 'payment' ? row.id : 'tioman-' + kind + '-' + row.id
      return { ...row, id, kind, number: documentNumber(kind, id) }
    })
  }
  return [...entries(payments, 'payment'), ...entries(returned, 'refund'), ...entries(completed, 'invoice')].sort(
    (a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id),
  )
}
