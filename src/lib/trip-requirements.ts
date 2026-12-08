import type { Locale } from './trip-display'

export type TripRequirements = {
  reqCertLevel: string | null
  reqMinDives: number | null
  reqInsurance: boolean
  reqMedical: boolean
}

export function getTripRequirements({ reqCertLevel, reqMinDives, reqInsurance, reqMedical }: TripRequirements): TripRequirements {
  return { reqCertLevel, reqMinDives, reqInsurance, reqMedical }
}

// The original trip seed stored these two codes. Keep existing trips editable.
export function certificationName(value: string): string {
  if (value === 'advanced') return 'Advanced Open Water'
  if (value === 'open_water') return 'Open Water'
  return value
}

const certificationZh: Record<string, string> = {
  'Open Water': '开放水域潜水员',
  'Advanced Open Water': '进阶开放水域潜水员',
  'Rescue Diver': '救援潜水员',
  Divemaster: '潜水长',
  Instructor: '教练',
}

export function certificationLabel(value: string, locale: Locale): string {
  const name = certificationName(value)
  return locale === 'zh' && Object.hasOwn(certificationZh, name) ? certificationZh[name] : name
}

export function tripRequirementLines(trip: TripRequirements, locale: Locale): string[] {
  const zh = locale === 'zh'
  const lines: string[] = []
  if (trip.reqCertLevel) {
    const level = certificationLabel(trip.reqCertLevel, locale)
    lines.push(zh ? `最低证书级别：${level}` : `Minimum certification: ${level}`)
  }
  if (trip.reqMinDives !== null && trip.reqMinDives > 0) {
    lines.push(zh ? `最低潜水记录：${trip.reqMinDives} 次` : `Minimum logged dives: ${trip.reqMinDives}`)
  }
  if (trip.reqInsurance) lines.push(zh ? '须持有潜水保险' : 'Dive insurance required')
  if (trip.reqMedical) lines.push(zh ? '须完成健康自我申报' : 'Medical self-declaration required')
  return lines
}
