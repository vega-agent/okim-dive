import type { TiomanKind } from '../db/schema'

export type TiomanCause =
  'diver_withdrawal' | 'supplier_cancelled' | 'partial_delivery' | 'interrupted_course' | 'no_show_reschedule'
export type CancellationInput = {
  cause: TiomanCause
  resolution: 'refund' | 'reschedule'
  retainedDepositMinor?: number
  revisedValueMinor?: number
}
type Quote = {
  kind: TiomanKind
  feeMinor: number
  depositMinor: number
  originalDepositMinor: number
  netReceivedMinor: number
}

export function previewTiomanCancellation(account: Quote, input: CancellationInput) {
  const { feeMinor, depositMinor, originalDepositMinor, netReceivedMinor } = account
  function decision(
    deliveryState: 'withdrawn' | 'supplier_cancelled' | 'reschedule_required' | 'partial_delivered',
    retainedMinor: number
  ) {
    return {
      deliveryState,
      retainedMinor,
      waivedMinor: Math.max(0, feeMinor - retainedMinor),
      refundDueMinor: Math.max(0, netReceivedMinor - retainedMinor),
    }
  }
  if (input.cause === 'no_show_reschedule' && input.resolution !== 'reschedule') return { field: 'resolution' } as const
  if (input.cause === 'interrupted_course' && (account.kind === 'fun_dive' || input.resolution !== 'reschedule'))
    return { field: 'resolution' } as const
  if (input.cause === 'partial_delivery' && account.kind !== 'fun_dive') return { field: 'cause' } as const
  if (input.resolution === 'reschedule') {
    if (input.cause === 'diver_withdrawal') return { field: 'resolution' } as const
    return decision('reschedule_required', feeMinor)
  }
  if (input.resolution !== 'refund') return { field: 'resolution' } as const
  if (input.cause === 'supplier_cancelled') return decision('supplier_cancelled', 0)
  if (input.cause === 'partial_delivery') {
    const value = input.revisedValueMinor
    if (value === undefined || !Number.isInteger(value) || value < 0 || value > feeMinor)
      return { field: 'revisedValue' } as const
    return decision('partial_delivered', value)
  }
  if (input.cause !== 'diver_withdrawal') return { field: 'cause' } as const
  let retained = Math.min(netReceivedMinor, depositMinor)
  if (originalDepositMinor !== depositMinor) {
    const resolved = input.retainedDepositMinor
    if (
      resolved === undefined ||
      !Number.isInteger(resolved) ||
      resolved < 0 ||
      resolved > netReceivedMinor ||
      resolved > Math.max(originalDepositMinor, depositMinor)
    )
      return { field: 'retainedDeposit' } as const
    retained = resolved
  } else if (input.retainedDepositMinor !== undefined && input.retainedDepositMinor !== retained)
    return { field: 'retainedDeposit' } as const
  return decision('withdrawn', retained)
}
