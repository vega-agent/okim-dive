function earningRateMinor(input: string) {
  if (!/^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/.test(input)) throw Error('Invalid RM per earned point')
  const [whole, decimal = ''] = input.split('.')
  const minor = BigInt(whole + decimal.padEnd(2, '0'))
  if (minor <= BigInt(0) || minor > BigInt(Number.MAX_SAFE_INTEGER)) throw Error('Invalid RM per earned point')
  return minor
}

export function savedEarnRmPerPoint(input: string) {
  const minor = earningRateMinor(input)
  const value = Number(input)
  if (earningRateMinor(String(value)) !== minor) throw Error('Invalid RM per earned point')
  return value
}

export function readEarnRmPerPoint(settings?: Record<string, unknown>) {
  // Before this field was introduced, every payment earned at RM1 per point.
  return settings?.earnRmPerPoint === undefined ? 1 : savedEarnRmPerPoint(String(settings.earnRmPerPoint))
}

/** Floor each payment's points using its exact RM conversion. Store its cash value to two decimal places. */
export function cashAward(cashMinor: number, rate: string, earnRmPerPoint = 1) {
  if (!Number.isSafeInteger(cashMinor) || cashMinor < 0 || !/^\d+(\.\d{1,4})?$/.test(rate))
    throw Error('Invalid cash conversion')
  const [whole, decimal = ''] = rate.split('.')
  const scaledRate = BigInt(whole + decimal.padEnd(4, '0'))
  if (scaledRate <= BigInt(0)) throw Error('Invalid cash conversion')
  const product = BigInt(cashMinor) * scaledRate
  const points = Number(product / (BigInt(10000) * earningRateMinor(String(earnRmPerPoint)))),
    rmMinor = Number((product + BigInt(5000)) / BigInt(10000))
  if (!Number.isSafeInteger(points) || !Number.isSafeInteger(rmMinor)) throw Error('Cash conversion out of range')
  return { points, rmAmount: (rmMinor / 100).toFixed(2) }
}

type Lot = {
  id: string
  sourceLotId: string | null
  type: string
  bookingId: string | null
  tiomanEntitlementId?: string | null
  points: number
  expiresAt: Date | null
}

function manualAwardLotIds(lots: Lot[]) {
  const manualIds = new Set<string>()
  const restorationsBySource = new Map<string, string[]>()
  for (const lot of lots) {
    if (lot.type === 'manual') manualIds.add(lot.id)
    if (lot.type === 'restored' && lot.sourceLotId) {
      const children = restorationsBySource.get(lot.sourceLotId) ?? []
      children.push(lot.id)
      restorationsBySource.set(lot.sourceLotId, children)
    }
  }
  // Set iteration also visits added IDs, following successive cancellations
  // regardless of the order in which their ledger rows were read.
  for (const source of manualIds) {
    for (const restored of restorationsBySource.get(source) ?? []) manualIds.add(restored)
  }
  return manualIds
}

export function spendablePoints<T extends Lot>(
  rows: T[], completed: ReadonlySet<string>, now: Date, issuedTiomanEntitlementIds: ReadonlySet<string> = new Set(),
) {
  const earned = rows
    .filter((r) => r.type === 'earned' || r.type === 'manual' || r.type === 'restored')
    .sort((a, b) => (a.expiresAt?.getTime() ?? 0) - (b.expiresAt?.getTime() ?? 0) || a.id.localeCompare(b.id))
  const balances = new Map(earned.map((lot) => [lot.id, lot.points]))
  const manualIds = manualAwardLotIds(earned)
  const writtenOff = new Map<string, number>()
  let available = 0, total = 0
  for (const row of rows) {
    total += row.points
    if (balances.has(row.id)) continue
    if (row.sourceLotId && balances.has(row.sourceLotId)) {
      balances.set(row.sourceLotId, balances.get(row.sourceLotId)! + row.points)
      if (row.type === 'expired' && row.points < 0)
        writtenOff.set(row.sourceLotId, (writtenOff.get(row.sourceLotId) ?? 0) - row.points)
    } else available += Math.min(0, row.points)
  }
  const spendable: { lot: T; amount: number }[] = [],
    expired: { lot: T; amount: number }[] = []
  for (const lot of earned) {
    const amount = balances.get(lot.id)!
    if (amount <= 0) {
      // A later refund may reverse points that had already expired unspent.
      // Only the part actually over-redeemed can reduce another lot's balance.
      const overlappingExpiry = lot.tiomanEntitlementId && issuedTiomanEntitlementIds.has(lot.tiomanEntitlementId)
        && lot.expiresAt && lot.expiresAt <= now ? Math.min(-amount, writtenOff.get(lot.id) ?? 0) : 0
      total += overlappingExpiry
      available += amount + overlappingExpiry
      continue
    }
    if (!lot.expiresAt || lot.expiresAt <= now) {
      expired.push({ lot, amount })
      // Manual grants drop out of the displayed balance at the agreed cutoff,
      // even if a later redemption has yet to post their expiry entry.
      if (manualIds.has(lot.id)) total -= amount
      continue
    }
    const eligible = lot.tiomanEntitlementId
      ? issuedTiomanEntitlementIds.has(lot.tiomanEntitlementId)
      : lot.bookingId && completed.has(lot.bookingId)
    if (lot.type === 'manual' || lot.type === 'restored' || eligible) {
      spendable.push({ lot, amount })
      available += amount
    }
  }
  return { available: Math.max(0, available), total, spendable, expired }
}

