'use server'

import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { eq, inArray } from 'drizzle-orm'
import { revalidatePath } from 'next/cache'
import { transactionDb } from '@/db'
import { auditLog, overseasGuestMail, tiomanDocumentMail } from '@/db/schema'
import { uuidKey } from './booking-lifecycle'
import { calculateOverseasCorrection, OverseasConflict } from './overseas-corrections'
import { deliverGuestMail } from './overseas-guest-mail'
import { lockEvidence, UnlinkedMatch, type CashFlow } from './payment-evidence'
import { requireInstructor } from './portal-actions'
import { requireLinkedRosterOwner } from './tioman-roster-owner'

import { calculateTiomanCorrection, TiomanConflict } from './tioman-corrections'
import { deliverTiomanDocument } from './tioman-document-mail'

type Calculation = Awaited<ReturnType<typeof calculateOverseasCorrection | typeof calculateTiomanCorrection>>
export type CorrectionImpact = Calculation['impact']
export type SavedCorrection = {
  status: 'saved'
  flow: CashFlow
  correctionId: string
  receiptIds: string[]
  forwardIds: string[]
  survivorId: string | null
  mailUnconfirmed?: boolean
}
export type CorrectionError = {
  status: 'error'
  messageKey:
    | OverseasConflict['messageKey']
    | TiomanConflict['messageKey']
    | 'forbidden'
    | 'key_reused'
    | 'unavailable'
    | 'legacy_match'
    | 'possible_duplicate'
  flow?: CashFlow
  receiptId?: string
}
export type CorrectionPreview = { status: 'preview'; previewToken: string; impact: CorrectionImpact }
export type CorrectionResult = CorrectionPreview | SavedCorrection | CorrectionError

// Sign the exact input and locked calculation. The browser can't manufacture a
// confirmation from a public hash or carry it over to another operation.
function sign(actor: string, fingerprint: string, calculation: Calculation) {
  const secret = process.env.AUTH_SECRET
  if (!secret) throw Error('Missing authentication configuration')
  return createHmac('sha256', secret)
    .update('okim-payment-correction:v1:')
    .update(JSON.stringify([actor, fingerprint, calculation.impact, calculation.versions]))
    .digest('hex')
}

