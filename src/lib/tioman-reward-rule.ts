import { cashAward, readEarnRmPerPoint } from './points-accounting'
import { pointsValidityMonths } from './points-validity'
import type { TiomanKind } from '@/db/schema'

type Source = {
  allocationId: string
  transferId: string
  currency: string
  rateToMyr: string
  paidMinor: number
  refundedMinor: number
  netMinor: number
}

export type AwardSource = Source & { points: number }
export type TiomanRule = {
  version: string
  activityKind: TiomanKind
  expiryMonths: number
} & ({ method: 'fixed'; fixedPoints: number } | { method: 'floor_per_allocation'; earnRmPerPoint?: number })

export function calculateTiomanAward(
  policy: Record<string, unknown>,
  kind: TiomanKind,
  sources: Source[],
  pointsRules?: Record<string, unknown>,
) {
  const { version } = policy
  if (typeof version !== 'string' || !version.trim()) return null
  const configured = policy[kind]
  const isWelcomeCourse = kind === 'open_water' || kind === 'advanced_open_water'
  const expiryMonths = pointsValidityMonths(isWelcomeCourse ? pointsRules?.welcomeExpiryMonths : pointsRules?.expiryMonths)
  const common = { version, activityKind: kind, expiryMonths }
  if (!isWelcomeCourse) {
    // The original spending-rule switch is stored as fun_dive in existing policies.
    if (policy.fun_dive !== true) return null
    const earnRmPerPoint = readEarnRmPerPoint(pointsRules)
    const basis = sources.map((source) => ({
      ...source,
      points: cashAward(source.netMinor, source.rateToMyr, earnRmPerPoint).points,
    }))
    const ruleSnapshot: TiomanRule = { ...common, method: 'floor_per_allocation', earnRmPerPoint }
    return { basis, ruleSnapshot, awardPoints: basis.reduce((sum, s) => sum + s.points, 0) }
  }
  if (
    typeof configured !== 'number' ||
    !Number.isSafeInteger(configured) ||
    configured < 1 ||
    configured > 2147483647
  )
    return null
  const ruleSnapshot: TiomanRule = { ...common, method: 'fixed', fixedPoints: configured }
  return { basis: [] as AwardSource[], ruleSnapshot, awardPoints: configured }
}