export type RedemptionRate = { redeemPointsPerRm: number } | { redeemValue: number }

export function readRedemptionRate(settings?: Record<string, unknown>): RedemptionRate {
  if (settings?.redeemPointsPerRm !== undefined)
    return { redeemPointsPerRm: Number(settings.redeemPointsPerRm) }
  if (settings?.redeemValue !== undefined)
    return { redeemValue: Number(settings.redeemValue) }
  return { redeemPointsPerRm: 20 }
}

export function displayRedemptionPointsPerRm(rate: RedemptionRate) {
  return 'redeemPointsPerRm' in rate ? rate.redeemPointsPerRm : 1 / rate.redeemValue
}

export function savedRedemptionRate(input: string, previous?: Record<string, unknown>): RedemptionRate {
  const value = Number(input)
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(input) || !Number.isFinite(value) || value <= 0)
    throw Error('Invalid redemption conversion')
  // Some legacy values (e.g. RM0.03 per point) have an infinite decimal
  // reciprocal. Saving the displayed value unchanged must retain the original.
  const old = readRedemptionRate(previous)
  if ('redeemValue' in old && value === displayRedemptionPointsPerRm(old)) return old
  return { redeemPointsPerRm: value }
}

function positiveDecimalRatio(value: string) {
  if (!/^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(value) || !Number.isFinite(Number(value)) || Number(value) <= 0) {
    throw Error('Invalid redemption conversion')
  }
  const [decimal, exp = '0'] = value.toLowerCase().split('e')
  const [whole, fraction = ''] = decimal.split('.')
  const scale = fraction.length - Number(exp)
  return {
    n: BigInt(whole + fraction + '0'.repeat(Math.max(0, -scale))),
    d: BigInt('1' + '0'.repeat(Math.max(0, scale))),
  }
}

function pointsToMinorRatio(conversion: RedemptionRate | string, rmRate: string) {
  const pointsPerRm = typeof conversion !== 'string' && 'redeemPointsPerRm' in conversion
  const value = positiveDecimalRatio(typeof conversion === 'string' ? conversion :
    String(pointsPerRm ? conversion.redeemPointsPerRm : conversion.redeemValue))
  const rate = positiveDecimalRatio(rmRate)
  return pointsPerRm
    ? { n: BigInt(100) * value.d * rate.d, d: value.n * rate.n }
    : { n: BigInt(100) * value.n * rate.d, d: value.d * rate.n }
}

export function redemptionDiscountMinor(points: number, conversion: RedemptionRate | string, rmRate: string) {
  if (!Number.isSafeInteger(points) || points < 0) throw Error('Invalid points')
  const { n, d } = pointsToMinorRatio(conversion, rmRate)
  const discount = Number(BigInt(points) * n / d)
  if (!Number.isSafeInteger(discount)) throw Error('Discount out of range')
  return discount
}

export function maximumRedeemablePoints(available: number, capMinor: number, conversion: RedemptionRate | string, rmRate: string) {
  if (!Number.isSafeInteger(available) || !Number.isSafeInteger(capMinor) || available <= 0 || capMinor <= 0) return 0
  const { n, d } = pointsToMinorRatio(conversion, rmRate)
  // floor(points*n/d) <= cap exactly while points*n < (cap+1)*d.
  const ceiling = ((BigInt(capMinor) + BigInt(1)) * d - BigInt(1)) / n
  const points = Number(ceiling < BigInt(available) ? ceiling : BigInt(available))
  return BigInt(points) * n >= d ? points : 0
}