async function correction(form: FormData, save: boolean): Promise<CorrectionResult> {
  let actor: string
  try {
    actor = await requireInstructor()
  } catch {
    return { status: 'error', messageKey: 'forbidden' }
  }
  if (!transactionDb) return { status: 'error', messageKey: 'unavailable' }
  try {
    const result = await transactionDb.transaction(async (tx): Promise<CorrectionResult> => {
      await lockEvidence(tx)
      await requireLinkedRosterOwner(tx, true, actor)
      const fields = Array.from(form.entries())
        .filter(([name]) => !name.startsWith('$ACTION_'))
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      const flow = form.get('flow'),
        receiptId = form.get('receiptId')
      const key = String(form.get('operationKey') ?? '').toLowerCase()
      const reason = String(form.get('reason') ?? '').trim()
      if (
        (flow !== 'overseas' && flow !== 'tioman') ||
        typeof receiptId !== 'string' ||
        !receiptId ||
        !uuidKey(key) ||
        !reason ||
        reason.length > 500 ||
        fields.some(([name, value], i) => typeof value !== 'string' || name === fields[i - 1]?.[0])
      )
        return { status: 'error', messageKey: 'invalid' }
      // Confirmation is collected after preview and refers only to the exact
      // set of matches signed into that preview. Never accept it on a stale set.
      const confirmDistinct = form.get('confirmDistinct') === 'on'
      const fingerprint = createHash('sha256')
        .update(JSON.stringify(fields.filter(([name]) => name !== 'previewToken' && name !== 'confirmDistinct')))
        .digest('hex')
      const correctionId = 'payment-correction:' + key
      const token = String(form.get('previewToken') ?? '')
      const [prior] = await tx.select().from(auditLog).where(eq(auditLog.id, correctionId))
      if (prior) {
        if (
          prior.actorUserId !== actor ||
          prior.action !== 'payment_corrected' ||
          prior.meta?.fingerprint !== fingerprint ||
          (save && (prior.meta.previewToken !== token || Boolean(prior.meta.confirmDistinct) !== confirmDistinct))
        )
          return { status: 'error', messageKey: 'key_reused' }
        return prior.meta.result as SavedCorrection
      }
      const calculation =
        flow === 'tioman'
          ? await calculateTiomanCorrection(tx, form, receiptId)
          : await calculateOverseasCorrection(tx, form, receiptId)
      const previewToken = sign(actor, fingerprint, calculation)
      if (!save) return { status: 'preview', previewToken, impact: calculation.impact }
      if (!/^[a-f0-9]{64}$/.test(token) || !timingSafeEqual(Buffer.from(token), Buffer.from(previewToken)))
        return { status: 'error', messageKey: 'stale' }
      const match = calculation.impact.matches[0]
      if (match && !confirmDistinct)
        return { status: 'error', messageKey: 'possible_duplicate', flow: match.flow, receiptId: match.receiptId }
      if (!match && confirmDistinct) return { status: 'error', messageKey: 'stale' }
      const outcome = await calculation.post(actor, correctionId)
      const saved: SavedCorrection = { status: 'saved', flow, correctionId, ...outcome }
      await tx.insert(auditLog).values({
        id: correctionId,
        actorUserId: actor,
        at: new Date(),
        action: 'payment_corrected',
        entity: 'payment',
        entityId: receiptId,
        meta: {
          flow,
          reason,
          fingerprint,
          confirmDistinct,
          previewToken,
          impact: calculation.impact,
          versions: calculation.versions,
          result: saved,
        },
      })
      return saved
    })
    if (save && result.status === 'saved') {
      // The correction has committed. A retry can resume a pending outbox
      // item but never creates another credit or reissues a sent receipt.
      for (const id of result.forwardIds) {
        try {
          if (result.flow === 'tioman') await deliverTiomanDocument(id)
          else await deliverGuestMail('receipt:' + id)
        } catch {
          result.mailUnconfirmed = true
        }
      }
      if (result.forwardIds.length && !result.mailUnconfirmed) {
        try {
          const statuses =
            result.flow === 'tioman'
              ? await transactionDb.transaction((tx) =>
                  tx
                    .select({ status: tiomanDocumentMail.status })
                    .from(tiomanDocumentMail)
                    .where(inArray(tiomanDocumentMail.id, result.forwardIds)),
                )
              : await transactionDb
                  .select({ status: overseasGuestMail.status })
                  .from(overseasGuestMail)
                  .where(
                    inArray(
                      overseasGuestMail.id,
                      result.forwardIds.map((id) => 'receipt:' + id),
                    ),
                  )
          if (
            statuses.length !== result.forwardIds.length ||
            statuses.some((row) => !['accepted', 'suppressed'].includes(row.status))
          )
            result.mailUnconfirmed = true
        } catch {
          result.mailUnconfirmed = true
        }
      }
      try {
        for (const path of ['/portal', '/myokim', '/trips']) revalidatePath(path)
        for (const path of ['/invoice/[bookingId]', '/receipt/[paymentId]', '/trips/[slug]'])
          revalidatePath(path, 'page')
      } catch {
        /* A cache outage cannot undo the correction. */
      }
    }
    return result
  } catch (error) {
    if (error instanceof UnlinkedMatch)
      return { status: 'error', messageKey: 'legacy_match', flow: error.flow, receiptId: error.receiptId }
    if (error instanceof OverseasConflict || error instanceof TiomanConflict)
      return { status: 'error', messageKey: error.messageKey, receiptId: error.receiptId }
    if (error instanceof Error && error.message === 'Forbidden') return { status: 'error', messageKey: 'forbidden' }
    return { status: 'error', messageKey: 'unavailable' }
  }
}

export async function previewCorrection(form: FormData) {
  return correction(form, false)
}
export async function saveCorrection(form: FormData) {
  return correction(form, true)
}
