export function pointsValidityMonths(value: unknown) {
  if (value === undefined) return 12
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > 1200) {
    throw new Error('Points validity must be 1–1200 whole months')
  }
  return value
}

// Malaysia observes UTC+8 year-round. Shift into its calendar before clamping month ends.
export function awardExpiry(earnedAt: Date, months: number) {
  const offset = 8 * 60 * 60 * 1000
  const local = new Date(earnedAt.getTime() + offset)
  const day = local.getUTCDate()
  local.setUTCDate(1)
  local.setUTCMonth(local.getUTCMonth() + months)
  const lastDay = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth() + 1, 0)).getUTCDate()
  local.setUTCDate(Math.min(day, lastDay))
  return new Date(local.getTime() - offset)
}
