import { eq } from 'drizzle-orm'
import type { transactionDb } from '../db'
import { settings } from '../db/schema'

export type TransferInstructions = { en: string; zh: string; sample: boolean }

export function needsTransfer(status: string, outstandingMinor: number, eligibility: string) {
  return ['awaiting_deposit', 'payment_claimed', 'deposit_verified', 'confirmed'].includes(status)
    && eligibility !== 'declined' && outstandingMinor > 0
}

export async function readTransferInstructions(database: Pick<NonNullable<typeof transactionDb>, 'select'>): Promise<TransferInstructions> {
  const [row] = await database.select({ value: settings.value }).from(settings).where(eq(settings.key, 'payment_instructions'))
  const value = row?.value
  // An unconfirmed draft can contain real account details. Keep its text server-side.
  return {
    sample: !!value && value.sample !== false,
    en: value?.sample === false && typeof value.en === 'string' ? value.en.trim() : '',
    zh: value?.sample === false && typeof value.zh === 'string' ? value.zh.trim() : '',
  }
}
